// src/ensureDeps.js - Auto-bootstrap .env dan node_modules untuk container Pterodactyl
'use strict';

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const REQUIRED_PACKAGES = [
    '@whiskeysockets/baileys',
    '@hapi/boom',
    'axios',
    'chalk',
    'dotenv',
    'express',
    'node-fetch',
    'pino',
    'qrcode',
];

function ensureEnvFile(rootDir = ROOT_DIR) {
    const envPath = path.join(rootDir, '.env');
    const examplePath = path.join(rootDir, '.env.example');
    if (!fs.existsSync(envPath) && fs.existsSync(examplePath)) {
        try {
            fs.copyFileSync(examplePath, envPath);
            console.log('[Zeroix WA] File .env dibuat otomatis dari .env.example');
        } catch (err) {
            console.warn('[Zeroix WA] Gagal menyalin .env.example:', err.message);
        }
    }
}

function resolveFromDir(pkg, fromDir) {
    try {
        const localReq = createRequire(path.join(fromDir, 'package.json'));
        return localReq.resolve(pkg);
    } catch {
        return null;
    }
}

function findMissingPackage(rootDir = ROOT_DIR) {
    const nmDir = path.join(rootDir, 'node_modules');
    if (!fs.existsSync(nmDir)) return 'node_modules';
    for (const pkg of REQUIRED_PACKAGES) {
        if (!resolveFromDir(pkg, rootDir)) return pkg;
    }
    return null;
}

function ensureDependencies(rootDir = ROOT_DIR) {
    ensureEnvFile(rootDir);
    if (process.env.ZEROIX_SKIP_DEP_CHECK === '1') {
        return { ok: true, installed: false };
    }
    const missing = findMissingPackage(rootDir);
    if (!missing) {
        return { ok: true, installed: false };
    }

    console.warn(`[Zeroix WA Bootstrap] Paket "${missing}" belum tersedia. Menjalankan npm install --omit=dev...`);
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const res = spawnSync(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-bin-links'], {
        cwd: rootDir,
        stdio: 'inherit',
        env: process.env,
    });
    if (res.status !== 0) {
        console.error(`[Zeroix WA Bootstrap] npm install gagal (exit ${res.status ?? 'unknown'}). Jalankan manual: npm install --omit=dev`);
        process.exit(1);
    }
    return { ok: true, installed: true };
}

if (require.main === module) {
    ensureDependencies(ROOT_DIR);
}

module.exports = { ensureEnvFile, findMissingPackage, ensureDependencies };
