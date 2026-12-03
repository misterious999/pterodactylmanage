// src/waBot.js - Mesin Koneksi Baileys (Pairing Code 8-digit Pterodactyl Ready) & Watcher Order Lunas
'use strict';

const fs = require('fs');
const readline = require('readline');
const chalk = require('chalk');
const Pino = require('pino');
const QRCode = require('qrcode');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    Browsers,
    DisconnectReason,
} = require('./baileysLoader');

const config = require('./config');
const { parseIncomingMessage, sendButtons, btnReply, btnCopy, formatRp } = require('./waUi');
const { dispatchMessage, formatCredentialsText } = require('./handlers');
const bridge = require('./zeroixBridge');

let activeSocket = null;
let reconnecting = false;
let watcherTimer = null;
const knownPaidIds = new Set();
let watcherBootstrapped = false;
const sentMessageStore = new Map();
const processedMessageKeys = new Set();

function rememberSentMessage(msg) {
    const id = msg?.key?.id;
    if (!id || !msg?.message) return;
    if (sentMessageStore.size >= 500) {
        const first = sentMessageStore.keys().next().value;
        if (first) sentMessageStore.delete(first);
    }
    sentMessageStore.set(id, msg.message);
}

function markMessageProcessed(keyStr) {
    if (!keyStr) return false;
    if (processedMessageKeys.has(keyStr)) return true;
    if (processedMessageKeys.size >= 2000) {
        const first = processedMessageKeys.values().next().value;
        if (first) processedMessageKeys.delete(first);
    }
    processedMessageKeys.add(keyStr);
    return false;
}

function getMessageTimestampSec(raw) {
    const ts = raw?.messageTimestamp;
    if (!ts) return 0;
    if (typeof ts === 'object' && typeof ts.toNumber === 'function') return ts.toNumber();
    if (typeof ts === 'object' && typeof ts.low === 'number') return ts.low;
    return Number(ts) || 0;
}

function getSocket() {
    return activeSocket;
}

function askConsoleQuestion(promptText) {
    return new Promise((resolve) => {
        if (!process.stdin || !process.stdin.isTTY) {
            // Pada console Pterodactyl yang non-TTY stdin masih bisa menerima baris input
            const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
            const timer = setTimeout(() => {
                try { rl.close(); } catch {}
                resolve('');
            }, 45000);
            rl.question(promptText, (ans) => {
                clearTimeout(timer);
                try { rl.close(); } catch {}
                resolve(String(ans || '').trim());
            });
            return;
        }
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question(promptText, (ans) => {
            rl.close();
            resolve(String(ans || '').trim());
        });
    });
}

async function pollNewPaidOrders() {
    const sock = activeSocket;
    if (!sock || !sock.user || !config.firebase.secret || !config.whatsapp.notifyPaidToOwner) return;
    if (!config.whatsapp.ownerJids.length) return;

    try {
        const orders = await bridge.getRecentOrders(12);
        if (!watcherBootstrapped) {
            orders.forEach((o) => {
                if (bridge.isOrderPaid(o)) knownPaidIds.add(o.nexId);
            });
            watcherBootstrapped = true;
            return;
        }

        for (const o of orders) {
            if (!bridge.isOrderPaid(o) || knownPaidIds.has(o.nexId)) continue;
            knownPaidIds.add(o.nexId);

            const provDone = o.provision?.status === 'done';
            const buttons = [btnReply('🔍 Buka Detail Order', `zx:order:detail:${o.nexId}`)];
            if (provDone && o.provision?.phone) {
                buttons.unshift(btnReply('📤 Kirim Akses ke Pembeli', `zx:order:sendbuyer:${o.nexId}`));
                buttons.push(btnCopy('📋 Salin Data Akun', formatCredentialsText(o)));
            } else if (!provDone) {
                buttons.unshift(btnReply('⚡ Deploy Sekarang', `zx:order:apply:${o.nexId}`));
            }

            const body = [
                `• *Invoice:* ${o.invoice || o.nexId}`,
                `• *Produk:* ${o.productName || '-'}`,
                `• *Nominal:* ${formatRp(o.total ?? o.amount)}`,
                `• *Status Deploy:* ${provDone ? '✅ Otomatis (' + (o.provision?.username || '-') + ')' : '⏳ Siap Deploy'}`,
            ].join('\n');

            for (const ownerJid of config.whatsapp.ownerJids) {
                await sendButtons(sock, ownerJid, {
                    title: '💰 TRANSAKSI QRIS LUNAS MASUK',
                    body,
                    buttons,
                }).catch(() => {});
            }
        }
    } catch {}
}

function startOrderWatcher() {
    if (watcherTimer) return;
    watcherTimer = setInterval(pollNewPaidOrders, config.whatsapp.orderPollMs);
    setTimeout(pollNewPaidOrders, 5000);
}

