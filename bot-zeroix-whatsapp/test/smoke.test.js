// test/smoke.test.js - Verifikasi logika parser tombol Baileys, routing serba tombol & integrasi Opsi 4
'use strict';

const assert = require('assert');
const Module = require('module');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sentMessages = [];
const firebasePatches = [];
let mockStoreSettings = { instantUnlock: false, referralPercent: 5 };
const mockOrder = {
    invoice: 'INV-TEST123',
    productName: 'Panel Public 2GB',
    total: 5000,
    status: 'paid',
    orderType: 'new',
    createdAt: 1733220000000,
    provision: {
        status: 'done',
        kind: 'panel',
        mode: 'public',
        username: 'tester01',
        email: '6281234567890@gmail.com',
        phone: '081234567890',
        serverName: 'Bot WA',
        panelUrl: 'https://assistantzeroix.bypstar7.online',
        expiredAt: 1735812000000,
    },
};

// Stub modul eksternal (Baileys, node-fetch, chalk, express, pino, qrcode, dotenv) agar test offline selalu deterministik
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === '@whiskeysockets/baileys' || request === 'sharp' || String(request).endsWith('baileysLoader')) {
        return {
            default: () => ({}),
            useMultiFileAuthState: async () => ({ state: { creds: {} }, saveCreds: () => {} }),
            fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
            Browsers: { ubuntu: () => ['Ubuntu', 'Chrome', '20.0'] },
            DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
            jidNormalizedUser: (j) => String(j || '').replace(/:\d+/, ''),
            getContentType: (m) => (m && typeof m === 'object' ? Object.keys(m)[0] : ''),
            prepareWAMessageMedia: async () => ({}),
            generateWAMessageFromContent: (jid, message) => ({ key: { id: 'MSG_' + Date.now(), remoteJid: jid }, message }),
            proto: {
                WebMessageInfo: {
                    Status: { ERROR: 0, PENDING: 1, SERVER_ACK: 2, DELIVERY_ACK: 3, READ: 4, PLAYED: 5 },
                },
                Message: {
                    InteractiveMessage: {
                        create: (x) => x,
                        Body: { create: (x) => x },
                        Footer: { create: (x) => x },
                        Header: { create: (x) => x },
                        NativeFlowMessage: { create: (x) => x },
                    },
                },
            },
        };
    }
    if (request === 'node-fetch') {
        return async (url, opts = {}) => {
            const u = String(url);
            if (u.includes('store_settings')) {
                if (opts.method === 'PATCH') {
                    const body = JSON.parse(opts.body);
                    mockStoreSettings = { ...mockStoreSettings, ...body };
                    firebasePatches.push(body);
                }
                return { ok: true, status: 200, text: async () => JSON.stringify(mockStoreSettings) };
            }
            if (u.includes('store_orders')) {
                const payload = { ord_test_001: mockOrder };
                return { ok: true, status: 200, text: async () => JSON.stringify(u.includes('ord_test_001') ? mockOrder : payload) };
            }
            if (u.includes('/status/nodes')) {
                return {
                    ok: true,
                    status: 200,
                    text: async () =>
                        JSON.stringify({
                            nodes: {
                                public: { online: true, osMemoryMb: 26624, memoryUsedMb: 4096, freePorts: 25 },
                            },
                        }),
                };
            }
            return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, data: {} }) };
        };
    }
    if (request === 'chalk') {
        const fn = (s) => String(s);
        const proxy = new Proxy(fn, { get: () => proxy });
        return proxy;
    }
    if (request === 'dotenv') return { config: () => ({}) };
    if (request === 'express') {
        const app = () => {};
        app.use = () => {};
        app.get = () => {};
        app.post = () => {};
        const ex = () => app;
        ex.json = () => () => {};
        return ex;
    }
    if (request === 'pino') return () => ({ level: 'silent' });
    if (request === 'qrcode') return { toString: async () => '[QR]' };
    return origLoad.apply(this, arguments);
};

process.env.FIREBASE_SECRET = 'test_secret_value';
process.env.WA_OWNER_NUMBERS = '62895416479539';

const { parseIncomingMessage, trackOutgoingId, buildMenuQuoted, takePendingAckFallback } = require(path.join(ROOT, 'src/waUi'));
const { dispatchMessage, formatCredentialsText } = require(path.join(ROOT, 'src/handlers'));

