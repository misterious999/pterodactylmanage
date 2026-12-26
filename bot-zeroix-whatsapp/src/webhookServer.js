// src/webhookServer.js - Server HTTP Pterodactyl Healthcheck & Receiver WA_GATEWAY_URL (Opsi 3)
'use strict';

const crypto = require('crypto');
const express = require('express');
const config = require('./config');
const { btnUrl, btnReply, sendButtons, formatWIB } = require('./waUi');

function safeTokenMatch(given, expected) {
    const a = crypto.createHash('sha256').update(String(given || '')).digest();
    const b = crypto.createHash('sha256').update(String(expected || '')).digest();
    return crypto.timingSafeEqual(a, b);
}

function createWebhookServer(getSocketFn) {
    const app = express();
    app.use(express.json({ limit: '1mb' }));

    app.get('/', (req, res) => {
        const sock = getSocketFn();
        res.json({
            name: 'ZeroixDark WhatsApp Bot',
            online: Boolean(sock && sock.user),
            user: sock?.user?.id || null,
            uptimeSeconds: Math.floor(process.uptime()),
            timestamp: Date.now(),
        });
    });

    app.post('/webhook/reminder', async (req, res) => {
        const token = config.server.gatewayToken;
        if (token) {
            const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
            if (!auth || !safeTokenMatch(auth, token)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
        }

        const reminders = Array.isArray(req.body?.reminders) ? req.body.reminders : [];
        res.json({ ok: true, received: reminders.length });

        const sock = getSocketFn();
        if (!sock || !sock.user || !reminders.length) return;

        for (const r of reminders) {
            let digits = String(r.phone || '').replace(/\D/g, '');
            if (digits.startsWith('0')) digits = '62' + digits.slice(1);
            if (digits.length < 9) continue;

            const jid = `${digits}@s.whatsapp.net`;
            const stageTxt =
                r.stage === 'grace'
                    ? '⚠️ *MASA TENGGANG (SUSPEND)*'
                    : r.stage === 'h1'
                      ? '⏰ *PENGINGAT H-1 EXPIRED*'
                      : r.stage === 'h7'
                        ? '🔔 *PENGINGAT H-7 EXPIRED*'
                        : r.stage === 'h14'
                          ? '📅 *PENGINGAT H-14 EXPIRED*'
                          : /^m\d+$/i.test(String(r.stage || ''))
                            ? '📆 *PENGINGAT BULANAN LAYANAN*'
                            : '🔔 *PENGINGAT EXPIRED*';
            const body = [
                stageTxt,
                '',
                `• *Layanan:* ${r.nama || r.username} (${String(r.mode || '-').toUpperCase()})`,
                `• *Berakhir:* ${formatWIB(r.expiredAt)}`,
                '',
                'Tekan tombol di bawah untuk perpanjang 1-klik agar server tidak terhapus.',
            ].join('\n');

            await sendButtons(sock, jid, {
                title: `⏰ PERINGATAN MASA AKTIF · ${config.store.name}`,
                body,
                buttons: [
                    btnUrl('🔄 Perpanjang 1-Klik Sekarang', r.renewUrl || config.store.url),
                    btnReply('🏠 Menu Toko', 'zx:cust:home'),
                ],
            }).catch(() => {});
        }
    });

    return app;
}

module.exports = { createWebhookServer };
