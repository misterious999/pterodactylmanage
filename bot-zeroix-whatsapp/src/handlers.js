// src/handlers.js - Handler Serba Tombol Owner & Pelanggan (Opsi 4 Instant Auto-Unlock)
'use strict';

const config = require('./config');
const { formatRp, formatWIB, btnReply, btnUrl, btnCopy, sendButtons } = require('./waUi');
const bridge = require('./zeroixBridge');

const normalizeDigits62 = (raw) => {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.startsWith('0')) d = '62' + d.slice(1);
    return d;
};

function formatCredentialsText(ord) {
    const p = ord?.provision || {};
    if (p.kind === 'upgrade_panel') {
        return [
            `*UPGRADE SERVER BERHASIL*`,
            `Username: ${p.username || '-'}`,
            `Server: ${p.serverName || '-'}`,
            `Panel: ${p.panelUrl || '-'}`,
            `RAM Baru: ${p.ram === 0 ? 'Unlimited' : Math.round((p.ram || 0) / 1024) + ' GB'}`,
            `Invoice: ${ord.invoice || ord.nexId}`,
        ].join('\n');
    }
    if (p.kind === 'renew_panel' || p.kind === 'renew_role') {
        return [
            `*PERPANJANGAN MASA AKTIF (+30 HARI)*`,
            `Username: ${p.username || '-'}`,
            `Link: ${p.panelUrl || p.loginUrl || '-'}`,
            `Expired Baru: ${formatWIB(p.expiredAt)}`,
            `Invoice: ${ord.invoice || ord.nexId}`,
        ].join('\n');
    }
    if (p.kind === 'role') {
        return [
            `*DATA AKUN WEBSITE (${String(p.role || 'role').toUpperCase()})*`,
            `Username: ${p.username || '-'}`,
            `Login: ${p.loginUrl || config.store.loginUrl}`,
            `Expired: ${formatWIB(p.expiredAt)}`,
            `Invoice: ${ord.invoice || ord.nexId}`,
        ].join('\n');
    }
    return [
        `*DATA AKUN PANEL PTERODACTYL*`,
        `Mode: ${String(p.mode || '-').toUpperCase()}`,
        `Username: ${p.username || '-'}`,
        `Email: ${p.email || '-'}`,
        `Server: ${p.serverName || '-'}`,
        `Link Panel: ${p.panelUrl || '-'}`,
        `Expired: ${formatWIB(p.expiredAt)}`,
        `Invoice: ${ord.invoice || ord.nexId}`,
    ].join('\n');
}

function extractOrderIdFromText(text) {
    const t = String(text || '');
    const mOrd = t.match(/\b(ord_[A-Za-z0-9_-]{4,80}|NEX-[A-Za-z0-9-]{1,64})\b/i);
    if (mOrd) return mOrd[1];
    const mInv = t.match(/\b((?:INV|RNW|UPG)-[A-Z0-9-]{4,40})\b/i);
    if (mInv) return mInv[1].toUpperCase();
    return '';
}