async function run() {
    let lastRelayedId = '';
    const mockSock = {
        user: { id: '628111111111:1@s.whatsapp.net', lid: '999888777666@lid' },
        waUploadToServer: async () => ({}),
        relayMessage: async (jid, message, opts = {}) => {
            lastRelayedId = opts?.messageId || '';
            sentMessages.push({ type: 'interactive', jid, message, id: lastRelayedId });
            return { key: { id: lastRelayedId || 'OUT_1' } };
        },
        sendMessage: async (jid, content) => {
            sentMessages.push({ type: content?.react ? 'react' : 'text', jid, content });
            return { key: { id: 'OUT_2' } };
        },
    };

    // 1. Uji ekstraksi buttonId dari interactiveResponseMessage (nativeFlowResponseMessage)
    const parsedBtn = parseIncomingMessage(mockSock, {
        key: { id: 'IN_1', remoteJid: '62895416479539@s.whatsapp.net', fromMe: false },
        message: {
            interactiveResponseMessage: {
                nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: 'zx:unlock:toggle' }) },
            },
        },
    });
    assert.strictEqual(parsedBtn.isOwner, true);
    assert.strictEqual(parsedBtn.buttonId, 'zx:unlock:toggle');

    // 2. Uji klik tombol Toggle Instant Auto-Unlock (Opsi 4) oleh Owner
    await dispatchMessage(mockSock, parsedBtn);
    assert.strictEqual(mockStoreSettings.instantUnlock, true);
    assert.strictEqual(firebasePatches.length, 1);
    assert.ok(sentMessages.length >= 1);

    // 3. Uji klik preset Komisi Referral 10% oleh Owner
    const parsedRef = parseIncomingMessage(mockSock, {
        key: { id: 'IN_2', remoteJid: '62895416479539@s.whatsapp.net', fromMe: false },
        message: { buttonsResponseMessage: { selectedButtonId: 'zx:ref:set:10' } },
    });
    await dispatchMessage(mockSock, parsedRef);
    assert.strictEqual(mockStoreSettings.referralPercent, 10);

    // 4. Uji pelanggan forward teks bukti struk dengan Invoice (Opsi 4 Instant Auto-Unlock aktif)
    const beforeCount = sentMessages.length;
    const parsedCust = parseIncomingMessage(mockSock, {
        key: { id: 'IN_3', remoteJid: '6281234567890@s.whatsapp.net', fromMe: false },
        message: { conversation: '*BUKTI TRANSAKSI*\nInvoice: INV-TEST123\nMohon buka kunci.' },
    });
    assert.strictEqual(parsedCust.isOwner, false);
    await dispatchMessage(mockSock, parsedCust);
    assert.ok(sentMessages.length > beforeCount, 'Bot harus membalas pelanggan + mengirim notif ke owner');

    // 5. Uji format kredensial panel
    const credsTxt = formatCredentialsText(mockOrder);
    assert.ok(credsTxt.includes('tester01') && credsTxt.includes('INV-TEST123'));

    // 6. Uji pesan WhatsApp Web (3EB0 22 karakter) & nested container deviceSentMessage -> ephemeralMessage tidak terblokir
    const webMenuMsg = parseIncomingMessage(mockSock, {
        key: { id: '3EB01234567890ABCDEF12', remoteJid: '62895416479539@s.whatsapp.net', fromMe: false },
        message: {
            deviceSentMessage: {
                destinationJid: '628111111111@s.whatsapp.net',
                message: {
                    ephemeralMessage: {
                        message: { extendedTextMessage: { text: '\u200Bmenu' } },
                    },
                },
            },
        },
    });
    assert.strictEqual(webMenuMsg.isBaileys, false, 'Pesan WhatsApp Web 3EB0 harus tetap diproses');
    assert.strictEqual(webMenuMsg.text, 'menu');
    const beforeMenuCount = sentMessages.length;
    await dispatchMessage(mockSock, webMenuMsg);
    assert.ok(sentMessages.length > beforeMenuCount, 'Bot harus membalas command menu dari WhatsApp Web');

    // 7. Uji self-chat manusia (fromMe=true bukan ID bot) vs ID keluar bot sendiri (trackOutgoingId)
    const humanSelfMsg = parseIncomingMessage(mockSock, {
        key: { id: '3EB0AAAABBBBCCCCDDDDEE', remoteJid: '999888777666@lid', fromMe: true },
        message: { conversation: 'menu' },
    });
    assert.strictEqual(humanSelfMsg.isBaileys, false);
    assert.strictEqual(humanSelfMsg.isOwner, true);

    trackOutgoingId('MSG_SENT_BY_BOT_01');
    const botEchoMsg = parseIncomingMessage(mockSock, {
        key: { id: 'MSG_SENT_BY_BOT_01', remoteJid: '62895416479539@s.whatsapp.net', fromMe: true },
        message: { conversation: 'echo' },
    });
    assert.strictEqual(botEchoMsg.isBaileys, true, 'ID keluar milik bot sendiri harus difilter agar tidak looping');

    // 8. Uji orderMessage fake quoted & ACK error fallback payload
    const quotedCard = buildMenuQuoted(mockSock, 'Dashboard');
    assert.ok(quotedCard?.message?.orderMessage?.sellerJid?.endsWith('@s.whatsapp.net'));
    assert.ok(lastRelayedId, 'Harus menghasilkan messageId untuk relayMessage');
    const fb = takePendingAckFallback(lastRelayedId);
    assert.ok(fb && fb.text.includes('DASHBOARD OWNER'), 'Fallback ACK error harus menyimpan versi teks');
    assert.strictEqual(takePendingAckFallback(lastRelayedId), null, 'Fallback hanya boleh diambil sekali');

    const lastInteractive = [...sentMessages].reverse().find((m) => m.type === 'interactive');
    const im = lastInteractive?.message?.viewOnceMessage?.message?.interactiveMessage;
    assert.strictEqual(im?.header?.title, '', 'Header title harus kosong seperti pola website menu.js');
    assert.ok(Array.isArray(im?.contextInfo?.mentionedJid) && im.contextInfo.mentionedJid.length === 1);

    console.log('ALL_WA_BOT_SMOKE_TESTS_OK');
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});
