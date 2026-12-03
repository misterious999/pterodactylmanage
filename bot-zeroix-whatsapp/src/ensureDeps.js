// src/ensureDeps.js - Cek cepat dependensi inti bot (ringan, tanpa script ekstrak, & tidak menyentuh .env)
'use strict';

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const REQUIRED_PACKAGES = [
    '@whiskeysockets/baileys',
    '@hapi/boom',
    'chalk',
    'dotenv',
    'express',
    'node-fetch',
    'pino',
    'qrcode',
];
const NESTED_MS_PARENTS = ['debug', 'express', 'send'];

function ensureEnvFile(rootDir = ROOT_DIR) {
    const envPath = path.join(rootDir, '.env');
    const examplePath = path.join(rootDir, '.env.example');
    // Hanya buat .env saat benar-benar belum ada; JANGAN PERNAH menimpa .env milik user.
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
    if (fs.existsSync(path.join(nmDir, '.pnpm'))) {
        return 'node_modules/.pnpm (symlink tidak kompatibel)';
    }

    for (const pkg of REQUIRED_PACKAGES) {
        if (!resolveFromDir(pkg, rootDir)) return pkg;
    }

    for (const parent of NESTED_MS_PARENTS) {
        const pkgDir = path.join(nmDir, parent);
        if (fs.existsSync(path.join(pkgDir, 'package.json')) && !resolveFromDir('ms', pkgDir) && !resolveFromDir('ms', rootDir)) {
            return `ms (dari ${parent})`;
        }
    }
    return null;
}

async function ensureDependencies(rootDir = ROOT_DIR) {
    ensureEnvFile(rootDir);
    if (process.env.ZEROIX_SKIP_DEP_CHECK === '1') {
        return { ok: true, installed: false };
    }
    const missing = findMissingPackage(rootDir);
    if (!missing) {
        return { ok: true, installed: false };
    }

    console.warn(`[Zeroix WA Bootstrap] Paket "${missing}" belum ada. Menjalankan npm install --omit=dev --ignore-scripts...`);
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const res = spawnSync(
        npmCmd,
        ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-bin-links'],
        {
            cwd: rootDir,
            stdio: 'inherit',
            env: process.env,
        }
    );
    if (res.status !== 0) {
        throw new Error(`npm install gagal (exit ${res.status ?? 'unknown'}). Jalankan manual: npm install --omit=dev --ignore-scripts`);
    }

    const stillMissing = findMissingPackage(rootDir);
    if (stillMissing) {
        throw new Error(`Paket "${stillMissing}" masih belum lengkap setelah instalasi.`);
    }
    return { ok: true, installed: true };
}

if (require.main === module) {
    ensureDependencies(ROOT_DIR).catch((err) => {
        console.error('[Zeroix WA Bootstrap ERROR]', err.message);
        process.exit(1);
    });
}

module.exports = {
    REQUIRED_PACKAGES,
    ensureEnvFile,
    findMissingPackage,
    ensureDependencies,
};