async function sendOwnerHome(sock, chatJid, quoted) {
    const settings = await bridge.getStoreSettings().catch(() => ({}));
    const instantOn = Boolean(settings.instantUnlock);
    const refPct =
        settings.referralPercent !== undefined && settings.referralPercent !== '' ? Number(settings.referralPercent) : 5;

    const body = [
        `Panel kontrol cepat ZeroixDark langsung dari WhatsApp (tanpa mengetik command).`,
        '',
        `• *Instant Auto-Unlock (Opsi 4):* ${instantOn ? '🟢 AKTIF' : '🔴 MATI (Manual WA)'}`,
        `• *Komisi Referral (Opsi 7):* ${refPct}%`,
        `• *Mode Bot:* Pterodactyl Ready`,
    ].join('\n');

    return sendButtons(sock, chatJid, {
        title: `⚡ DASHBOARD OWNER · ${config.store.name}`,
        body,
        footer: 'Klik tombol di bawah untuk kontrol instan',
        buttonTitle: 'Menu Kontrol Owner',
        sectionTitle: 'Kontrol Toko & Order',
        rows: [
            {
                title: instantOn ? '🔴 Matikan Instant Auto-Unlock' : '🟢 Nyalakan Instant Auto-Unlock',
                description: 'Ubah mode buka kredensial otomatis setelah QRIS lunas',
                id: 'zx:unlock:toggle',
            },
            {
                title: '📦 Daftar Order Terbaru',
                description: 'Lihat tagihan QRIS terbaru, cek lunas, & kirim akses',
                id: 'zx:orders:list',
            },
            {
                title: '📡 Cek Status Node Live',
                description: 'Pantau RAM, CPU, Disk & Slot Port Private/Public/V2',
                id: 'zx:nodes:status',
            },
            {
                title: '💰 Atur Komisi Referral (%)',
                description: `Pilih cepat persentase komisi referral (saat ini ${refPct}%)`,
                id: 'zx:ref:menu',
            },
            {
                title: '⚙️ Info Bot & Uptime',
                description: 'Cek port webhook WA_GATEWAY_URL & memori container',
                id: 'zx:bot:info',
            },
            {
                title: '🛒 Pratinjau Menu Pembeli',
                description: 'Lihat kartu tombol yang diterima pelanggan toko',
                id: 'zx:cust:home',
            },
        ],
        buttons: [
            btnReply(instantOn ? '🔴 Matikan Auto-Unlock' : '🟢 Aktifkan Auto-Unlock', 'zx:unlock:toggle'),
            btnReply('📦 Order Terbaru', 'zx:orders:list'),
            btnReply('📡 Status Node', 'zx:nodes:status'),
        ],
        quoted,
    });
}

async function sendNodeStatusCard(sock, chatJid, isOwner, quoted) {
    const nodes = await bridge.getNodeStatus();
    const fmtGb = (mb) => `${(Number(mb || 0) / 1024).toFixed(1).replace(/\.0$/, '')} GB`;
    const entries = [
        ['private', 'Private Node'],
        ['public', 'Public Node [DE]'],
        ['public_v2', 'Public V2 Node [ID]'],
    ];

    const lines = entries.map(([k, label]) => {
        const n = nodes[k];
        if (!n || !n.online) return `• *${label}:* 🔴 Offline / Maintenance`;
        const memTotal = Number(n.osMemoryMb || n.memoryTotalMb || 0);
        const memUsed = Number(n.memoryUsedMb ?? n.memoryAllocatedMb ?? 0);
        const slots = Number(n.freePorts || 0);
        return `• *${label}:* 🟢 Online | RAM ${fmtGb(memUsed)}/${fmtGb(memTotal)} | Slot Port: *${slots}*`;
    });

    return sendButtons(sock, chatJid, {
        title: '📡 TELEMETRI NODE ZEROIXDARK',
        body: lines.join('\n'),
        buttons: [
            btnReply('🔄 Refresh Node', 'zx:nodes:status'),
            btnUrl('🌐 Buka Halaman Status', `${config.store.url.replace(/\/store$/, '')}/status`),
            btnReply(isOwner ? '🏠 Menu Owner' : '🏠 Menu Toko', isOwner ? 'zx:owner:home' : 'zx:cust:home'),
        ],
        quoted,
    });
}