async function startWhatsAppBot() {
    const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir);
    let waVersion = [2, 3000, 1015901307];
    try {
        const latest = await fetchLatestBaileysVersion();
        if (latest?.version) waVersion = latest.version;
    } catch {}

    const sock = makeWASocket({
        logger: Pino({ level: 'silent' }),
        browser: Browsers.ubuntu('Chrome'),
        auth: state,
        version: waVersion,
        printQRInTerminal: false,
        keepAliveIntervalMs: 30000,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 0,
        markOnlineOnConnect: true,
        syncFullHistory: false,
        emitOwnEvents: false,
        generateHighQualityLinkPreview: false,
        getMessage: async (key) => (key?.id ? sentMessageStore.get(key.id) : undefined),
    });

    sock.__zeroixCacheSent = rememberSentMessage;
    activeSocket = sock;
    sock.ev.on('creds.update', saveCreds);

    let pairingRequested = false;
    let useQrFallback = false;

    if (!sock.authState.creds.registered) {
        let number = config.whatsapp.pairingNumber;
        if (!number) {
            console.log(chalk.cyan('\n[PAIRING] Sesi WhatsApp belum login.'));
            const input = await askConsoleQuestion(
                chalk.yellow('Masukkan nomor WA bot (awalan 62, contoh 628xxx), atau tekan Enter untuk QR Code: ')
            );
            number = String(input || '').replace(/\D/g, '');
            if (number.startsWith('0')) number = '62' + number.slice(1);
        }

        if (number && number.length >= 9) {
            pairingRequested = true;
            setTimeout(async () => {
                try {
                    const code = await sock.requestPairingCode(number, config.whatsapp.pairingCode);
                    const formatted = code?.match(/.{1,4}/g)?.join('-') || code;
                    console.log(chalk.black.bgCyan.bold(`\n [ PAIRING CODE WHATSAPP: ${formatted} ] `));
                    console.log(chalk.gray(`Nomor: +${number} | Buka WhatsApp -> Perangkat Tertaut -> Tautkan dengan Nomor Telepon.\n`));
                } catch (err) {
                    console.error(chalk.red('[PAIRING ERROR]'), err.message);
                    useQrFallback = true;
                }
            }, 3000);
        } else {
            useQrFallback = true;
            console.log(chalk.yellow('[PAIRING] Nomor tidak diisi — menunggu QR Code di Console...'));
        }
    }

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr && (!pairingRequested || useQrFallback)) {
            try {
                const ascii = await QRCode.toString(qr, { type: 'terminal', small: true });
                console.log(chalk.cyan('\n[SCAN QR WHATSAPP]'));
                console.log(ascii);
            } catch {}
        }

        if (connection === 'open') {
            console.log(chalk.green.bold(`\n[ONLINE] Bot WhatsApp ZeroixDark terhubung sebagai ${sock.user?.id || 'bot'}`));
            startOrderWatcher();
        }

        if (connection === 'close') {
            const code = lastDisconnect?.error?.output?.statusCode;
            console.log(chalk.red(`[DISCONNECT] Koneksi terputus (status: ${code ?? 'unknown'})`));
            if (code === DisconnectReason.loggedOut || code === DisconnectReason.connectionReplaced) {
                console.log(chalk.bgRed.white(' Sesi logout/tertimpa. Menghapus folder ./session... '));
                try { fs.rmSync(config.sessionDir, { recursive: true, force: true }); } catch {}
                process.exit(1);
            }
            if (!reconnecting) {
                reconnecting = true;
                setTimeout(() => {
                    reconnecting = false;
                    startWhatsAppBot().catch((e) => console.error('[RECONNECT ERR]', e.message));
                }, 4000);
            }
        }
    });

    sock.ev.on('messages.upsert', async (chatUpdate) => {
        if (!Array.isArray(chatUpdate?.messages)) return;
        const isAppend = chatUpdate.type === 'append';
        if (chatUpdate.type !== 'notify' && !isAppend) return;

        const nowSec = Math.floor(Date.now() / 1000);
        for (const raw of chatUpdate.messages) {
            try {
                if (!raw?.key) continue;
                const jid = raw.key.remoteJid || raw.key.remoteJidAlt || '';
                if (!jid || jid === 'status@broadcast' || jid.endsWith('@newsletter')) continue;

                // Pada tipe 'append' (mis. pesan offline saat koneksi baru aktif), proses hanya pesan segar (<= 120 detik)
                if (isAppend) {
                    const ts = getMessageTimestampSec(raw);
                    if (!ts || nowSec - ts > 120) continue;
                }

                if (!raw.message) {
                    if (raw.messageStubType) {
                        console.warn(
                            chalk.yellow(
                                `[MSG STUB] Dari: ${jid} | stubType=${raw.messageStubType} | params=${JSON.stringify(raw.messageStubParameters || [])}`
                            )
                        );
                    }
                    continue;
                }

                const dedupKey = `${jid}:${raw.key.id || ''}`;
                if (raw.key.id && markMessageProcessed(dedupKey)) continue;

                const msg = parseIncomingMessage(sock, raw);
                if (!msg) {
                    console.log(chalk.gray(`[MSG SKIP] Tidak dapat diparse: remoteJid=${jid} id=${raw.key.id || '-'}`));
                    continue;
                }
                if (msg.isBaileys) continue;

                const preview = (msg.buttonId || msg.text || '').replace(/\s+/g, ' ').slice(0, 60);
                console.log(
                    chalk.cyan(`[MSG]`) +
                        ` Dari: +${msg.senderDigits || msg.sender} (${msg.isOwner ? 'OWNER' : 'USER'}, ${msg.isGroup ? 'Grup' : 'DM'}${msg.fromMe ? ', self' : ''}) | Teks: "${preview}"`
                );
                await dispatchMessage(sock, msg);
            } catch (err) {
                console.error(chalk.red('[HANDLER ERR]'), err.message);
            }
        }
    });

    return sock;
}

module.exports = { startWhatsAppBot, getSocket };
