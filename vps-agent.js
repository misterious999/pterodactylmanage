#!/usr/bin/env node
/**
 * vps-agent.js — Zero-dependency VPS Hardware Telemetry Reporter
 * Mendeteksi langsung Prosesor, Total/Dipakai/Kosong RAM, CPU, dan Disk dari OS Linux
 * lalu mengirim ke Cloudflare Worker (POST /vps/report) setiap 30 detik.
 *
 * Cara pakai di masing-masing VPS:
 *   VPS_MODE=public VPS_AGENT_SECRET="<AUTH_SECRET_ATAU_VPS_AGENT_SECRET>" node vps-agent.js
 *   atau jalankan dengan PM2:
 *   VPS_MODE=public VPS_AGENT_SECRET="..." pm2 start vps-agent.js --name vps-agent
 */
'use strict';

const os = require('os');
const fs = require('fs');
const { execSync } = require('child_process');

const WORKER_URL = (process.env.WORKER_URL || 'https://api.zeroixdarkmarket.web.id').replace(/\/+$/, '');
const VPS_MODE = String(process.env.VPS_MODE || '').trim().toLowerCase();
const VPS_SECRET = String(process.env.VPS_AGENT_SECRET || '').trim();
const INTERVAL_MS = Math.max(10000, parseInt(process.env.VPS_INTERVAL_MS || '30000', 10) || 30000);

if (!['private', 'public', 'public_v2'].includes(VPS_MODE)) {
    console.error('[vps-agent] Set env VPS_MODE ke salah satu: private | public | public_v2');
    process.exit(1);
}
if (!VPS_SECRET) {
    console.error('[vps-agent] Set env VPS_AGENT_SECRET (sama dengan VPS_AGENT_SECRET atau AUTH_SECRET di Cloudflare Worker)');
    process.exit(1);
}

function readCpuSnapshot() {
    const cpus = os.cpus() || [];
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
        const t = c.times || {};
        idle += t.idle || 0;
        total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    }
    return { idle, total, count: cpus.length, model: (cpus[0] && cpus[0].model ? String(cpus[0].model).trim() : '') };
}

function measureCpuUsage(sampleMs = 1000) {
    return new Promise((resolve) => {
        const start = readCpuSnapshot();
        setTimeout(() => {
            const end = readCpuSnapshot();
            const dIdle = Math.max(0, end.idle - start.idle);
            const dTotal = Math.max(1, end.total - start.total);
            const usedPct = Math.min(100, Math.max(0, Math.round(((dTotal - dIdle) / dTotal) * 1000) / 10));
            const freePct = Math.max(0, Math.round((100 - usedPct) * 10) / 10);
            resolve({
                processor: end.model || start.model || `${os.platform()} ${os.arch()}`,
                cpuThreads: end.count || start.count || 1,
                cpuUsedPercent: usedPct,
                cpuFreePercent: freePct,
            });
        }, sampleMs);
    });
}

function readMemoryMb() {
    try {
        const raw = fs.readFileSync('/proc/meminfo', 'utf8');
        const getKb = (key) => {
            const m = raw.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm'));
            return m ? parseInt(m[1], 10) : 0;
        };
        const totalKb = getKb('MemTotal');
        const availKb = getKb('MemAvailable') || (getKb('MemFree') + getKb('Buffers') + getKb('Cached'));
        if (totalKb > 0) {
            const totalMb = Math.round(totalKb / 1024);
            const freeMb = Math.min(totalMb, Math.round(availKb / 1024));
            const usedMb = Math.max(0, totalMb - freeMb);
            return { memoryTotalMb: totalMb, memoryUsedMb: usedMb, memoryFreeMb: freeMb };
        }
    } catch {}
    const totalMb = Math.round(os.totalmem() / (1024 * 1024));
    const freeMb = Math.round(os.freemem() / (1024 * 1024));
    return { memoryTotalMb: totalMb, memoryUsedMb: Math.max(0, totalMb - freeMb), memoryFreeMb: freeMb };
}

function readDiskMb() {
    try {
        if (typeof fs.statfsSync === 'function') {
            const st = fs.statfsSync('/');
            const bsize = Number(st.bsize || st.frsize || 4096);
            const totalMb = Math.round((Number(st.blocks) * bsize) / (1024 * 1024));
            const freeMb = Math.round((Number(st.bavail) * bsize) / (1024 * 1024));
            const usedMb = Math.max(0, Math.round(((Number(st.blocks) - Number(st.bfree)) * bsize) / (1024 * 1024)));
            return { diskTotalMb: totalMb, diskUsedMb: usedMb, diskFreeMb: freeMb };
        }
    } catch {}
    try {
        const out = execSync('df -k / | tail -n 1', { encoding: 'utf8' }).trim().split(/\s+/);
        const totalKb = parseInt(out[1], 10) || 0;
        const usedKb = parseInt(out[2], 10) || 0;
        const availKb = parseInt(out[3], 10) || 0;
        return {
            diskTotalMb: Math.round(totalKb / 1024),
            diskUsedMb: Math.round(usedKb / 1024),
            diskFreeMb: Math.round(availKb / 1024),
        };
    } catch {
        return { diskTotalMb: 0, diskUsedMb: 0, diskFreeMb: 0 };
    }
}

async function reportOnce() {
    try {
        const cpu = await measureCpuUsage(1000);
        const mem = readMemoryMb();
        const disk = readDiskMb();
        const payload = {
            mode: VPS_MODE,
            ...cpu,
            ...mem,
            ...disk,
            os: `${os.type()} ${os.release()}`,
            architecture: os.arch(),
            uptimeSec: Math.round(os.uptime()),
        };
        const res = await fetch(`${WORKER_URL}/vps/report`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${VPS_SECRET}`,
            },
            body: JSON.stringify(payload),
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            console.error(`[vps-agent] Gagal lapor HTTP ${res.status}: ${text}`);
            return;
        }
        console.log(
            `[vps-agent:${VPS_MODE}] CPU: ${cpu.cpuUsedPercent}% (${cpu.cpuThreads} vCPU ${cpu.processor}) | ` +
            `RAM: ${mem.memoryUsedMb}/${mem.memoryTotalMb} MB (kosong ${mem.memoryFreeMb} MB)`
        );
    } catch (err) {
        console.error('[vps-agent] Error:', err.message || err);
    }
}

console.log(`[vps-agent] Memantau VPS mode="${VPS_MODE}" -> ${WORKER_URL}/vps/report (tiap ${INTERVAL_MS / 1000}s)`);
reportOnce();
setInterval(reportOnce, INTERVAL_MS);