async function sendOrdersListCard(sock, chatJid, quoted) {
    const orders = await bridge.getRecentOrders(15);
    if (!orders.length) {
        return sendButtons(sock, chatJid, {
            title: '📦 DAFTAR ORDER',
            body: 'Belum ada transaksi QRIS tercatat di database.',
            buttons: [btnReply('🏠 Menu Owner', 'zx:owner:home')],
            quoted,
        });
    }

    const rows = orders.map((o) => {
        const provDone = o.provision?.status === 'done';
        const statusIcon = provDone ? '✅' : bridge.isOrderPaid(o) ? '💳' : o.status === 'pending' ? '⏳' : '❌';
        const userHint = o.provision?.username || o.renewTarget?.username || o.upgradeTarget?.username || '-';
        return {
            title: `${statusIcon} ${o.invoice || o.nexId} (${formatRp(o.total ?? o.amount)})`,
            description: `${o.productName || '-'} · User: ${userHint}`,
            id: `zx:order:detail:${o.nexId}`,
        };
    });

    return sendButtons(sock, chatJid, {
        title: `📦 ${orders.length} TRANSAKSI TERBARU`,
        body: 'Pilih salah satu transaksi dari tombol daftar di bawah untuk cek lunas, deploy otomatis, atau kirim akses ke pembeli.',
        buttonTitle: 'Pilih Order',
        sectionTitle: 'Daftar Order QRIS',
        rows,
        buttons: [btnReply('🔄 Muat Ulang', 'zx:orders:list'), btnReply('🏠 Menu Owner', 'zx:owner:home')],
        quoted,
    });
}

async function sendOrderDetailCard(sock, chatJid, nexId, quoted) {
    const ord = await bridge.findOrderByQuery(nexId);
    if (!ord) {
        return sendButtons(sock, chatJid, {
            title: 'Order Tidak Ditemukan',
            body: `Transaksi \`${nexId}\` tidak ditemukan di database.`,
            buttons: [btnReply('📦 Daftar Order', 'zx:orders:list'), btnReply('🏠 Menu Owner', 'zx:owner:home')],
            quoted,
        });
    }

    const prov = ord.provision || null;
    const paid = bridge.isOrderPaid(ord);
    const done = prov?.status === 'done';
    const body = [
        `• *Invoice:* ${ord.invoice || '-'}`,
        `• *ID Transaksi:* ${ord.nexId}`,
        `• *Produk:* ${ord.productName || '-'}`,
        `• *Nominal:* ${formatRp(ord.total ?? ord.amount)}`,
        `• *Status Bayar:* ${String(ord.status || '-').toUpperCase()}`,
        `• *Status Deploy:* ${done ? '✅ Selesai (' + (prov.username || '-') + ')' : paid ? '⏳ Siap Diproses' : 'Menunggu Bayar'}`,
        `• *No. WA Pembeli:* ${prov?.phone || '-'}`,
        `• *Dibuat:* ${formatWIB(ord.createdAt)}`,
    ].join('\n');

    const buttons = [];
    if (!paid) {
        buttons.push(btnReply('🔄 Cek Lunas JagoBayar', `zx:order:sync:${ord.nexId}`));
    } else if (!done) {
        buttons.push(btnReply('⚡ Deploy / Terapkan Sekarang', `zx:order:apply:${ord.nexId}`));
    } else {
        if (prov?.phone) buttons.push(btnReply('📤 Kirim Akses ke Pembeli', `zx:order:sendbuyer:${ord.nexId}`));
        buttons.push(btnCopy('📋 Salin Data Akun', formatCredentialsText(ord)));
    }
    buttons.push(btnReply('📦 Daftar Order', 'zx:orders:list'));
    buttons.push(btnReply('🏠 Menu Owner', 'zx:owner:home'));

    return sendButtons(sock, chatJid, {
        title: `🧾 DETAIL ORDER · ${ord.invoice || ord.nexId}`,
        body,
        buttons,
        quoted,
    });
}

