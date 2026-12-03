// src/ensureDeps.js - Auto-bootstrap seluruh modul npm + runtime RahmadTenpoles/baileys (tanpa bloat node_modules & tanpa menyentuh .env)
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const { createRequire } = require('module');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const BAILEYS_TARBALL_URL = 'https://codeload.github.com/RahmadTenpoles/baileys/tar.gz/refs/heads/main';

const NPM_PACKAGES = [
    '@adiwajshing/keyed-db',
    '@cacheable/node-cache',
    '@hapi/boom',
    'async-mutex',
    'audio-decode',
    'awesome-phonenumber',
    'axios',
    'cache-manager',
    'chalk',
    'curve25519-js',
    'dotenv',
    'express',
    'file-type',
    'fluent-ffmpeg',
    'form-data',
    'futoin-hkdf',
    'jimp',
    'libphonenumber-js',
    'libsignal',
    'link-preview-js',
    'lodash',
    'moment-timezone',
    'ms',
    'music-metadata',
    'node-cache',
    'node-cron',
    'node-fetch',
    'pino',
    'protobufjs',
    'qrcode',
    'qrcode-terminal',
    'sharp',
    'tar',
    'uuid',
    'ws',
];
const REQUIRED_PACKAGES = ['@whiskeysockets/baileys', ...NPM_PACKAGES];
const NESTED_MS_PARENTS = ['debug', 'express', 'send'];

function ensureEnvFile(rootDir = ROOT_DIR) {
    const envPath = path.join(rootDir, '.env');
    const examplePath = path.join(rootDir, '.env.example');
    // Hanya buat .env saat benar-benar belum ada; JANGAN PERNAH mengubah .env milik user.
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

function findMissingNpmPackage(rootDir = ROOT_DIR) {
    const nmDir = path.join(rootDir, 'node_modules');
    if (!fs.existsSync(nmDir)) return 'node_modules';
    if (fs.existsSync(path.join(nmDir, '.pnpm'))) {
        return 'node_modules/.pnpm (symlink tidak kompatibel)';
    }

    for (const pkg of NPM_PACKAGES) {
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

function isBaileysInstalled(rootDir = ROOT_DIR) {
    const bDir = path.join(rootDir, 'node_modules', '@whiskeysockets', 'baileys');
    return (
        fs.existsSync(path.join(bDir, 'package.json')) &&
        fs.existsSync(path.join(bDir, 'lib', 'index.js')) &&
        fs.existsSync(path.join(bDir, 'WAProto', 'index.js')) &&
        Boolean(resolveFromDir('@whiskeysockets/baileys', rootDir))
    );
}

function findMissingPackage(rootDir = ROOT_DIR) {
    const missingNpm = findMissingNpmPackage(rootDir);
    if (missingNpm) return missingNpm;
    if (!isBaileysInstalled(rootDir)) return '@whiskeysockets/baileys';
    return null;
}

function downloadToFile(url, destFile, redirectsLeft = 5) {
    return new Promise((resolve, reject) => {
        https
            .get(url, { headers: { 'User-Agent': 'zeroix-whatsapp-bootstrap/1.0' } }, (res) => {
                if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
                    res.resume();
                    return downloadToFile(res.headers.location, destFile, redirectsLeft - 1).then(resolve, reject);
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    return reject(new Error(`HTTP ${res.statusCode} saat mengunduh Baileys`));
                }
                const out = fs.createWriteStream(destFile);
                res.pipe(out);
                out.on('finish', () => out.close(() => resolve(destFile)));
                out.on('error', reject);
                res.on('error', reject);
            })
            .on('error', reject);
    });
}

async function installBaileysRuntime(rootDir = ROOT_DIR) {
    if (isBaileysInstalled(rootDir)) return false;
    const tar = createRequire(path.join(rootDir, 'package.json'))('tar');
    const bDir = path.join(rootDir, 'node_modules', '@whiskeysockets', 'baileys');
    const tmpTgz = path.join(rootDir, `.baileys-tmp-${Date.now()}.tgz`);

    fs.mkdirSync(bDir, { recursive: true });
    console.log('[Zeroix WA Bootstrap] Mengunduh & mengekstrak runtime RahmadTenpoles/baileys (tanpa bloat node_modules)...');
    try {
        await downloadToFile(BAILEYS_TARBALL_URL, tmpTgz);
        await tar.extract({
            file: tmpTgz,
            cwd: bDir,
            strip: 1,
            filter: (entryPath) => {
                const clean = String(entryPath || '').replace(/^\.\//, '').replace(/^[^/]+\//, '');
                if (!clean || clean.startsWith('node_modules/') || clean === 'node_modules') return false;
                return (
                    clean === 'package.json' ||
                    clean === 'README.md' ||
                    clean.startsWith('lib/') ||
                    clean.startsWith('WAProto/')
                );
            },
        });
    } finally {
        try {
            if (fs.existsSync(tmpTgz)) fs.unlinkSync(tmpTgz);
        } catch {}
    }

    if (!isBaileysInstalled(rootDir)) {
        throw new Error('Ekstraksi runtime @whiskeysockets/baileys selesai tetapi lib/index.js tidak ditemukan.');
    }
    console.log('[Zeroix WA Bootstrap] @whiskeysockets/baileys siap digunakan.');
    return true;
}

function runNpmInstall(rootDir = ROOT_DIR) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const res = spawnSync(
        npmCmd,
        ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-bin-links'],
        {
            cwd: rootDir,
            stdio: 'inherit',
            env: process.env,
        }
    );
    if (res.status !== 0) {
        throw new Error(`npm install gagal (exit ${res.status ?? 'unknown'}).`);
    }
}

async function ensureDependencies(rootDir = ROOT_DIR, opts = {}) {
    ensureEnvFile(rootDir);
    if (process.env.ZEROIX_SKIP_DEP_CHECK === '1') {
        return { ok: true, installed: false };
    }

    if (opts.baileysOnly) {
        await installBaileysRuntime(rootDir);
        return { ok: true, installed: true };
    }

    let didInstall = false;
    const missingNpm = findMissingNpmPackage(rootDir);
    if (missingNpm) {
        console.warn(`[Zeroix WA Bootstrap] Modul "${missingNpm}" belum terpasang. Menjalankan npm install --omit=dev...`);
        runNpmInstall(rootDir);
        didInstall = true;
    }

    if (!isBaileysInstalled(rootDir)) {
        await installBaileysRuntime(rootDir);
        didInstall = true;
    }

    const stillMissing = findMissingPackage(rootDir);
    if (stillMissing) {
        throw new Error(`Modul "${stillMissing}" masih belum lengkap setelah instalasi.`);
    }
    return { ok: true, installed: didInstall };
}

if (require.main === module) {
    const baileysOnly = process.argv.includes('--baileys-only');
    ensureDependencies(ROOT_DIR, { baileysOnly }).catch((err) => {
        console.error('[Zeroix WA Bootstrap ERROR]', err.message);
        process.exit(1);
    });
}

module.exports = {
    REQUIRED_PACKAGES,
    NPM_PACKAGES,
    ensureEnvFile,
    findMissingNpmPackage,
    isBaileysInstalled,
    findMissingPackage,
    installBaileysRuntime,
    ensureDependencies,
};
