// src/config.js - Konfigurasi Terpusat Bot WhatsApp ZeroixDark
'use strict';

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const envPath = path.join(rootDir, '.env');
const envExamplePath = path.join(rootDir, '.env.example');
if (!fs.existsSync(envPath) && fs.existsSync(envExamplePath)) {
    try { fs.copyFileSync(envExamplePath, envPath); } catch {}
}

require('dotenv').config({ path: envPath });

const cleanUrl = (u, fallback = '') => String(u || fallback).trim().replace(/\/+$/, '');
const cleanPhone = (p) => {
    let digits = String(p || '').replace(/\D/g, '');
    if (digits.startsWith('0')) digits = '62' + digits.slice(1);
    return digits;
};
const parseBool = (val, def = false) => {
    if (val === undefined || val === null || val === '') return def;
    return !['false', '0', 'no', 'off'].includes(String(val).trim().toLowerCase());
};

const ownerNumbers = String(process.env.WA_OWNER_NUMBERS || '62895416479539')
    .split(',')
    .map(cleanPhone)
    .filter((d) => d.length >= 9);

const rawPairCode = String(process.env.WA_PAIRING_CODE || 'ZEROIXWA')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8)
    .padEnd(8, 'X');

const rawPort = process.env.SERVER_PORT || process.env.PORT || '3000';
const parsedPort = parseInt(rawPort, 10);

module.exports = {
    rootDir,
    sessionDir: path.join(rootDir, 'session'),
    dataDir: path.join(rootDir, 'data'),
    whatsapp: {
        pairingNumber: cleanPhone(process.env.WA_PAIRING_NUMBER || ''),
        pairingCode: rawPairCode,
        ownerNumbers: [...new Set(ownerNumbers)],
        ownerJids: [...new Set(ownerNumbers)].map((n) => `${n}@s.whatsapp.net`),
        notifyPaidToOwner: parseBool(process.env.WA_NOTIFY_PAID_TO_OWNER, true),
        orderPollMs: Math.max(10000, (parseInt(process.env.ORDER_POLL_SECONDS || '20', 10) || 20) * 1000),
    },
    store: {
        name: String(process.env.STORE_NAME || 'ZEROIX DARK MARKET').trim(),
        url: cleanUrl(process.env.STORE_URL, 'https://zeroixdarkmarket.web.id/store'),
        loginUrl: cleanUrl(process.env.WEB_LOGIN_URL, 'https://zeroixdarkmarket.web.id/login'),
    },
    firebase: {
        databaseURL: cleanUrl(process.env.FIREBASE_DATABASE_URL, 'https://cobaaja-ac5d0-default-rtdb.firebaseio.com'),
        secret: String(process.env.FIREBASE_SECRET || '').trim(),
        workerUrl: cleanUrl(process.env.WORKER_URL, 'https://api.zeroixdarkmarket.web.id'),
        workerFallbackUrl: cleanUrl(process.env.WORKER_FALLBACK_URL, 'https://zeroix-gatekeeper.benak211.workers.dev'),
        workerOrigin: cleanUrl(process.env.WORKER_ORIGIN, 'https://zeroixdarkmarket.web.id'),
    },
    server: {
        enabled: parseBool(process.env.WEBHOOK_ENABLED, true),
        port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000,
        gatewayToken: String(process.env.WA_GATEWAY_TOKEN || '').trim(),
        isPterodactyl: Boolean(process.env.SERVER_PORT || process.env.PTERODACTYL_SERVER_UUID),
    },
};