async function sendCustomerHome(sock, chatJid, quoted) {
    const settings = await bridge.getStoreSettings().catch(() => ({}));
    const instantOn = Boolean(settings.instantUnlock);
    const storeUrl = config.store.url;

    const body = [
        `Halo! Selamat datang di *${config.store.name}*.`,
        '',
        `Mode Transaksi: ${instantOn ? '⚡ *Instant Auto-Unlock Aktif* (otomatis terbuka setelah lunas)' : '🔐 *Verifikasi Struk via WhatsApp*'}`,
        'Pilih kebutuhan kamu lewat tombol instan di bawah ini:',
    ].join('\n');

    return sendButtons(sock, chatJid, {
        title: `🛒 ${config.store.name}`,
        body,
        buttonTitle: 'Menu Layanan Cepat',
        sectionTitle: 'Layanan Pelanggan',
        rows: [
            { title: '📦 Lacak / Cek Invoice QRIS', description: 'Cek status bayar atau buka ulang akses panel', id: 'zx:cust:askinv' },
            { title: '📡 Cek Status Node & Slot Kosong', description: 'Cek kapasitas server Private, Public DE & V2', id: 'zx:nodes:status' },
            { title: '👨‍💻 Panggil Owner Manusia', description: 'Kirim notifikasi cepat agar Owner segera merespons', id: 'zx:cust:pingowner' },
        ],
        buttons: [
            btnUrl('🛒 Buka Katalog Toko', storeUrl),
            btnUrl('👤 Portal & Reset Password', `${storeUrl}?portal=`),
            btnUrl('🔄 Perpanjang / Upgrade RAM', `${storeUrl}?renew=`),
        ],
        quoted,
    });
}

async function handleInvoiceLookupForUser(sock, msg, queryId) {
    const ord = await bridge.findOrderByQuery(queryId).catch(() => null);
    if (!ord) {
        return sendButtons(sock, msg.chat, {
            title: 'Invoice Tidak Ditemukan',
            body: `Kode transaksi *${queryId}* belum ditemukan. Pastikan format Invoice (contoh: \`INV-...\`) benar.`,
            buttons: [btnReply('👨‍💻 Panggil Owner', 'zx:cust:pingowner'), btnReply('🏠 Menu Toko', 'zx:cust:home')],
            quoted: msg.raw,
        });
    }

    let statusNow = ord.status;
    if (!bridge.isOrderPaid(ord)) {
        try {
            const st = await bridge.payAction('status', { nexpay_transaction_id: ord.nexId });
            if (st?.status) statusNow = st.status;
            ord.status = statusNow;
            if (st?.panel && !ord.provision) ord.provision = { status: 'done', ...st.panel };
        } catch {}
    }

    if (!bridge.isOrderPaid(ord)) {
        return sendButtons(sock, msg.chat, {
            title: `⏳ TAGIHAN BELUM LUNAS · ${ord.invoice}`,
            body: `Produk: *${ord.productName || '-'}*\nNominal: *${formatRp(ord.total ?? ord.amount)}*\nStatus: *${String(statusNow || 'pending').toUpperCase()}*\n\nJika kamu baru saja membayar, klik tombol cek ulang di bawah.`,
            buttons: [
                btnReply('🔄 Cek Status Bayar', `zx:cust:sync:${ord.nexId}`),
                btnUrl('💳 Buka Halaman Toko', config.store.url),
            ],
            quoted: msg.raw,
        });
    }

    // Jika sudah lunas tapi belum di-provision, coba proses otomatis
    if (ord.provision?.status !== 'done' && (ord.pendingData || ord.orderType === 'renew' || ord.orderType === 'upgrade')) {
        try {
            const act = ord.orderType === 'renew' ? 'renew-apply' : ord.orderType === 'upgrade' ? 'upgrade-apply' : 'provision';
            const provRes = await bridge.payAction(act, { nexpay_transaction_id: ord.nexId });
            if (provRes) ord.provision = { status: 'done', ...provRes };
        } catch {}
    }

    const settings = await bridge.getStoreSettings().catch(() => ({}));
    const instantOn = Boolean(settings.instantUnlock);
    const prov = ord.provision || {};
    const buyerPhone62 = normalizeDigits62(prov.phone);
    const isPhoneMatch = Boolean(buyerPhone62 && msg.senderDigits === buyerPhone62);

    if (prov.status === 'done' && (msg.isOwner || isPhoneMatch || instantOn)) {
        const creds = formatCredentialsText(ord);
        const targetUrl = prov.panelUrl || prov.loginUrl || config.store.url;
        const buttons = [
            btnUrl('🚀 Buka Halaman Login', targetUrl),
            btnCopy('📋 Salin Data Akun', creds),
            btnUrl('👤 Portal Mandiri', `${config.store.url}?portal=${encodeURIComponent(prov.username || '')}`),
        ];
        if (!msg.isOwner) {
            notifyOwnersOrderProof(sock, ord, msg.senderDigits, true).catch(() => {});
        }
        return sendButtons(sock, msg.chat, {
            title: `🔓 AKSES TERBUKA OTOMATIS · ${ord.invoice}`,
            body: `${creds}\n\n${instantOn ? '⚡ Mode *Instant Auto-Unlock* aktif.' : '✅ Nomor WhatsApp terverifikasi cocok dengan pesanan.'}`,
            buttons,
            quoted: msg.raw,
        });
    }

    // Jika mode manual atau nomor WA berbeda, teruskan ke Owner dengan 1 tombol Kirim ke Pembeli
    if (!msg.isOwner) {
        await notifyOwnersOrderProof(sock, ord, msg.senderDigits, false);
    }
    return sendButtons(sock, msg.chat, {
        title: '📩 BUKTI DITERUSKAN KE OWNER',
        body: `Pesanan *${ord.invoice}* (${ord.productName}) berstatus *LUNAS*.\nBukti sudah diteruskan ke WhatsApp Owner untuk verifikasi cepat.`,
        buttons: [btnReply('🏠 Menu Toko', 'zx:cust:home')],
        quoted: msg.raw,
    });
}

