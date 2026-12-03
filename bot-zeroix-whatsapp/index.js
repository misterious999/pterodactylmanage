// index.js - Entrypoint Bot WhatsApp ZeroixDark (Pterodactyl Panel Ready)
'use strict';

const { ensureDependencies } = require('./src/ensureDeps');

async function main() {
    await ensureDependencies();

    const chalk = require('chalk');

    const dns = require('dns');
    if (typeof dns.setDefaultResultOrder === 'function') {
        dns.setDefaultResultOrder('ipv4first');
    }

    const config = require('./src/config');
    const { createWebhookServer } = require('./src/webhookServer');
    const { startWhatsAppBot, getSocket } = require('./src/waBot');

    console.log(
        chalk.cyan.bold(`
==================================================
   ${config.store.name} · WHATSAPP INSTANT BOT
   Engine : @whiskeysockets/baileys (Button UI)
   Control: Opsi 4 Instant Auto-Unlock + Orders
==================================================`)
    );

    if (!config.firebase.secret) {
        console.log(
            chalk.yellow(
                '[PERINGATAN] FIREBASE_SECRET belum diisi di .env/Variables. Tombol Toggle Auto-Unlock & Daftar Order butuh FIREBASE_SECRET.'
            )
        );
    }

    let httpServer = null;
    if (config.server.enabled) {
        const app = createWebhookServer(getSocket);
        httpServer = app.listen(config.server.port, '0.0.0.0', () => {
            console.log(chalk.blue(`[HTTP] Healthcheck & Webhook Reminder aktif di port :${config.server.port}`));
        });
        httpServer.on('error', (err) => {
            console.error(chalk.red('[HTTP ERROR]'), err.message);
        });
    }

    await startWhatsAppBot();

    for (const sig of ['SIGINT', 'SIGTERM']) {
        process.on(sig, () => {
            console.log(chalk.yellow(`\n[SHUTDOWN] Menerima ${sig}, menutup server HTTP...`));
            if (httpServer) {
                try { httpServer.close(); } catch {}
            }
            process.exit(0);
        });
    }
}

main().catch((err) => {
    console.error('[FATAL STARTUP ERROR]', err.message);
    process.exit(1);
});