async function notifyOwnersOrderProof(sock, ord, senderDigits, autoSent) {
    if (!config.whatsapp.ownerJids.length) return;
    const prov = ord.provision || {};
    const buttons = [btnReply('🔍 Buka Detail Order', `zx:order:detail:${ord.nexId}`)];
    if (!autoSent && prov.status === 'done' && prov.phone) {
        buttons.unshift(btnReply('📤 Kirim Akses ke Pembeli', `zx:order:sendbuyer:${ord.nexId}`));
    }
    const text = [
        `Pembeli menghubungi via WhatsApp (+${senderDigits}) untuk pesanan:`,
        `• *Invoice:* ${ord.invoice || ord.nexId}`,
        `• *Produk:* ${ord.productName || '-'}`,
        `• *Nominal:* ${formatRp(ord.total ?? ord.amount)}`,
        `• *Username:* ${prov.username || '-'}`,
        autoSent ? '✅ Data akun sudah otomatis dikirim bot (Instant Auto-Unlock / nomor cocok).' : '⏳ Menunggu Owner menekan tombol kirim akses di bawah.',
    ].join('\n');

    for (const ownerJid of config.whatsapp.ownerJids) {
        await sendButtons(sock, ownerJid, {
            title: autoSent ? '⚡ KONFIRMASI OTOMATIS TERKIRIM' : '🔔 PERMINTAAN BUKA KUNCI ORDER',
            body: text,
            buttons,
        }).catch(() => {});
    }
}

async function dispatchMessage(sock, msg) {
    if (!msg || msg.isBaileys) return;

    const btn = msg.buttonId;
    const text = msg.text;
    const low = text.toLowerCase();

    // ---------- HANDLE KLIK TOMBOL INTERAKTIF (zx:...) ----------
    if (btn && btn.startsWith('zx:')) {
        const parts = btn.split(':');
        const area = parts[1];
        const act = parts[2];
        const arg = parts.slice(3).join(':');

        const ownerOnly = area === 'owner' || area === 'unlock' || area === 'orders' || area === 'order' || area === 'ref' || area === 'bot';
        if (ownerOnly && !msg.isOwner) {
            return sendButtons(sock, msg.chat, {
                title: 'Akses Khusus Owner',
                body: 'Tombol kontrol toko ini hanya dapat dipakai oleh nomor Owner.',
                buttons: [btnReply('🏠 Menu Toko', 'zx:cust:home')],
                quoted: msg.raw,
            });
        }

        if (btn === 'zx:owner:home') return sendOwnerHome(sock, msg.chat, msg.raw);
        if (btn === 'zx:cust:home') return sendCustomerHome(sock, msg.chat, msg.raw);
        if (btn === 'zx:nodes:status') return sendNodeStatusCard(sock, msg.chat, msg.isOwner, msg.raw);

        if (btn === 'zx:unlock:toggle') {
            const cur = await bridge.getStoreSettings();
            const next = !cur.instantUnlock;
            await bridge.setInstantUnlock(next);
            return sendOwnerHome(sock, msg.chat, msg.raw);
        }

        if (btn === 'zx:ref:menu') {
            const cur = await bridge.getStoreSettings().catch(() => ({}));
            const pct = cur.referralPercent !== undefined ? cur.referralPercent : 5;
            return sendButtons(sock, msg.chat, {
                title: '💰 ATUR KOMISI REFERRAL (OPSI 7)',
                body: `Komisi aktif saat ini: *${pct}%*.\nPilih persentase baru dengan 1 klik tombol di bawah:`,
                buttons: [
                    btnReply('0% (Nonaktif)', 'zx:ref:set:0'),
                    btnReply('5% (Standar)', 'zx:ref:set:5'),
                    btnReply('10% (Promo)', 'zx:ref:set:10'),
                    btnReply('15% (VIP)', 'zx:ref:set:15'),
                    btnReply('🏠 Menu Owner', 'zx:owner:home'),
                ],
                quoted: msg.raw,
            });
        }

        if (area === 'ref' && act === 'set') {
            await bridge.setReferralPercent(parseInt(arg, 10) || 0);
            return sendOwnerHome(sock, msg.chat, msg.raw);
        }

        if (btn === 'zx:bot:info') {
            const up = Math.floor(process.uptime());
            const mem = Math.round(process.memoryUsage().rss / 1024 / 1024);
            return sendButtons(sock, msg.chat, {
                title: '⚙️ STATUS CONTAINER BOT',
                body: [
                    `• *Environment:* ${config.server.isPterodactyl ? 'Panel Pterodactyl' : 'Server Lokal / VPS'}`,
                    `• *Port Webhook:* :${config.server.port}`,
                    `• *RAM Dipakai:* ${mem} MB`,
                    `• *Uptime:* ${up} detik`,
                    `• *Firebase Secret:* ${config.firebase.secret ? '✅ Terpasang' : '❌ Belum diisi'}`,
                ].join('\n'),
                buttons: [btnReply('🏠 Menu Owner', 'zx:owner:home')],
                quoted: msg.raw,
            });
        }

        if (btn === 'zx:orders:list') return sendOrdersListCard(sock, msg.chat, msg.raw);
        if (area === 'order' && act === 'detail') return sendOrderDetailCard(sock, msg.chat, arg, msg.raw);
        if (area === 'order' && act === 'sync') {
            await bridge.payAction('status', { nexpay_transaction_id: arg }).catch(() => {});
            return sendOrderDetailCard(sock, msg.chat, arg, msg.raw);
        }
        if (area === 'order' && act === 'apply') {
            const ord = await bridge.findOrderByQuery(arg);
            if (!ord) return sendOrderDetailCard(sock, msg.chat, arg, msg.raw);
            const ep = ord.orderType === 'renew' ? 'renew-apply' : ord.orderType === 'upgrade' ? 'upgrade-apply' : 'provision';
            await bridge.payAction(ep, { nexpay_transaction_id: ord.nexId });
            return sendOrderDetailCard(sock, msg.chat, ord.nexId, msg.raw);
        }
        if (area === 'order' && act === 'sendbuyer') {
            const ord = await bridge.findOrderByQuery(arg);
            const phone62 = normalizeDigits62(ord?.provision?.phone);
            if (!ord || !phone62) {
                return sendButtons(sock, msg.chat, {
                    title: 'Gagal Mengirim',
                    body: 'Order belum selesai dibuat atau nomor WhatsApp pembeli tidak tersedia.',
                    buttons: [btnReply('⬅️ Kembali', `zx:order:detail:${arg}`)],
                    quoted: msg.raw,
                });
            }
            const buyerJid = `${phone62}@s.whatsapp.net`;
            const creds = formatCredentialsText(ord);
            await sendButtons(sock, buyerJid, {
                title: `🔓 AKSES PESANAN ANDA · ${ord.invoice}`,
                body: creds,
                buttons: [
                    btnUrl('🚀 Buka Halaman Login', ord.provision.panelUrl || ord.provision.loginUrl || config.store.url),
                    btnCopy('📋 Salin Data Akun', creds),
                ],
            });
            return sendButtons(sock, msg.chat, {
                title: '✅ Data Terkirim ke Pembeli',
                body: `Kredensial pesanan *${ord.invoice}* sudah dikirimkan langsung ke +${phone62}.`,
                buttons: [btnReply('⬅️ Detail Order', `zx:order:detail:${ord.nexId}`), btnReply('🏠 Menu Owner', 'zx:owner:home')],
                quoted: msg.raw,
            });
        }

        if (btn === 'zx:cust:askinv') {
            return sendButtons(sock, msg.chat, {
                title: '📦 LACAK PESANAN / BUKA AKSES',
                body: 'Kirim atau tempel *Nomor Invoice* (contoh: `INV-...`) atau *teks bukti transaksi* dari toko langsung di chat ini, nanti bot langsung mengecek statusnya.',
                buttons: [btnUrl('🛒 Cek Riwayat di Web', config.store.url), btnReply('🏠 Menu Toko', 'zx:cust:home')],
                quoted: msg.raw,
            });
        }
        if (area === 'cust' && act === 'sync') {
            return handleInvoiceLookupForUser(sock, msg, arg);
        }
        if (btn === 'zx:cust:pingowner') {
            for (const ownerJid of config.whatsapp.ownerJids) {
                await sendButtons(sock, ownerJid, {
                    title: '💬 PELANGGAN BUTUH BANTUAN',
                    body: `Nomor +${msg.senderDigits} menekan tombol *Panggil Owner* dari bot WhatsApp.`,
                    buttons: [btnUrl('💬 Chat Pembeli', `https://wa.me/${msg.senderDigits}`), btnReply('🏠 Menu Owner', 'zx:owner:home')],
                }).catch(() => {});
            }
            return sendButtons(sock, msg.chat, {
                title: '✅ Notifikasi Terkirim ke Owner',
                body: 'Owner sudah menerima notifikasi dan akan segera membalas chat kamu.',
                buttons: [btnReply('🏠 Menu Toko', 'zx:cust:home')],
                quoted: msg.raw,
            });
        }
        return;
    }

    // ---------- HANDLE INVOICE / BUKTI STRUK OTOMATIS ----------
    const extractedId = extractOrderIdFromText(text);
    if (extractedId && !msg.isGroup) {
        return handleInvoiceLookupForUser(sock, msg, extractedId);
    }

    // ---------- HANDLE COMMAND & SAPAAN SEDERHANA ----------
    const cleanCmd = low.replace(/^[./!#]+/, '').trim();
    const isMenuCmd = ['menu', 'start', 'help', 'admin', 'owner', 'panel', 'toko'].includes(cleanCmd);
    if (msg.isGroup && !isMenuCmd && !extractedId) return;

    if (msg.raw?.key) {
        sock.sendMessage(msg.chat, { react: { text: '✅', key: msg.raw.key } }).catch(() => {});
    }

    if (msg.isOwner && (isMenuCmd || !msg.isGroup)) {
        if (cleanCmd === 'node' || cleanCmd === 'status') return sendNodeStatusCard(sock, msg.chat, true, msg.raw);
        if (cleanCmd === 'order' || cleanCmd === 'orders') return sendOrdersListCard(sock, msg.chat, msg.raw);
        return sendOwnerHome(sock, msg.chat, msg.raw);
    }

    if (extractedId) {
        return handleInvoiceLookupForUser(sock, msg, extractedId);
    }
    if (!msg.isGroup || isMenuCmd) {
        return sendCustomerHome(sock, msg.chat, msg.raw);
    }
}

module.exports = {
    formatCredentialsText,
    dispatchMessage,
    sendOwnerHome,
    sendCustomerHome,
};
