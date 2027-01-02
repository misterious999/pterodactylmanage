// zeroix-gatekeeper - Proxy aman ke Pterodactyl Application API
// API key disimpan di Cloudflare: Settings -> Variables and Secrets (PUB_API)
// + endpoint /pay/* untuk pembayaran QRIS toko via JagoBayar API (secret JAGOBAYAR_LIVE_KEY / JAGOBAYAR_SANDBOX_KEY)

// Website yang boleh memakai Worker ini
const ALLOWED_ORIGINS = [
    'https://zeroixdarkmarket.web.id',
    'https://pterodactylmanage.vercel.app',
];

// Hanya Panel Public yang aktif
const PANELS = {
    public:    { host: 'assistantzeroix.bypstar7.online', key: 'PUB_API' },
};

// Role mana yang boleh memakai proxy panel.
// Role yang tidak terdaftar di sini otomatis ditolak.
const PANEL_ACCESS = {
    pemilik:            ['public'],
    reseller_public:    ['public'],
    partner_public:     ['public'],
    demo:               ['public'], // sesi demo: boleh lihat saja (dijaga di coreGateway)
};

const ALLOWED_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];

function corsHeaders(origin) {
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': ALLOWED_METHODS.join(', ') + ', OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Panel-Mode, Authorization',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin',
    };
}

const SEC_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
};

function reply(body, status, headers) {
    return new Response(typeof body === 'string' ? JSON.stringify({ error: body }) : body, {
        status,
        headers: { 'Content-Type': 'application/json', ...SEC_HEADERS, ...headers },
    });
}

// ==========================================
// AUTH & DATABASE BRIDGE (v7.2) — semua akses database dari browser melewati sini
//
//   Secret yang wajib diisi di Cloudflare (Settings -> Variables and Secrets):
//     FIREBASE_SECRET = Database Secret dari Firebase (menembus rules yang dikunci total)
//     AUTH_SECRET     = rahasia tanda tangan token sesi (fallback: FIREBASE_SECRET)
//
//   Endpoint baru:
//     POST /auth/login             {username, password}          -> {token, user}
//     GET  /auth/verify            Authorization: Bearer token   -> data user terkini
//     POST /auth/logout            Authorization: Bearer token
//     POST /auth/change-password   {next} (opsional {current})
//     GET|PUT|PATCH|POST|DELETE /db/<node>/<uid>/...   (butuh token, kecuali node toko)
// ==========================================

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
// Batas Cloudflare Workers: deriveBits PBKDF2 maks. 100.000 iterasi (di Node tak dibatasi,
// karena itu tes lokal tidak menangkap ini). Verifikasi hash lama tetap mengikuti
// iterasi yang tertulis di string hash-nya.
const PBKDF2_ITERATIONS = 100000;
const PUBLIC_READ_NODES = new Set(['store_products', 'store_settings', 'store_stats', 'suggestion_box']);
const MANAGER_CREATE_ROLES = new Set(['pemilik', 'partner_public']);
const SELF_ROW_FIELDS = new Set(['isOnline', 'lastLoginAt', 'lastActive', 'updatedAt', 'usernameLower', 'profilePic', 'telegramId', 'telegramUsername', 'telegramLinkedAt']);
const PROTECTED_USER_FIELDS = new Set(['warningCount', 'totalWarnings', 'penaltyCount', 'lastWarningAt', 'lastWarningReason']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PTERO_BOOKKEEPING_NODES = new Set(['ptero_users_expired', 'ptero_servers_expired', 'ptero_sweeper_state']);
const FIREBASE_URL = 'https://cobaaja-ac5d0-default-rtdb.firebaseio.com';

// Harus sama dengan GlobalConfig.getGraceDays() di config.js (3 hari)
const GRACE_DAYS = 3;
const GRACE_MS = GRACE_DAYS * 24 * 60 * 60 * 1000;
const WARN_MS = GRACE_MS;

// ---------- PENJAGA NILAI expiredAt ----------
const MIN_TS = Date.UTC(2020, 0, 1);
const MAX_TS = Date.UTC(2100, 0, 1);
const saneTs = (v) => {
    const n = Number(v);
    return (Number.isFinite(n) && n >= MIN_TS && n <= MAX_TS) ? n : 0;
};

const txtEnc = new TextEncoder();

function toHex(buf) {
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
    return new Uint8Array(String(hex).match(/../g).map((h) => parseInt(h, 16)));
}

function b64url(bytes) {
    let s = '';
    bytes.forEach((b) => { s += String.fromCharCode(b); });
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
    const s = str.replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(s + '='.repeat((4 - s.length % 4) % 4)), (c) => c.charCodeAt(0));
}

async function authKey(env) {
    const secret = env.AUTH_SECRET || env.FIREBASE_SECRET || getPayKey(env) || '';
    if (!secret) throw new Error('AUTH_SECRET belum diisi di Cloudflare Worker');
    return crypto.subtle.importKey('raw', txtEnc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function hmacHex(env, msg) {
    const key = await authKey(env);
    return toHex(await crypto.subtle.sign('HMAC', key, txtEnc.encode(msg)));
}

async function signSession(env, sess) {
    sess.i = Date.now(); // issued-at: dipakai untuk pencabutan sesi saat password berubah
    sess.e = sess.i + SESSION_TTL_MS;
    const payload = b64url(txtEnc.encode(JSON.stringify(sess)));
    return `v1.${payload}.${await hmacHex(env, payload)}`;
}

async function pendingAesKey(env, usage) {
    const secret = env.AUTH_SECRET || env.FIREBASE_SECRET || getPayKey(env) || '';
    if (!secret) throw new Error('AUTH_SECRET belum diisi di Cloudflare Worker');
    const digest = await crypto.subtle.digest('SHA-256', txtEnc.encode('pending:' + secret));
    return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [usage]);
}

async function encryptPendingInput(env, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await pendingAesKey(env, 'encrypt');
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, txtEnc.encode(JSON.stringify(data)));
    return `${b64url(iv)}.${b64url(new Uint8Array(cipher))}`;
}

async function decryptPendingInput(env, token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const [ivPart, dataPart] = token.split('.');
    try {
        const key = await pendingAesKey(env, 'decrypt');
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(ivPart) }, key, fromB64url(dataPart));
        return JSON.parse(new TextDecoder().decode(plain));
    } catch { return null; }
}

async function verifySession(env, request) {
    const m = (request.headers.get('Authorization') || '').match(/^Bearer v1\.([A-Za-z0-9_-]+)\.([0-9a-f]{64})$/);
    if (!m) return null;
    if (!constantTimeEqualHex(await hmacHex(env, m[1]), m[2])) return null;
    try {
        const sess = JSON.parse(new TextDecoder().decode(fromB64url(m[1])));
        return (sess && sess.e > Date.now() && sess.uid && sess.r) ? sess : null;
    } catch { return null; }
}

// ---------- Password (PBKDF2-SHA256, format: pbkdf2$iter$salt$hash) ----------

async function deriveHash(plain, saltBytes, iters) {
    const base = await crypto.subtle.importKey('raw', txtEnc.encode(plain), 'PBKDF2', false, ['deriveBits']);
    return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: iters }, base, 256));
}

async function hashPassword(plain) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${await deriveHash(plain, salt, PBKDF2_ITERATIONS)}`;
}

async function verifyStored(stored, plain) {
    stored = String(stored || '');
    if (stored.startsWith('pbkdf2$')) {
        const [, iters, salt, hash] = stored.split('$');
        if (!iters || !salt || !hash) return false;
        try { return (await deriveHash(plain, hexToBytes(salt), parseInt(iters, 10))) === hash; } catch { return false; }
    }
    // Password lama (plaintext) — dicocokkan langsung, lalu di-upgrade ke format hash
    return stored === plain;
}

// ---------- Akses database lewat secret (bypass rules) ----------

async function dbCall(env, rel, method, body, query) {
    const parts = [];
    if (env.FIREBASE_SECRET) parts.push(`auth=${encodeURIComponent(env.FIREBASE_SECRET)}`);
    if (query) parts.push(query);
    const res = await fetch(`${FIREBASE_URL}/${rel}.json${parts.length ? '?' + parts.join('&') : ''}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Firebase ${method} ${rel}: ${res.status}`);
    return res.json();
}

function logActivity(env, sess, action) {
    return dbCall(env, 'activity_logs', 'POST', {
        uid: sess.uid, username: sess.u, role: sess.r, action, timestamp: Date.now(),
    }).catch(() => {});
}

// ---------- Rate limit login (per-Cloudflare-isolate, upaya terbaik) ----------

const loginFails = new Map();

function tooManyFails(ip) {
    const now = Date.now();
    const list = (loginFails.get(ip) || []).filter((t) => now - t < 600000);
    loginFails.set(ip, list);
    return list.length >= 10;
}
const noteFail = (ip) => loginFails.set(ip, [...(loginFails.get(ip) || []).filter((t) => Date.now() - t < 600000), Date.now()]);
const clearFails = (ip) => loginFails.delete(ip);

const rateBuckets = new Map();

function checkRateLimit(bucket, ip, maxHits = 20, windowMs = 600000) {
    const now = Date.now();
    const key = `${bucket}:${ip || 'anon'}`;
    const list = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= maxHits) {
        rateBuckets.set(key, list);
        return false;
    }
    list.push(now);
    rateBuckets.set(key, list);
    if (rateBuckets.size > 500) {
        for (const [k, arr] of rateBuckets.entries()) {
            if (!arr.length || now - arr[arr.length - 1] >= windowMs) rateBuckets.delete(k);
        }
    }
    return true;
}

// ---------- Utilisasi data ----------

function validRel(rel) {
    rel = String(rel || '');
    if (rel.length === 0 || rel.length > 512) return false;
    return rel.split('/').every((s) => /^[^.$#\[\]/"\s\x00]+$/.test(s) && s !== '.' && s !== '..' && !DANGEROUS_KEYS.has(s));
}

function deepCollectKeys(obj, out = new Set()) {
    if (!obj || typeof obj !== 'object') return out;
    for (const [k, v] of Object.entries(obj)) { out.add(k); deepCollectKeys(v, out); }
    return out;
}

function deepGetKey(obj, key) {
    if (!obj || typeof obj !== 'object') return undefined;
    for (const [k, v] of Object.entries(obj)) {
        if (k === key) return v;
        const found = deepGetKey(v, key);
        if (found !== undefined) return found;
    }
    return undefined;
}

async function deepHashPasswords(obj, sess, stampPasswordChange) {
    if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) obj[i] = await deepHashPasswords(obj[i], sess, stampPasswordChange);
        return obj;
    }
    if (obj && typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
            if (k === 'password' && typeof v === 'string' && !v.startsWith('pbkdf2$') && sess) {
                // Penulis sudah lolos otorisasi; password plaintext yang lolos
                // pasti milik akun baru yang sedang dibuat — langsung di-hash.
                obj[k] = await hashPassword(v);
                if (stampPasswordChange) obj.passwordChangedAt = Date.now();
            } else {
                obj[k] = await deepHashPasswords(v, sess, stampPasswordChange);
            }
        }
    }
    return obj;
}

const jsonHttp = (data, status, cors) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...SEC_HEADERS, ...cors } });

// ==========================================
// /auth/*
// ==========================================

async function getSessionUser(env, sess) {
    const row = await dbCall(env, `users/${sess.uid}`, 'GET') || null;
    if (!row || !row.username || String(row.role || '').toLowerCase() !== sess.r) return null;
    // Auto-logout sesi: password pernah diganti SETELAH token ini terbit → sesi batal
    const changedAt = Number(row.passwordChangedAt || 0);
    if (changedAt && Number(sess.i || 0) < changedAt) return null;
    return row;
}

async function handleAuth(pathname, request, env, cors) {
    if (!env.FIREBASE_SECRET) return reply('FIREBASE_SECRET belum diisi di Cloudflare Worker', 503, cors);

    // ---------- LOGIN ----------
    if (pathname === '/auth/login') {
        if (request.method !== 'POST') return reply('Method not allowed', 405, cors);
        let input;
        try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
        const username = String(input.username || '').trim();
        const password = String(input.password || '');
        if (!username || !password) return reply('Username dan password wajib diisi.', 400, cors);

        const ip = request.headers.get('CF-Connecting-IP') || 'anon';
        if (tooManyFails(ip)) return reply('Terlalu sering gagal. Coba lagi dalam 10 menit.', 429, cors);
        if (!/^[A-Za-z0-9_.@-]{1,64}$/.test(username)) { noteFail(ip); return reply('Kredensial yang dimasukkan tidak valid.', 401, cors); }

        let users;
        try { users = await dbCall(env, 'users', 'GET') || {}; } catch { return reply('Database tidak tersedia., coba beberapa saat lagi.', 502, cors); }

        const needle = username.toLowerCase();
        // Cocokkan password ke SEMUA baris dengan username sama (data lama bisa
        // duplikat/junk). Baris pertama yang passwordnya benar-lah yang dipakai —
        // dan diurutkan dari baris TERTUA dulu, supaya kloningan buatan hacker
        // (yang baru dibuat) tidak bisa merebut sesi baris aslinya.
        const usia = (u) => Number((u.createdAt || u.timestamp) || 0) || Infinity;
        const kandidat = Object.entries(users)
            .filter(([, u]) => u && String(u.username || '').trim().toLowerCase() === needle)
            .sort((a, b) => usia(a[1]) - usia(b[1]));
        let foundUid = null, found = null;
        for (const [uid, u] of kandidat) {
            if (await verifyStored(u.password, password)) { foundUid = uid; found = u; break; }
        }
        if (!foundUid) {
            noteFail(ip);
            return reply('Kredensial yang dimasukkan tidak valid.', 401, cors);
        }
        clearFails(ip);

        const role = String(found.role || 'reseller_public').trim().toLowerCase();
        if (role !== 'pemilik') {
            const expiredAt = saneTs(found.expiredAt);
            if (!expiredAt) return reply('Akses ditangguhkan. Akun belum mendapat otorisasi lisensi dari Administrator.', 403, cors);
            if (expiredAt <= Date.now()) {
                const deleteAt = expiredAt + GRACE_MS;
                const sisaMs = deleteAt - Date.now();
                if (sisaMs > 0) {
                    const d = Math.floor(sisaMs / 86400000);
                    const h = Math.floor((sisaMs % 86400000) / 3600000);
                    const m = Math.floor((sisaMs % 3600000) / 60000);
                    const s = Math.floor((sisaMs % 60000) / 1000);
                    const sisaStr = `${d} Hari ${h} Jam ${m} Menit ${s} Detik`;
                    return reply(`Masa aktif akun Anda telah habis!\n\n⏳ Timer Penghapusan Akun: Sisa ${sisaStr}.\n\nSistem memberikan tenggang waktu 3 hari sebelum penghapusan permanen. Jika tidak diperpanjang sebelum timer 3 hari habis, sistem akan langsung menghapus seluruh server dan user Pterodactyl yang pernah dibuat beserta akun website ini secara permanen.\n\nSegera hubungi Administrator untuk memperpanjang lisensi Anda!`, 403, cors);
                } else {
                    return reply('Masa aktif lisensi dan batas timer 3 hari telah berakhir. Akun website beserta seluruh server dan user Pterodactyl terkait telah dijadwalkan untuk dimusnahkan secara permanen.', 403, cors);
                }
            }
        }

        const now = Date.now();
        const patch = { isOnline: true, lastActive: now, lastLoginAt: now, usernameLower: needle };
        if (!String(found.password || '').startsWith('pbkdf2$')) patch.password = await hashPassword(password); // upgrade plaintext -> hash
        await dbCall(env, `users/${foundUid}`, 'PATCH', patch).catch(() => {});

        const sess = { uid: foundUid, u: String(found.username), r: role };
        const token = await signSession(env, sess);
        await logActivity(env, sess, 'Otorisasi berhasil. Masuk ke dalam Control Center.');
        return jsonHttp({ token, user: { uid: foundUid, username: found.username, role, ptero_id: found.ptero_id || null } }, 200, cors);
    }

    const sess = await verifySession(env, request);

    // ---------- VERIFY ----------
    if (pathname === '/auth/verify') {
        if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
        try {
            const row = await getSessionUser(env, sess);
            if (!row) return reply('Sesi tidak valid lagi.', 401, cors);
            if (row.role !== 'pemilik') {
                const expiredAt = saneTs(row.expiredAt);
                if (!expiredAt) return reply('Sesi tidak valid lagi.', 401, cors);
                if (expiredAt <= Date.now()) {
                    const deleteAt = expiredAt + GRACE_MS;
                    if (Date.now() >= deleteAt) return reply('Masa tenggang 3 hari telah berakhir. Akun dihapus permanen.', 401, cors);
                    const { password, ...rest } = row;
                    return jsonHttp({ session: sess, user: { ...rest, isGracePeriod: true, deleteAt } }, 200, cors);
                }
            }
            const { password, ...rest } = row;
            return jsonHttp({ session: sess, user: rest }, 200, cors);
        } catch { return reply('Database tidak tersedia.', 502, cors); }
    }

    // ---------- LOGOUT ----------
    if (pathname === '/auth/logout') {
        if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
        const live = await getSessionUser(env, sess).catch(() => null);
        if (live) {
            await dbCall(env, `users/${sess.uid}`, 'PATCH', { isOnline: false }).catch(() => {});
        }
        await logActivity(env, sess, 'Keluar dari Control Center.');
        return jsonHttp({ ok: true }, 200, cors);
    }

    // ---------- GANTI PASSWORD ----------
    if (pathname === '/auth/change-password') {
        if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
        if (request.method !== 'POST') return reply('Method not allowed', 405, cors);
        let input;
        try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
        const next = String(input.next || '');
        if (next.length < 8 || next.length > 128) return reply('Password baru minimal 8 karakter (maks. 128).', 400, cors);
        let row;
        try { row = await getSessionUser(env, sess); } catch { return reply('Database tidak tersedia.', 502, cors); }
        if (!row) return reply('Sesi tidak valid lagi.', 401, cors);
        if (input.current && !(await verifyStored(row.password, String(input.current)))) {
            return reply('Password lama tidak cocok.', 403, cors);
        }
        const now = Date.now();
        await dbCall(env, `users/${sess.uid}`, 'PATCH', { password: await hashPassword(next), passwordChangedAt: now, updatedAt: now });
        await logActivity(env, sess, 'Memperbarui kata sandi akun. Semua sesi dicabut otomatis.');
        return jsonHttp({ ok: true, logoutAll: true }, 200, cors);
    }

    // ---------- GENERATE KODE HUBUNGKAN TELEGRAM ----------
    if (pathname === '/auth/telegram-link-code') {
        if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
        if (request.method !== 'POST') return reply('Method not allowed', 405, cors);
        if (sess.r === 'demo') return reply('Sesi Demo tidak dapat menghubungkan Telegram.', 403, cors);
        const rawBytes = crypto.getRandomValues(new Uint8Array(3));
        const code = 'ZX-' + toHex(rawBytes).toUpperCase();
        const now = Date.now();
        await dbCall(env, `telegram_link_codes/${code}`, 'PUT', {
            uid: sess.uid,
            username: sess.u,
            role: sess.r,
            createdAt: now,
            expiresAt: now + 15 * 60 * 1000,
        });
        return jsonHttp({ ok: true, code, expiresAt: now + 15 * 60 * 1000 }, 200, cors);
    }

    if (pathname === '/auth/telegram-unlink') {
        if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
        if (request.method !== 'POST') return reply('Method not allowed', 405, cors);
        if (sess.r === 'demo') return reply('Sesi Demo tidak memiliki otorisasi modifikasi.', 403, cors);
        const row = await getSessionUser(env, sess).catch(() => null);
        const tgId = row?.telegramId ? String(row.telegramId) : '';
        await dbCall(env, `users/${sess.uid}`, 'PATCH', {
            telegramId: null,
            telegramUsername: null,
            telegramLinkedAt: null,
        });
        if (tgId) {
            await dbCall(env, `telegram_links/${tgId}`, 'DELETE').catch(() => {});
        }
        return jsonHttp({ ok: true }, 200, cors);
    }

    return reply('Endpoint auth tidak ditemukan', 404, cors);
}

// ==========================================
// /db/*  — jembatan data (token per role)
// ==========================================

async function authorizeDbWrite(rel, method, body, sess, env) {
    const seg = rel.split('/');
    const top = seg[0];
    const isPemilik = sess && sess.r === 'pemilik';
    const keys = deepCollectKeys(body);
    for (const dk of DANGEROUS_KEYS) {
        if (keys.has(dk)) return { error: 'Payload mengandung kunci tidak aman.', status: 400 };
    }
    const passwordVal = deepGetKey(body, 'password');

    // ---------- Anonim: hanya statistik toko, maksimal ±1 per langkah ----------
    if (!sess) {
        if (top === 'store_stats' && ['PUT', 'PATCH'].includes(method)) {
            const leaf = seg[1] || '';
            if ((leaf === 'views' || leaf === 'likes') && typeof body === 'number') {
                const cur = await dbCall(env, rel, 'GET');
                if (Math.abs(body - Number(cur || 0)) <= 1) return { ok: true, body };
                return { error: 'Nilai statistik tidak wajar.', status: 403 };
            }
            return { error: 'Statistik dikunci.', status: 403 };
        }
        return { error: 'Sesi berakhir, silakan login.', status: 401 };
    }

    const targetUid = seg[1] || null;

    // ---------- USERS ----------
    if (top === 'users') {
        if (sess.r === 'demo') {
            const want = ['isOnline', 'lastLoginAt', 'lastActive'];
            const allowed = [...keys].every((k) => want.includes(k));
            let depthOk = true;
            if (seg.length >= 3) { const leaf = seg[2]; depthOk = want.includes(leaf); }
            if (targetUid === sess.uid && allowed && depthOk) return { ok: true, body };
            return { error: 'Sesi Demo tidak memiliki otorisasi modifikasi.', status: 403 };
        }
        if (method === 'POST' && !targetUid) { // buat akun baru
            if (!MANAGER_CREATE_ROLES.has(sess.r)) return { error: 'Kamu tidak berhak membuat akun web.', status: 403 };
            if (String(deepGetKey(body, 'role') || '').toLowerCase() === 'pemilik' && !isPemilik) {
                return { error: 'Tidak berhak membuat akun pemilik.', status: 403 };
            }
            return { ok: true, body };
        }
        if (!targetUid) return isPemilik ? { ok: true, body } : { error: 'Hanya pemilik yang boleh mengatur akun.', status: 403 };
        if (passwordVal !== undefined && typeof passwordVal === 'string' && !passwordVal.startsWith('pbkdf2$')) {
            if (passwordVal.length < 8 || passwordVal.length > 128) {
                return { error: 'Password baru minimal 8 karakter (maks. 128).', status: 400 };
            }
        }
        if (targetUid === sess.uid) {
            const allowed = [...keys].every((k) => SELF_ROW_FIELDS.has(k) || k === 'password' || k === 'passwordChangedAt');
            if (allowed) return { ok: true, body };
            return { error: 'Ada data yang tidak boleh diubah lewat sini.', status: 403 };
        }
        if (isPemilik) return { ok: true, body };
        if (MANAGER_CREATE_ROLES.has(sess.r) && targetUid) {
            for (const pf of PROTECTED_USER_FIELDS) {
                if (keys.has(pf)) return { error: 'Tidak berhak mengubah catatan peringatan akun.', status: 403 };
            }
            const targetUser = await dbCall(env, `users/${targetUid}`, 'GET').catch(() => null);
            if (targetUser && targetUser.maker === sess.u) {
                if (String(targetUser.role || '').toLowerCase() === 'pemilik' ||
                    String(deepGetKey(body, 'role') || '').toLowerCase() === 'pemilik') {
                    return { error: 'Tidak berhak mengatur akun pemilik.', status: 403 };
                }
                return { ok: true, body };
            }
        }
        return { error: 'Hanya pemilik yang boleh mengubah akun orang lain.', status: 403 };
    }

    // ---------- NODE LAIN ----------
    if (top === 'pengumuman_global') return isPemilik ? { ok: true, body } : { error: 'Hanya pemilik yang boleh mengatur broadcast.', status: 403 };
    if (top === 'activity_logs') {
        if (method === 'POST') return sess.r === 'demo' ? { error: 'Sesi Demo tidak memiliki otorisasi modifikasi.', status: 403 } : { ok: true, body };
        return isPemilik ? { ok: true, body } : { error: 'Hanya pemilik yang boleh mengatur log.', status: 403 };
    }
    if (top === 'notifikasi') {
        if (method === 'DELETE') return seg.length === 1 ? (isPemilik ? { ok: true, body: undefined } : { error: 'Mengosongkan semua notifikasi hanya oleh pemilik.', status: 403 }) : { ok: true, body: undefined };
        return isPemilik ? { ok: true, body } : { error: 'Hanya pemilik yang boleh mengatur notifikasi.', status: 403 };
    }
    if (top === 'store_products' || top === 'store_settings' || top === 'store_vouchers') return isPemilik ? { ok: true, body } : { error: 'Hanya pemilik yang boleh mengatur toko & voucher.', status: 403 };
    if (top === 'suggestion_box') {
        if (method === 'DELETE') {
            return isPemilik
                ? { ok: true, body: undefined }
                : { error: 'Hanya role Pemilik yang boleh menghapus isi Kotak Masukan.', status: 403 };
        }
        if (method === 'POST' && !targetUid) {
            return sess.r === 'demo'
                ? { error: 'Sesi Demo tidak memiliki otorisasi modifikasi.', status: 403 }
                : { ok: true, body };
        }
        return isPemilik
            ? { ok: true, body }
            : { error: 'Hanya role Pemilik yang boleh mengubah status Kotak Masukan.', status: 403 };
    }
    if (top === 'support_tickets') return isPemilik ? { ok: true, body } : { error: 'Hanya pemilik yang boleh mengelola tiket bantuan.', status: 403 };
    if (top === 'store_stats') return isPemilik ? { ok: true, body } : { error: 'Statistik dikunci.', status: 403 };
    if (PTERO_BOOKKEEPING_NODES.has(top)) {
        if (sess.r === 'demo') return { error: 'Sesi Demo tidak memiliki otorisasi modifikasi.', status: 403 };
        if (!isPemilik && top === 'ptero_users_expired' && seg.length >= 3 && String(seg[2]) === '1') {
            return { error: 'Akses ditolak: User #1 hanya dapat dikelola oleh role pemilik.', status: 403 };
        }
        if (!isPemilik && top === 'ptero_servers_expired' && seg.length >= 3) {
            const domainKey = String(seg[1] || '');
            const srvId = String(seg[2] || '');
            const matchedPanel = Object.values(PANELS).find((p) => p.host.replace(/\./g, '_') === domainKey);
            const panelKey = matchedPanel && env[matchedPanel.key];
            if (matchedPanel && panelKey && /^\d+$/.test(srvId)) {
                const isU1 = await isUserOneOwnedServer(matchedPanel.host, panelKey, srvId);
                if (isU1) {
                    return { error: 'Akses ditolak: Server milik User #1 hanya dapat dikelola oleh role pemilik.', status: 403 };
                }
            }
        }
        return { ok: true, body };
    }
    return { error: `Menulis node "${top}" tanpa otorisasi tidak diizinkan.`, status: 403 };
}

async function handleDb(pathname, request, env, cors) {
    if (!env.FIREBASE_SECRET) return reply('FIREBASE_SECRET belum diisi di Cloudflare Worker', 503, cors);
    let rel;
    try { rel = decodeURIComponent(pathname.slice(4)); } catch { return reply('Path tidak valid', 400, cors); }
    if (rel.endsWith('/')) rel = rel.slice(0, -1);
    if (!validRel(rel)) return reply('Path database tidak valid', 400, cors);
    const node = rel.split('/')[0];
    const method = request.method;
    let effMethod = method;

    // ---------- READ ----------
    if (method === 'GET') {
        if (!PUBLIC_READ_NODES.has(node)) {
            const sess = await verifySession(env, request);
            if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
            const sessRole = String(sess.r || '').toLowerCase();
            if ((node === 'store_orders' || node === 'store_vouchers' || node === 'support_tickets') && sessRole !== 'pemilik') {
                return reply('Akses data ini hanya untuk pemilik.', 403, cors);
            }
            if (node === 'users') {
                // Pencedet auto-logout: baris user diperiksa live (password hari ini vs iat token)
                const live = await getSessionUser(env, sess).catch(() => null);
                if (!live) return reply('Sesi tidak valid lagi (password/role berubah). Silakan login kembali.', 401, cors);
            }
        }
        const q = new URL(request.url).searchParams;
        const parts = [];
        if (q.get('orderBy')) parts.push(`orderBy="${q.get('orderBy')}"`);
        if (q.get('limitToLast')) {
            if (!q.get('orderBy')) parts.push('orderBy="$key"');
            parts.push(`limitToLast=${parseInt(q.get('limitToLast'), 10) || 0}`);
        }
        let val;
        try { val = await dbCall(env, rel, 'GET', undefined, parts.join('&')); }
        catch { return reply('Database gagal diakses.', 502, cors); }
        return jsonHttp(val ?? null, 200, cors);
    }

    // ---------- WRITE ----------
    if (!['PUT', 'PATCH', 'POST', 'DELETE'].includes(method)) return reply('Method not allowed', 405, cors);
    let body;
    if (method !== 'DELETE') {
        try { body = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    }

    const sess = await verifySession(env, request);
    const verdict = await authorizeDbWrite(rel, method, body, sess, env).catch((e) => ({ error: e.message, status: 502 }));
    if (verdict.error) return reply(verdict.error, verdict.status || 403, cors);
    body = verdict.body;

    const sessLive = sess ? await getSessionUser(env, sess).catch(() => null) : null;
    if (sess && !sessLive) return reply('Sesi tidak valid lagi.', 401, cors);

    body = await deepHashPasswords(body, sess, node === 'users');

    // Reset password lewat /db (mis. oleh admin) juga mencabut semua sesi user tsb.
    // Path daun `users/<uid>/password` ditulis ulang menjadi PATCH barunya.
    if (sess && node === 'users') {
        const parts = rel.split('/');
        if (parts.length >= 3 && parts[parts.length - 1] === 'password') {
            rel = parts.slice(0, -1).join('/');
            const hashed = (typeof body === 'string' && !body.startsWith('pbkdf2$')) ? await hashPassword(body) : body;
            body = { password: hashed, passwordChangedAt: Date.now() };
            effMethod = 'PATCH'; // gabung, jangan menindih seluruh baris user
        } else if (body && typeof body === 'object' && !Array.isArray(body) &&
                   body.password && String(body.password).startsWith('pbkdf2$') && !body.passwordChangedAt) {
            body.passwordChangedAt = Date.now();
        }
    }

    if (sess && sess.r !== 'demo' && node === 'users' && body && typeof body === 'object' && !Array.isArray(body) && !body.updatedAt) body.updatedAt = Date.now();

    let result;
    try { result = await dbCall(env, rel, effMethod, body); }
    catch { return reply('Database gagal diakses.', 502, cors); }
    if (effMethod === 'POST') return jsonHttp({ key: result?.name || null }, 200, cors);
    return jsonHttp(result ?? null, 200, cors);
}

export default {
    // Pembungkus: error tak-terduga dijawab sebagai JSON + CORS (bukan halaman
    // Error 1101 Cloudflare tanpa CORS yang di browser tampil "Failed to fetch").
    async fetch(request, env) {
        const pathname = new URL(request.url).pathname;
        // Webhook & VPS Agent server-to-server tidak membawa header Origin browser; verifikasi dilakukan via signature / Bearer secret.
        if (pathname === '/pay/webhook' || pathname === '/vps/report') {
            return coreGateway(request, env, '', {}).catch((z) =>
                reply('Kesalahan internal server. Coba beberapa saat lagi. (' + String(z && z.message || z).slice(0, 100) + ')', 500, {}));
        }
        const origin = request.headers.get('Origin') || '';
        if (!ALLOWED_ORIGINS.includes(origin)) {
            return reply('Forbidden origin', 403, {});
        }
        const cors = corsHeaders(origin);
        return coreGateway(request, env, origin, cors).catch((z) =>
            reply('Kesalahan internal server. Coba beberapa saat lagi. (' + String(z && z.message || z).slice(0, 100) + ')', 500, cors));
    },

    scheduled: (event, env, ctx) => scheduledHandler(event, env, ctx),
};

// Aliur inti: dipisahkan dari export default supaya bisa dibungkus
// try/catch oleh fetch() di atas (error tak-terduga dijawab sebagai JSON + CORS).
async function coreGateway(request, env, origin, cors) {
        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: cors });
        }
        if (!ALLOWED_METHODS.includes(request.method)) {
            return reply('Method not allowed', 405, cors);
        }

        // Pembayaran QRIS toko (store.html) -> JagoBayar API
        const pathname = new URL(request.url).pathname;
        if (pathname === '/status/nodes' && request.method === 'GET') {
            return handleNodeStatus(env, cors);
        }
        if (pathname === '/vps/report' && request.method === 'POST') {
            return handleVpsReport(request, env, cors);
        }
        if (pathname === '/admin/upload-image' && request.method === 'POST') {
            return handleAdminImageUpload(request, env, cors);
        }
        if (pathname === '/admin/order-action' && request.method === 'POST') {
            return handleAdminOrderAction(request, env, cors);
        }
        if (pathname === '/admin/ticket-reply' && request.method === 'POST') {
            return handleAdminTicketReply(request, env, cors);
        }
        if (pathname === '/admin/telegram-broadcast' && request.method === 'POST') {
            return handleAdminTelegramBroadcast(request, env, cors);
        }
        if (pathname === '/api/suggestions' && request.method === 'POST') {
            return handleSuggestionCreate(request, env, cors);
        }
        if (pathname === '/api/suggestions/warn' && request.method === 'POST') {
            return handleSuggestionWarn(request, env, cors);
        }
        if (pathname === '/api/suggestions/reply' && request.method === 'POST') {
            return handleSuggestionReply(request, env, cors);
        }
        if (pathname.startsWith('/pay/')) {
            return handlePayment(pathname, request, env, cors);
        }

        // 1b. Login, sesi, dan jembatan database (browser <-> RTDB lewat Worker)
        if (pathname.startsWith('/auth/')) {
            return handleAuth(pathname, request, env, cors);
        }
        if (pathname.startsWith('/db/')) {
            return handleDb(pathname, request, env, cors);
        }

        // 1b-2. Endpoint Sweeper (Auto/Manual Trigger untuk pembersihan expired & timer 3 hari)
        if (pathname === '/api/sweep' || pathname === '/system/sweep') {
            const sess = await verifySession(env, request);
            if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
            const role = String(sess.r || '').toLowerCase();
            if (role !== 'pemilik' && role !== 'partner_public') {
                return reply('Akses ditolak.', 403, cors);
            }
            const res = await sweepExpired(env, Date.now());
            return jsonHttp({ ok: true, message: 'Sweeper berhasil dijalankan.', result: res }, 200, cors);
        }

        // 1c. Proxy panel Pterodactyl wajib bawa sesi login DAN role yang berhak.
        //     Header Origin bukan penjaga keamanan: lewat curl/Postman/script
        //     header itu bebas ditulis, sedangkan URL Worker, header X-Panel-Mode,
        //     dan Origin semuanya tampil publik di config.js. Tanpa pemeriksaan
        //     ini siapa pun dapat membuat, membaca, dan menghapus user serta
        //     server di ketiga panel hanya dengan dua header tebakan.
        const sess = await verifySession(env, request);
        if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);

        // 1d. Pengguna non-pemilik yang habis masa aktifnya diblokir dari aksi mutasi server/user
        if (String(sess.r || '').toLowerCase() !== 'pemilik' && request.method !== 'GET') {
            try {
                const uRow = await getSessionUser(env, sess);
                if (uRow) {
                    const uExp = saneTs(uRow.expiredAt);
                    if (uExp && uExp <= Date.now()) {
                        return reply('Masa aktif lisensi Anda telah habis. Akun dalam masa tenggang 3 hari sebelum penghapusan. Operasi penambahan/modifikasi server dinonaktifkan.', 403, cors);
                    }
                }
            } catch (e) {}
        }

        // 2. Mode panel harus salah satu yang terdaftar, dan role-nya berhak
        const mode = request.headers.get('X-Panel-Mode') || 'public';
        const role = String(sess.r || '').toLowerCase();
        if (!PANEL_ACCESS[role] || PANEL_ACCESS[role].indexOf(mode) < 0) {
            return reply('Anda tidak punya akses ke panel ini.', 403, cors);
        }
        // Sesi demo hanya boleh membaca — sama dengan kunci "AKSES DITOLAK"
        // di halaman admin yang selama ini hanya berjalan di browser.
        if (role === 'demo' && request.method !== 'GET') {
            return reply('Fungsionalitas dinonaktifkan pada sesi Demo.', 403, cors);
        }
        const panel = PANELS[mode];
        if (!panel) {
            return reply('Invalid panel mode', 400, cors);
        }
        const apiKey = env[panel.key];
        if (!apiKey) {
            return reply('Panel API key not configured in Worker', 500, cors);
        }

        // 3. Target harus domain panel milik mode itu + hanya Application API
        let target;
        try {
            target = new URL(new URL(request.url).searchParams.get('url') || '');
        } catch {
            return reply('Invalid target URL', 400, cors);
        }
        const targetValid =
            target.protocol === 'https:' &&
            target.hostname === panel.host &&
            target.port === '' &&
            target.username === '' &&
            target.password === '' &&
            target.pathname.startsWith('/api/application/');
        if (!targetValid) {
            return reply('Target URL not allowed', 403, cors);
        }

        // 3b. Proteksi User #1 & server milik User #1: hanya role pemilik yang boleh tambah, lihat, ubah, atau hapus
        let preReadBodyText;
        if (role !== 'pemilik') {
            const guard = await enforceUserOneProxyGuard(request, target, apiKey, cors);
            if (guard.blocked) return guard.response;
            preReadBodyText = guard.bodyText;
        }

        // 4. Teruskan ke Pterodactyl dengan API key rahasia
        const hasBody = request.method !== 'GET';
        try {
            const bodyToSend = hasBody
                ? (preReadBodyText !== undefined ? preReadBodyText : await request.text())
                : undefined;
            const upstream = await fetch(target.toString(), {
                method: request.method,
                headers: {
                    'Accept': 'application/json',
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`,
                },
                body: bodyToSend,
                redirect: 'manual', // jangan ikuti redirect, supaya key tidak terbawa ke domain lain
            });
            const upstreamText = await upstream.text();
            const ctype = upstream.headers.get('Content-Type') || 'application/json';
            if (role !== 'pemilik' && upstream.ok && upstreamText && ctype.toLowerCase().includes('json')) {
                const filtered = sanitizeUserOneProxyResponse(target.pathname, upstreamText, cors);
                if (filtered.blocked) return filtered.response;
                if (filtered.text !== undefined) {
                    return new Response(filtered.text, {
                        status: upstream.status,
                        headers: { ...cors, 'Content-Type': ctype },
                    });
                }
            }
            return new Response(upstreamText, {
                status: upstream.status,
                headers: {
                    ...cors,
                    'Content-Type': ctype,
                },
            });
        } catch (error) {
            return reply(error.message, 502, cors);
        }
}

async function isUserOneOwnedServer(panelHost, apiKey, serverIdOrExternal, isExternal = false) {
    const path = isExternal
        ? `/api/application/servers/external/${encodeURIComponent(serverIdOrExternal)}`
        : `/api/application/servers/${encodeURIComponent(serverIdOrExternal)}`;
    try {
        const res = await fetch(`https://${panelHost}${path}`, {
            method: 'GET',
            headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${apiKey}` },
            redirect: 'manual',
        });
        if (!res.ok) return false;
        const json = await res.json().catch(() => null);
        return Number(json?.attributes?.user) === 1;
    } catch {
        return false;
    }
}

async function enforceUserOneProxyGuard(request, target, apiKey, cors) {
    const subPath = target.pathname.replace(/^\/api\/application/, '');

    if (/^\/users\/1(?:\/|$)/.test(subPath)) {
        return { blocked: true, response: reply('Akses ditolak: User #1 hanya dapat diakses oleh role pemilik.', 403, cors) };
    }

    let bodyText;
    if (request.method === 'POST' && /^\/servers\/?$/.test(subPath)) {
        bodyText = await request.text();
        let parsed = null;
        try { parsed = JSON.parse(bodyText); } catch { /* body non-JSON diteruskan apa adanya */ }
        if (parsed && Number(parsed.user) === 1) {
            return { blocked: true, response: reply('Akses ditolak: Hanya role pemilik yang dapat menambah server milik User #1.', 403, cors) };
        }
    }

    const extMatch = subPath.match(/^\/servers\/external\/([^/]+)(?:\/|$)/);
    if (extMatch) {
        if (await isUserOneOwnedServer(target.hostname, apiKey, extMatch[1], true)) {
            return { blocked: true, response: reply('Akses ditolak: Server milik User #1 hanya dapat dilihat atau dikelola oleh role pemilik.', 403, cors) };
        }
    } else {
        const srvMatch = subPath.match(/^\/servers\/(\d+)(?:\/|$)/);
        if (srvMatch && await isUserOneOwnedServer(target.hostname, apiKey, srvMatch[1], false)) {
            return { blocked: true, response: reply('Akses ditolak: Server milik User #1 hanya dapat dilihat atau dikelola oleh role pemilik.', 403, cors) };
        }
    }

    return { blocked: false, bodyText };
}

function stripUserOneFromRelationships(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        node.forEach(stripUserOneFromRelationships);
        return;
    }
    if (Array.isArray(node.data)) {
        node.data.forEach(stripUserOneFromRelationships);
    }
    if (node.attributes && typeof node.attributes === 'object') {
        stripUserOneFromRelationships(node.attributes);
    }
    if (node.relationships && typeof node.relationships === 'object') {
        const rel = node.relationships;
        if (rel.servers && Array.isArray(rel.servers.data)) {
            rel.servers.data = rel.servers.data.filter((s) => Number(s?.attributes?.user) !== 1);
        }
        if (rel.server && rel.server.attributes && Number(rel.server.attributes.user) === 1) {
            rel.server = null;
        }
        Object.values(rel).forEach(stripUserOneFromRelationships);
    }
}

function sanitizeUserOneProxyResponse(pathname, rawText, cors) {
    let payload;
    try { payload = JSON.parse(rawText); } catch { return { blocked: false }; }
    if (!payload || typeof payload !== 'object') return { blocked: false };

    const subPath = pathname.replace(/^\/api\/application/, '');
    if (/^\/users\/external\/[^/]+\/?$/.test(subPath) && Number(payload?.attributes?.id) === 1) {
        return { blocked: true, response: reply('Akses ditolak: User #1 hanya dapat diakses oleh role pemilik.', 403, cors) };
    }

    if (Array.isArray(payload.data)) {
        const origLen = payload.data.length;
        if (/^\/users\/?$/.test(subPath)) {
            payload.data = payload.data.filter((u) => Number(u?.attributes?.id) !== 1);
        } else if (/^\/servers\/?$/.test(subPath)) {
            payload.data = payload.data.filter((s) => Number(s?.attributes?.user) !== 1);
        }
        const removed = origLen - payload.data.length;
        if (removed > 0 && payload.meta && payload.meta.pagination) {
            if (typeof payload.meta.pagination.count === 'number') {
                payload.meta.pagination.count = Math.max(0, payload.meta.pagination.count - removed);
            }
            if (typeof payload.meta.pagination.total === 'number') {
                payload.meta.pagination.total = Math.max(0, payload.meta.pagination.total - removed);
            }
        }
    }

    stripUserOneFromRelationships(payload);
    return { blocked: false, text: JSON.stringify(payload) };
}

// Dijalankan otomatis oleh Cron Trigger (Settings -> Triggers -> Cron, misal: */5 * * * *)
async function scheduledHandler(event, env, ctx) {
    ctx.waitUntil(sweepExpired(env, event.scheduledTime));
}

// ==========================================
// PEMBAYARAN QRIS (JagoBayar Payment API) untuk store.html
//   Dokumentasi: https://jagobayar.id/docs (Base URL: https://jagobayar.id/api/v1)
//   Variables/Secrets opsional di Cloudflare: JAGOBAYAR_MODE ('live'|'sandbox'),
//   JAGOBAYAR_LIVE_KEY, JAGOBAYAR_SANDBOX_KEY, JAGOBAYAR_WEBHOOK_SECRET
//   Harga diambil dari Firebase store_products di sini, bukan dari browser, supaya tidak bisa diubah pembeli.
//   Order dicatat di Firebase store_orders/{order_id}
// ==========================================
const PAY_API = 'https://jagobayar.id/api/v1';
const DEFAULT_JAGOBAYAR_LIVE_KEY = 'byr_live_c535d1ffba5966a114e83c4637eb3fac8bd02203';
const DEFAULT_JAGOBAYAR_SANDBOX_KEY = 'byr_test_6d6071a1204c7713b625891f15ebde231a5d9eed';
const ORDER_ID_RE = /^(?:ord_[A-Za-z0-9_-]{4,80}|NEX-[A-Za-z0-9-]{1,64})$/;
const PAID_STATUSES = ['paid', 'settlement', 'success', 'completed'];

// Status asli JagoBayar: pending, paid, expired, cancelled
const payStatus = (data) => String(data?.status || '').toLowerCase();

function isSandboxMode(env) {
    const m = String(env.JAGOBAYAR_MODE || env.PAY_MODE || 'live').trim().toLowerCase();
    return m === 'sandbox' || m === 'test';
}

function getPayKey(env, forceSandbox = null) {
    const sandbox = forceSandbox !== null ? Boolean(forceSandbox) : isSandboxMode(env);
    if (sandbox) {
        return String(env.JAGOBAYAR_SANDBOX_KEY || env.JAGOBAYAR_TEST_KEY || DEFAULT_JAGOBAYAR_SANDBOX_KEY).trim();
    }
    return String(env.JAGOBAYAR_LIVE_KEY || env.JAGOBAYAR_KEY || env.JAGOBAYAR_API_KEY || DEFAULT_JAGOBAYAR_LIVE_KEY).trim();
}

function generateReferenceId(prefix = 'INV') {
    const ts = Date.now().toString(36).toUpperCase();
    const rnd = toHex(crypto.getRandomValues(new Uint8Array(3))).toUpperCase();
    return `${prefix}-${ts}-${rnd}`.slice(0, 64);
}

async function firebaseRest(env, path, method = 'GET', body) {
    const auth = env.FIREBASE_SECRET ? `?auth=${env.FIREBASE_SECRET}` : '';
    const res = await fetch(`${FIREBASE_URL}/${path}.json${auth}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Firebase ${method} ${path}: ${res.status}`);
    return res.json();
}

function formatJagoBayarError(status, result) {
    const code = String(result?.code || '').trim();
    const rawMsg = String(result?.error || result?.message || '').trim();
    if (code === 'qris_not_set' || code === 'detector_inactive') {
        return new PayError(rawMsg || 'Pembayaran QRIS merchant belum aktif atau sesi detektor kedaluwarsa. Hubungi Admin.', 503);
    }
    if (code === 'subscription_expired' || status === 402) {
        return new PayError('Layanan payment gateway merchant sedang tidak aktif. Hubungi Admin.', 503);
    }
    if (code === 'busy' || code === 'amount_in_use') {
        return new PayError('Semua variasi nominal sedang dipakai transaksi lain. Tunggu sebentar lalu coba lagi.', 503);
    }
    if (code === 'rate_limited' || status === 429) {
        return new PayError('Permintaan terlalu cepat, tunggu beberapa detik lalu coba lagi.', 429);
    }
    if (code === 'invalid_api_key' || code === 'missing_api_key' || status === 401) {
        return new PayError('Konfigurasi API key JagoBayar tidak valid.', 502);
    }
    if (code === 'invalid_status' || status === 409) {
        return new PayError(rawMsg || 'Status tagihan sudah tidak dapat diubah.', 409);
    }
    return new PayError(rawMsg || `JagoBayar API error (${status})`, status >= 400 && status < 500 ? status : 502);
}

async function payApi(env, endpoint, body = undefined, method = 'POST', forceSandbox = null) {
    const apiKey = getPayKey(env, forceSandbox);
    if (!apiKey) throw new PayError('Payment key JagoBayar belum diisi di Worker.', 500);
    const headers = {
        'Authorization': `Bearer ${apiKey}`,
        'Accept': 'application/json',
    };
    const init = {
        method,
        headers,
        redirect: 'manual', // jangan ikuti redirect, supaya key tidak terbawa ke domain lain
    };
    if (body !== undefined && method !== 'GET') {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
    }
    const res = await fetch(`${PAY_API}${endpoint}`, init);
    let result = null;
    try { result = await res.json(); } catch {}
    if (res.ok && result?.success === true && result.data) {
        return result.data;
    }
    // GET /me mengembalikan metadata merchant langsung di root JSON tanpa wrapper { success, data }
    if (res.ok && result && !result.error && (endpoint === '/me' || result.merchant_name)) {
        return result;
    }
    throw formatJagoBayarError(res.status, result);
}

// Error dengan HTTP status, pesannya aman ditampilkan ke pembeli
class PayError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}

// Tanda tangan order dibuat Worker saat tagihan dibuat. Firebase bisa ditulis dari browser,
// jadi order tanpa tanda tangan yang cocok tidak boleh dipakai untuk membuat panel.
async function signOrder(env, orderId, productId, amount, extra = '', forceSandbox = null) {
    const enc = new TextEncoder();
    const payKey = getPayKey(env, forceSandbox);
    const key = await crypto.subtle.importKey('raw', enc.encode(payKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const payload = extra ? `${orderId}|${productId}|${amount}|${extra}` : `${orderId}|${productId}|${amount}`;
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
    return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqualHex(a, b) {
    const sa = String(a || '').toLowerCase();
    const sb = String(b || '').toLowerCase();
    if (!sa || sa.length !== sb.length) return false;
    let diff = 0;
    for (let i = 0; i < sa.length; i++) {
        diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
    }
    return diff === 0;
}

async function verifyWebhookSignature(rawBody, signatureHex, secret) {
    if (!secret || !signatureHex) return false;
    const key = await crypto.subtle.importKey('raw', txtEnc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = toHex(await crypto.subtle.sign('HMAC', key, txtEnc.encode(rawBody)));
    return constantTimeEqualHex(signatureHex, mac);
}

function normalizePhoneDigits(raw) {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.startsWith('62')) d = '0' + d.slice(2);
    return d;
}

const VPS_TELEMETRY_TTL_MS = 5 * 60 * 1000;

async function handleVpsReport(request, env, cors) {
    const secret = String(env.VPS_AGENT_SECRET || env.AUTH_SECRET || env.FIREBASE_SECRET || '').trim();
    if (!secret) return reply('VPS_AGENT_SECRET belum dikonfigurasi di Worker.', 503, cors);

    const authHeader = String(request.headers.get('Authorization') || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return reply('Unauthorized', 401, cors);
    const enc = new TextEncoder();
    const [aHash, bHash] = await Promise.all([
        crypto.subtle.digest('SHA-256', enc.encode(token)),
        crypto.subtle.digest('SHA-256', enc.encode(secret)),
    ]);
    if (!constantTimeEqualHex(toHex(aHash), toHex(bHash))) return reply('Forbidden', 403, cors);

    let input;
    try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    const mode = String(input?.mode || '').trim().toLowerCase();
    if (!PANELS[mode]) return reply('Mode VPS tidak valid (hanya public yang aktif).', 400, cors);

    const num = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    const memTotal = Math.round(num(input.memoryTotalMb));
    const memUsed = Math.min(memTotal || Infinity, Math.round(num(input.memoryUsedMb)));
    const memFree = input.memoryFreeMb !== undefined ? Math.round(num(input.memoryFreeMb)) : Math.max(0, memTotal - memUsed);
    const diskTotal = Math.round(num(input.diskTotalMb));
    const diskUsed = Math.min(diskTotal || Infinity, Math.round(num(input.diskUsedMb)));
    const diskFree = input.diskFreeMb !== undefined ? Math.round(num(input.diskFreeMb)) : Math.max(0, diskTotal - diskUsed);
    const cpuThreads = Math.round(num(input.cpuThreads));
    const cpuUsedPct = Math.min(100, Math.round(num(input.cpuUsedPercent) * 10) / 10);
    const cpuFreePct = input.cpuFreePercent !== undefined
        ? Math.min(100, Math.round(num(input.cpuFreePercent) * 10) / 10)
        : Math.max(0, Math.round((100 - cpuUsedPct) * 10) / 10);

    const record = {
        mode,
        processor: String(input.processor || '').trim().slice(0, 120) || null,
        cpuThreads: cpuThreads > 0 ? cpuThreads : null,
        cpuUsedPercent: cpuUsedPct,
        cpuFreePercent: cpuFreePct,
        memoryTotalMb: memTotal,
        memoryUsedMb: memUsed,
        memoryFreeMb: memFree,
        diskTotalMb: diskTotal,
        diskUsedMb: diskUsed,
        diskFreeMb: diskFree,
        os: String(input.os || '').trim().slice(0, 60) || null,
        architecture: String(input.architecture || '').trim().slice(0, 32) || null,
        uptimeSec: Math.round(num(input.uptimeSec)),
        updatedAt: Date.now(),
    };
    await firebaseRest(env, `vps_telemetry/${mode}`, 'PUT', record);
    return jsonHttp({ ok: true, mode, updatedAt: record.updatedAt }, 200, cors);
}

async function probeWingsWithConfig(nodeAttr, wingCfg) {
    const fqdn = String(nodeAttr?.fqdn || '').trim();
    const port = parseInt(nodeAttr?.daemon_listen, 10) || 8080;
    const scheme = String(nodeAttr?.scheme || 'https').toLowerCase() === 'http' ? 'http' : 'https';
    const token = String(wingCfg?.token || '').trim();
    if (!fqdn || !token) return null;
    try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const tid = ctrl ? setTimeout(() => ctrl.abort(), 2200) : null;
        const hdrs = { 'Accept': 'application/json', 'Authorization': `Bearer ${token}` };
        const opts = { method: 'GET', headers: hdrs, ...(ctrl ? { signal: ctrl.signal } : {}) };
        try {
            const [sysRes, srvRes] = await Promise.all([
                fetch(`${scheme}://${fqdn}:${port}/api/system`, opts),
                fetch(`${scheme}://${fqdn}:${port}/api/servers`, opts).catch(() => null),
            ]);
            if (tid) clearTimeout(tid);
            if (!sysRes.ok) return null;
            const wingData = await sysRes.json().catch(() => null);
            if (!wingData || typeof wingData !== 'object') return null;
            const sys = wingData.system || wingData;
            const cpuThreads = Number(sys.cpu_threads ?? wingData.cpu_threads ?? sys.cpu_count ?? wingData.cpu_count ?? 0) || 0;
            const memBytes = Number(sys.memory_bytes ?? wingData.memory_bytes ?? 0) || 0;

            let liveRamUsedMb = null;
            let liveDiskUsedMb = null;
            let liveCpuAbs = null;
            let runningServers = null;
            let stoppedServers = null;
            if (srvRes && srvRes.ok) {
                const srvList = await srvRes.json().catch(() => null);
                if (Array.isArray(srvList)) {
                    let sumMemBytes = 0;
                    let sumDiskBytes = 0;
                    let sumCpuAbs = 0;
                    let runCount = 0;
                    let stopCount = 0;
                    for (const s of srvList) {
                        const u = s?.utilization || s?.attributes?.resources || null;
                        const st = String(u?.state || s?.state || '').toLowerCase();
                        if (st === 'running' || st === 'starting') runCount++;
                        else stopCount++;
                        if (!u) continue;
                        sumMemBytes += Math.max(0, Number(u.memory_bytes || 0));
                        sumDiskBytes += Math.max(0, Number(u.disk_bytes || 0));
                        sumCpuAbs += Math.max(0, Number(u.cpu_absolute || 0));
                    }
                    liveRamUsedMb = Math.round(sumMemBytes / (1024 * 1024));
                    liveDiskUsedMb = Math.round(sumDiskBytes / (1024 * 1024));
                    liveCpuAbs = Math.round(sumCpuAbs * 10) / 10;
                    runningServers = runCount;
                    stoppedServers = stopCount;
                }
            }

            return {
                cpuThreads: cpuThreads > 0 ? cpuThreads : null,
                osMemoryMb: memBytes > 0 ? Math.round(memBytes / (1024 * 1024)) : null,
                liveRamUsedMb,
                liveDiskUsedMb,
                liveCpuAbs,
                runningServers,
                stoppedServers,
                os: sys.os || null,
                architecture: sys.architecture || null,
                kernelVersion: sys.kernel_version || null,
                wingsVersion: wingData.version || null,
            };
        } finally {
            if (tid) clearTimeout(tid);
        }
    } catch {
        return null;
    }
}

async function inspectPanelNodeStatus(panel, apiKey, locId = DEPLOY.locationId, stopAtFirst = false, includeStats = false) {
    const t0 = Date.now();
    const ptero = pteroClient(panel, apiKey, includeStats ? 2600 : 4000);
    const nodes = (await ptero('/nodes'))?.data || [];
    if (!nodes.length) return { online: false, freePorts: 0 };

    let activeNodes = nodes.filter((n) => !n.attributes?.maintenance_mode && parseInt(n.attributes?.location_id) === locId);
    if (!activeNodes.length) {
        activeNodes = nodes.filter((n) => !n.attributes?.maintenance_mode);
    }
    if (!activeNodes.length) {
        return { online: false, freePorts: 0 };
    }

    const activeIds = new Set(activeNodes.map((n) => parseInt(n.attributes?.id, 10)));
    const firstNodeAttr = activeNodes[0]?.attributes;

    if (!includeStats) {
        let free = 0;
        for (const node of activeNodes) {
            const nid = parseInt(node.attributes.id, 10);
            for (let page = 1, total = 1; page <= total && page <= 5; page++) {
                const res = await ptero(`/nodes/${nid}/allocations?page=${page}`);
                for (const a of (res?.data || [])) {
                    if (a.attributes?.assigned === false) {
                        free++;
                        if (stopAtFirst) return { online: true, freePorts: free };
                    }
                }
                total = res?.meta?.pagination?.total_pages || 1;
            }
        }
        return { online: true, freePorts: free };
    }

    // Tahap 2 paralel: page 1 allocations + page 1 servers + configuration Wings
    const maxAllocPages = activeNodes.length > 1 ? 2 : 3;
    const [allocFirstPages, serversPage1, firstWingCfg] = await Promise.all([
        Promise.all(activeNodes.map((n) => ptero(`/nodes/${parseInt(n.attributes.id, 10)}/allocations?page=1`).catch(() => null))),
        ptero('/servers?per_page=100&page=1').catch(() => null),
        firstNodeAttr ? ptero(`/nodes/${parseInt(firstNodeAttr.id, 10)}/configuration`).catch(() => null) : Promise.resolve(null),
    ]);

    // Tahap 3 paralel: sisa halaman allocations + halaman 2 servers + probe langsung Wings /api/system & /api/servers
    const extraAllocTasks = [];
    let free = 0;
    let totalPorts = 0;
    const perNodeFree = new Map();
    const perNodeTotalPorts = new Map();

    activeNodes.forEach((n, i) => {
        const nid = parseInt(n.attributes.id, 10);
        const firstRes = allocFirstPages[i];
        const firstList = firstRes?.data || [];
        let nodeFree = 0;
        for (const a of firstList) {
            if (a.attributes?.assigned === false) {
                free++;
                nodeFree++;
            }
        }
        perNodeFree.set(nid, nodeFree);
        perNodeTotalPorts.set(nid, Number(firstRes?.meta?.pagination?.total || firstList.length || 0));
        totalPorts += perNodeTotalPorts.get(nid);

        const pages = Math.min(maxAllocPages, firstRes?.meta?.pagination?.total_pages || 1);
        for (let pg = 2; pg <= pages; pg++) {
            extraAllocTasks.push(
                ptero(`/nodes/${nid}/allocations?page=${pg}`).then((res) => ({ nid, res })).catch(() => null)
            );
        }
    });

    const totalServerPages = serversPage1?.meta?.pagination?.total_pages || 1;
    const [extraAllocs, serversPage2, firstWings] = await Promise.all([
        Promise.all(extraAllocTasks),
        totalServerPages >= 2 ? ptero('/servers?per_page=100&page=2').catch(() => null) : Promise.resolve(null),
        firstNodeAttr && firstWingCfg ? probeWingsWithConfig(firstNodeAttr, firstWingCfg) : Promise.resolve(null),
    ]);

    for (const item of extraAllocs) {
        if (!item?.res?.data) continue;
        for (const a of item.res.data) {
            if (a.attributes?.assigned === false) {
                free++;
                perNodeFree.set(item.nid, (perNodeFree.get(item.nid) || 0) + 1);
            }
        }
    }

    const perNodeStats = new Map();
    for (const nid of activeIds) {
        perNodeStats.set(nid, { serversCount: 0, cpuAllocatedPercent: 0, cpuUnlimitedCount: 0, ramServerMb: 0 });
    }
    for (const sPage of [serversPage1, serversPage2]) {
        for (const s of (sPage?.data || [])) {
            const sa = s?.attributes || {};
            const nid = parseInt(sa.node, 10);
            if (!activeIds.has(nid)) continue;
            const st = perNodeStats.get(nid);
            st.serversCount++;
            const cpuLim = Number(sa.limits?.cpu || 0);
            if (cpuLim > 0) st.cpuAllocatedPercent += cpuLim;
            else st.cpuUnlimitedCount++;
            st.ramServerMb += Math.max(0, Number(sa.limits?.memory || 0));
        }
    }

    let memoryTotalMb = 0;
    let panelMemoryTotalMb = 0;
    let memoryAllocatedMb = 0;
    let diskTotalMb = 0;
    let diskAllocatedMb = 0;
    let serversCount = 0;
    let cpuAllocatedPercent = 0;
    let cpuUnlimitedCount = 0;
    let cpuThreadsTotal = 0;
    let hasCpuThreads = false;
    let maxMemOverallocate = 0;

    const nodeDetails = activeNodes.map((n, idx) => {
        const a = n.attributes || {};
        const nid = parseInt(a.id, 10);
        const st = perNodeStats.get(nid) || { serversCount: 0, cpuAllocatedPercent: 0, cpuUnlimitedCount: 0, ramServerMb: 0 };
        const wings = idx === 0 ? firstWings : null;
        const panelMemMb = Number(a.memory || 0);
        const osMemMb = Number(wings?.osMemoryMb || 0);
        const memTotal = osMemMb > 0 ? osMemMb : panelMemMb;
        const memAlloc = Number(a.allocated_resources?.memory ?? st.ramServerMb ?? 0);
        const dskTotal = Number(a.disk || 0);
        const dskAlloc = Number(a.allocated_resources?.disk || 0);
        const memFree = Math.max(0, memTotal - memAlloc);
        const memPct = memTotal > 0 ? Math.min(999, Math.round((memAlloc / memTotal) * 100)) : 0;
        const dskPct = dskTotal > 0 ? Math.min(999, Math.round((dskAlloc / dskTotal) * 100)) : 0;
        const over = Number(a.memory_overallocate ?? 0);
        if (over > maxMemOverallocate || over < 0) maxMemOverallocate = over;

        memoryTotalMb += memTotal;
        panelMemoryTotalMb += panelMemMb;
        memoryAllocatedMb += memAlloc;
        diskTotalMb += dskTotal;
        diskAllocatedMb += dskAlloc;
        serversCount += st.serversCount;
        cpuAllocatedPercent += st.cpuAllocatedPercent;
        cpuUnlimitedCount += st.cpuUnlimitedCount;
        if (wings?.cpuThreads) {
            cpuThreadsTotal += wings.cpuThreads;
            hasCpuThreads = true;
        }

        return {
            id: nid,
            name: a.name || `Node ${nid}`,
            fqdn: a.fqdn || '',
            locationId: a.location_id || null,
            memoryTotalMb: memTotal,
            panelMemoryMb: panelMemMb,
            osMemoryMb: osMemMb || null,
            memoryAllocatedMb: memAlloc,
            memoryFreeMb: memFree,
            memoryPercent: memPct,
            memoryOverallocate: over,
            diskTotalMb: dskTotal,
            diskAllocatedMb: dskAlloc,
            diskPercent: dskPct,
            cpuAllocatedPercent: st.cpuAllocatedPercent,
            cpuUnlimitedCount: st.cpuUnlimitedCount,
            cpuThreads: wings?.cpuThreads || null,
            os: wings?.os || null,
            architecture: wings?.architecture || null,
            kernelVersion: wings?.kernelVersion || null,
            wingsVersion: wings?.wingsVersion || null,
            serversCount: st.serversCount,
            totalPorts: perNodeTotalPorts.get(nid) || 0,
            freePorts: perNodeFree.get(nid) || 0,
        };
    });

    const hasLiveMem = firstWings && firstWings.liveRamUsedMb !== null && firstWings.liveRamUsedMb !== undefined;
    const hasLiveDisk = firstWings && firstWings.liveDiskUsedMb !== null && firstWings.liveDiskUsedMb !== undefined;
    const memoryUsedMb = hasLiveMem ? Math.min(firstWings?.osMemoryMb || Infinity, firstWings.liveRamUsedMb) : memoryAllocatedMb;
    const memoryFreeMb = Math.max(0, memoryTotalMb - memoryUsedMb);
    const memoryPercent = memoryTotalMb > 0 ? Math.min(999, Math.round((memoryUsedMb / memoryTotalMb) * 100)) : 0;
    const diskUsedMb = hasLiveDisk ? Math.min(diskTotalMb || Infinity, firstWings.liveDiskUsedMb) : diskAllocatedMb;
    const diskFreeMb = Math.max(0, diskTotalMb - diskUsedMb);
    const diskPercent = diskTotalMb > 0 ? Math.min(999, Math.round((diskUsedMb / diskTotalMb) * 100)) : 0;
    const cpuThreads = hasCpuThreads ? cpuThreadsTotal : null;
    const cpuCapacityPercent = cpuThreads ? cpuThreads * 100 : null;
    const hasLiveCpu = firstWings && firstWings.liveCpuAbs !== null && firstWings.liveCpuAbs !== undefined && cpuThreads > 0;
    const cpuUsedPercent = hasLiveCpu
        ? Math.min(100, Math.round((firstWings.liveCpuAbs / cpuThreads) * 10) / 10)
        : (cpuCapacityPercent ? Math.min(100, Math.round((cpuAllocatedPercent / cpuCapacityPercent) * 100)) : null);
    const cpuFreePercent = cpuUsedPercent !== null ? Math.max(0, Math.round((100 - cpuUsedPercent) * 10) / 10) : null;
    const cpuPercent = cpuUsedPercent !== null ? Math.round(cpuUsedPercent) : null;
    const cpuFreeCapacityPercent = cpuCapacityPercent ? Math.max(0, cpuCapacityPercent - cpuAllocatedPercent) : null;

    return {
        online: true,
        latencyMs: Date.now() - t0,
        freePorts: free,
        totalPorts,
        serversCount,
        runningServers: firstWings?.runningServers ?? null,
        stoppedServers: firstWings?.stoppedServers ?? null,
        memoryTotalMb,
        panelMemoryMb: panelMemoryTotalMb,
        osMemoryMb: firstWings?.osMemoryMb || null,
        memoryAllocatedMb,
        memoryUsedMb,
        memoryFreeMb,
        memoryPercent,
        memoryOverallocate: maxMemOverallocate,
        memorySource: hasLiveMem ? 'wings-live' : 'pterodactyl',
        memoryTotalSource: firstWings?.osMemoryMb ? 'wings-os' : 'pterodactyl',
        diskTotalMb,
        diskAllocatedMb,
        diskUsedMb,
        diskFreeMb,
        diskPercent,
        diskSource: hasLiveDisk ? 'wings-live' : 'pterodactyl',
        cpuAllocatedPercent,
        cpuUnlimitedCount,
        cpuThreads,
        cpuCapacityPercent,
        cpuLiveAbsPercent: firstWings?.liveCpuAbs ?? null,
        cpuUsedPercent,
        cpuFreePercent,
        cpuFreeCapacityPercent,
        cpuPercent,
        cpuSource: hasLiveCpu ? 'wings-live' : (cpuThreads ? 'wings' : 'pterodactyl'),
        processor: firstWings?.architecture
            ? `${cpuThreads ? `${cpuThreads} vCPU · ` : ''}${firstWings.os || 'Linux'} (${firstWings.architecture})`
            : null,
        os: firstWings?.os || null,
        architecture: firstWings?.architecture || null,
        kernelVersion: firstWings?.kernelVersion || null,
        wingsVersion: firstWings?.wingsVersion || null,
        nodes: nodeDetails,
    };
}

async function countFreeAllocations(panel, apiKey, locId = DEPLOY.locationId, stopAtFirst = false) {
    const res = await inspectPanelNodeStatus(panel, apiKey, locId, stopAtFirst, false);
    return res.online ? res.freePorts : 0;
}

function mergeVpsTelemetry(base, tel) {
    if (!tel || !tel.updatedAt || (Date.now() - Number(tel.updatedAt) > VPS_TELEMETRY_TTL_MS)) {
        return base;
    }
    const out = { ...(base || { online: true, freePorts: 0 }) };
    if (tel.processor) out.processor = tel.processor;
    if (tel.os) out.os = tel.os;
    if (tel.architecture) out.architecture = tel.architecture;
    if (Number(tel.memoryTotalMb || 0) > 0) {
        out.memoryTotalMb = Number(tel.memoryTotalMb);
        out.memoryUsedMb = Number(tel.memoryUsedMb || 0);
        out.memoryFreeMb = Number(tel.memoryFreeMb ?? Math.max(0, out.memoryTotalMb - out.memoryUsedMb));
        out.memoryPercent = Math.min(100, Math.round((out.memoryUsedMb / out.memoryTotalMb) * 100));
        out.memorySource = 'vps-agent';
    }
    if (Number(tel.diskTotalMb || 0) > 0) {
        out.diskTotalMb = Number(tel.diskTotalMb);
        out.diskUsedMb = Number(tel.diskUsedMb || 0);
        out.diskFreeMb = Number(tel.diskFreeMb ?? Math.max(0, out.diskTotalMb - out.diskUsedMb));
        out.diskPercent = Math.min(100, Math.round((out.diskUsedMb / out.diskTotalMb) * 100));
        out.diskSource = 'vps-agent';
    }
    if (Number(tel.cpuThreads || 0) > 0 || tel.cpuUsedPercent !== undefined) {
        if (Number(tel.cpuThreads || 0) > 0) {
            out.cpuThreads = Number(tel.cpuThreads);
            out.cpuCapacityPercent = out.cpuThreads * 100;
        }
        out.cpuUsedPercent = Number(tel.cpuUsedPercent || 0);
        out.cpuFreePercent = Number(tel.cpuFreePercent ?? Math.max(0, Math.round((100 - out.cpuUsedPercent) * 10) / 10));
        out.cpuPercent = Math.min(100, Math.round(out.cpuUsedPercent));
        out.cpuSource = 'vps-agent';
    }
    out.telemetryUpdatedAt = tel.updatedAt;
    return out;
}

const PUBLIC_NODE_BASELINE = {
    processor: 'AMD EPYC',
    cpuThreads: 6,
    memoryTotalMb: 26 * 1024,
    diskTotalMb: 200 * 1024,
};

function applyPublicNodeBaseline(info) {
    if (!info || !info.online) return info;
    const out = { ...info };
    if (!out.processor || /\bvCPU\s*·/i.test(out.processor)) {
        out.processor = PUBLIC_NODE_BASELINE.processor;
    } else if (/AMD EPYC-MILAN-V3/i.test(out.processor)) {
        out.processor = String(out.processor).replace(/AMD EPYC-MILAN-V3/gi, PUBLIC_NODE_BASELINE.processor);
    }
    if (!Number(out.cpuThreads || 0)) {
        out.cpuThreads = PUBLIC_NODE_BASELINE.cpuThreads;
        out.cpuCapacityPercent = out.cpuThreads * 100;
        if (out.cpuSource === 'pterodactyl' && out.cpuAllocatedPercent !== undefined) {
            out.cpuPercent = Math.min(100, Math.round((Number(out.cpuAllocatedPercent || 0) / out.cpuCapacityPercent) * 100));
            out.cpuFreeCapacityPercent = Math.max(0, out.cpuCapacityPercent - Number(out.cpuAllocatedPercent || 0));
        }
    }
    if (out.memorySource !== 'vps-agent' && !out.osMemoryMb) {
        out.memoryTotalMb = PUBLIC_NODE_BASELINE.memoryTotalMb;
        if (out.memoryTotalSource !== 'wings-os') {
            out.panelMemoryMb = out.memoryTotalMb;
        }
        const used = Math.min(out.memoryTotalMb, Number(out.memoryUsedMb ?? out.memoryAllocatedMb ?? 0));
        out.memoryFreeMb = Math.max(0, out.memoryTotalMb - used);
        out.memoryPercent = Math.min(999, Math.round((used / out.memoryTotalMb) * 100));
    }
    if (out.diskSource !== 'vps-agent') {
        out.diskTotalMb = PUBLIC_NODE_BASELINE.diskTotalMb;
        const dUsed = Number(out.diskUsedMb ?? out.diskAllocatedMb ?? 0);
        out.diskFreeMb = Math.max(0, out.diskTotalMb - dUsed);
        out.diskPercent = Math.min(999, Math.round((dUsed / out.diskTotalMb) * 100));
    }
    return out;
}

let nodeStatusCache = { ts: 0, payload: null };

async function handleNodeStatus(env, cors) {
    if (nodeStatusCache.payload && (Date.now() - nodeStatusCache.ts < 15000)) {
        return jsonHttp(nodeStatusCache.payload, 200, cors);
    }
    const entries = Object.entries(PANELS);
    const out = {};
    const [telemetryMap] = await Promise.all([
        firebaseRest(env, 'vps_telemetry').catch(() => null),
        Promise.all(entries.map(async ([mode, panel]) => {
            const apiKey = env[panel.key];
            if (!apiKey) {
                out[mode] = { online: false, freePorts: 0, error: 'Key missing' };
                return;
            }
            try {
                out[mode] = await Promise.race([
                    inspectPanelNodeStatus(panel, apiKey, DEPLOY.locationId, false, true),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000)),
                ]);
            } catch (e) {
                out[mode] = { online: false, freePorts: 0 };
            }
        })),
    ]);
    for (const [mode] of entries) {
        if (telemetryMap && telemetryMap[mode]) {
            out[mode] = mergeVpsTelemetry(out[mode], telemetryMap[mode]);
        }
        if (mode === 'public') {
            out[mode] = applyPublicNodeBaseline(out[mode]);
        }
    }
    const payload = { ok: true, nodes: out, timestamp: Date.now() };
    nodeStatusCache = { ts: Date.now(), payload };
    return jsonHttp(payload, 200, cors);
}

async function handleAdminImageUpload(request, env, cors) {
    const sess = await verifySession(env, request);
    if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
    if (String(sess.r || '').toLowerCase() !== 'pemilik') return reply('Hanya pemilik yang boleh mengunggah media.', 403, cors);
    if (!env.IMGBB_API_KEY) return reply('IMGBB_API_KEY belum diisi di Cloudflare Worker Secrets.', 501, cors);

    let input;
    try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    const base64Clean = String(input.image || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!base64Clean || base64Clean.length > 8 * 1024 * 1024) return reply('Gambar tidak valid atau terlalu besar.', 400, cors);

    const formData = new FormData();
    formData.append('image', base64Clean);
    const up = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(env.IMGBB_API_KEY)}`, {
        method: 'POST',
        body: formData,
    });
    const json = await up.json().catch(() => null);
    if (!up.ok || !json?.success || !json?.data?.url) {
        return reply(json?.error?.message || 'Gagal mengunggah gambar ke ImgBB.', 502, cors);
    }
    return jsonHttp({ ok: true, url: json.data.url }, 200, cors);
}

async function evaluateVoucher(env, rawCode, { baseAmount, productId = '', orderType = 'new' } = {}) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) return null;
    if (!/^[A-Z0-9_-]{2,32}$/.test(code)) {
        throw new PayError('Format kode voucher tidak valid (gunakan huruf/angka, 2-32 karakter).', 400);
    }
    const v = await firebaseRest(env, `store_vouchers/${encodeURIComponent(code)}`).catch(() => null);
    if (!v || v.active === false) {
        throw new PayError(`Kode voucher "${code}" tidak ditemukan atau sudah tidak aktif.`, 404);
    }
    const now = Date.now();
    if (v.expiresAt && Number(v.expiresAt) > 0 && now > Number(v.expiresAt)) {
        throw new PayError(`Kode voucher "${code}" sudah kedaluwarsa.`, 400);
    }
    const maxUses = parseInt(v.maxUses || 0, 10) || 0;
    const usedCount = parseInt(v.usedCount || 0, 10) || 0;
    if (maxUses > 0 && usedCount >= maxUses) {
        throw new PayError(`Kuota kode voucher "${code}" sudah habis.`, 400);
    }
    const appliesTo = String(v.appliesTo || 'all').toLowerCase();
    if (appliesTo !== 'all' && appliesTo !== String(orderType || 'new').toLowerCase()) {
        throw new PayError(`Voucher "${code}" hanya berlaku untuk transaksi ${appliesTo.toUpperCase()}.`, 400);
    }
    if (v.productIds && Array.isArray(v.productIds) && v.productIds.length > 0 && productId && !v.productIds.includes(productId)) {
        throw new PayError(`Voucher "${code}" tidak berlaku untuk produk ini.`, 400);
    }
    const base = Number(baseAmount || 0);
    const minAmt = parseInt(v.minAmount || 0, 10) || 0;
    if (minAmt > 0 && base < minAmt) {
        throw new PayError(`Minimal pembelian untuk voucher "${code}" adalah ${formatRpWorker(minAmt)}.`, 400);
    }
    if (base <= 1000) {
        throw new PayError('Nominal pesanan sudah mencapai batas minimum transaksi QRIS (Rp 1.000).', 400);
    }
    const type = String(v.type || 'percent').toLowerCase() === 'fixed' ? 'fixed' : 'percent';
    const val = Number(v.value || 0);
    if (!(val > 0)) {
        throw new PayError(`Konfigurasi nominal voucher "${code}" tidak valid.`, 400);
    }
    let discount = type === 'percent'
        ? Math.round((base * Math.min(100, val)) / 100)
        : Math.round(val);
    const maxDisc = parseInt(v.maxDiscount || 0, 10) || 0;
    if (type === 'percent' && maxDisc > 0) {
        discount = Math.min(discount, maxDisc);
    }
    discount = Math.max(0, Math.min(discount, base - 1000));
    if (discount <= 0) {
        throw new PayError(`Voucher "${code}" tidak memberikan potongan pada nominal ini.`, 400);
    }
    return {
        code,
        type,
        value: val,
        discount,
        baseAmount: base,
        finalAmount: base - discount,
        label: type === 'percent' ? `Diskon ${Math.min(100, val)}%` : `Potongan ${formatRpWorker(discount)}`,
    };
}

async function markVoucherUsedIfNeeded(env, nexId, order) {
    const code = String(order?.voucherCode || '').trim().toUpperCase();
    if (!code || order?.voucherCounted) return;
    const v = await firebaseRest(env, `store_vouchers/${encodeURIComponent(code)}`).catch(() => null);
    if (!v) return;
    const nextUsed = (parseInt(v.usedCount || 0, 10) || 0) + 1;
    await firebaseRest(env, '', 'PATCH', {
        [`store_vouchers/${code}/usedCount`]: nextUsed,
        [`store_vouchers/${code}/lastUsedAt`]: Date.now(),
        [`store_orders/${nexId}/voucherCounted`]: true,
    }).catch(() => {});
}

function extractPhoneFromEmail(email) {
    const local = String(email || '').trim().split('@')[0] || '';
    const base = local.split('+')[0] || '';
    const digits = normalizePhoneDigits(base);
    return digits.length >= 9 ? digits : '';
}

async function handleAdminOrderAction(request, env, cors) {
    const sess = await verifySession(env, request);
    if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
    if (String(sess.r || '').toLowerCase() !== 'pemilik') {
        return reply('Hanya pemilik yang dapat mengelola order.', 403, cors);
    }
    let input;
    try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    const nexId = String(input.orderId || input.id || '').trim();
    const action = String(input.action || '').trim().toLowerCase();
    if (!ORDER_ID_RE.test(nexId)) return reply('ID order tidak valid.', 400, cors);
    const order = await firebaseRest(env, `store_orders/${nexId}`);
    if (!order) return reply('Order tidak ditemukan.', 404, cors);

    if (action === 'sync') {
        if (!getPayKey(env)) return reply('Payment key JagoBayar belum dikonfigurasi.', 500, cors);
        const live = await payApi(env, `/orders/${encodeURIComponent(nexId)}`, undefined, 'GET', Boolean(order.test));
        const nextStatus = payStatus(live) || order.status;
        const patch = { status: nextStatus, updatedAt: Date.now() };
        if (live?.receipt_url) patch.receipt_url = live.receipt_url;
        if (live?.issuer) patch.issuer = live.issuer;
        if (live?.paid_by) patch.paid_by = live.paid_by;
        if (live?.transaction_id) patch.transaction_id = live.transaction_id;
        if (live?.paid_at) patch.paid_at = live.paid_at;
        await firebaseRest(env, `store_orders/${nexId}`, 'PATCH', patch);
        if (PAID_STATUSES.includes(nextStatus)) {
            await markVoucherUsedIfNeeded(env, nexId, order);
        }
        return jsonHttp({ ok: true, status: nextStatus, order: { ...order, ...patch } }, 200, cors);
    }

    if (action === 'reprovision') {
        if (order.provision?.status === 'done') {
            return jsonHttp({ ok: true, message: 'Order ini sudah selesai di-provision.', provision: order.provision }, 200, cors);
        }
        try {
            let res;
            if (order.orderType === 'renew') {
                res = await applyRenewalOrder(env, nexId, order);
            } else if (order.orderType === 'upgrade') {
                res = await applyUpgradeOrder(env, nexId, order);
            } else {
                res = await provisionPanel(env, nexId, order, input.provisionInput || {});
            }
            return jsonHttp({ ok: true, message: 'Provisioning berhasil diproses ulang.', provision: res }, 200, cors);
        } catch (err) {
            return reply(err.message || 'Gagal memproses ulang order.', err.status || 502, cors);
        }
    }

    if (action === 'mark_done') {
        const note = String(input.note || 'Diselesaikan manual oleh Admin').trim().slice(0, 300);
        const now = Date.now();
        const prov = {
            status: 'done',
            kind: 'manual',
            note,
            updatedBy: sess.u || 'Admin',
            createdAt: now,
        };
        await firebaseRest(env, '', 'PATCH', {
            [`store_orders/${nexId}/provision`]: prov,
            [`store_orders/${nexId}/updatedAt`]: now,
            [`activity_logs/ord_${now}`]: { uid: sess.uid, username: sess.u, role: sess.r, action: `Menandai order ${order.invoice || nexId} selesai manual (${note}).`, timestamp: now },
        });
        return jsonHttp({ ok: true, provision: prov }, 200, cors);
    }

    return reply('Aksi order tidak dikenal.', 400, cors);
}

async function getStoreSettings(env) {
    return (await firebaseRest(env, 'store_settings').catch(() => null)) || {};
}

const escapeHtmlTg = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const formatRpWorker = (n) => 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');

async function sendTelegramMessage(env, chatId, htmlMessage) {
    const token = String(env.TELEGRAM_BOT_TOKEN || '').trim();
    const cid = String(chatId || '').trim();
    if (!token || !cid || !htmlMessage) return false;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tid = ctrl ? setTimeout(() => ctrl.abort(), 3500) : null;
    try {
        const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: cid,
                text: String(htmlMessage).slice(0, 3900),
                parse_mode: 'HTML',
                disable_web_page_preview: true,
            }),
            ...(ctrl ? { signal: ctrl.signal } : {}),
        });
        return res.ok;
    } catch {
        return false;
    } finally {
        if (tid) clearTimeout(tid);
    }
}

async function sendTelegramOwnerAlert(env, htmlMessage) {
    const chatId = String(env.TELEGRAM_OWNER_ID || env.TELEGRAM_CHAT_ID || '').trim();
    return sendTelegramMessage(env, chatId, htmlMessage);
}

async function handleAdminTicketReply(request, env, cors) {
    const sess = await verifySession(env, request);
    if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
    if (String(sess.r || '').toLowerCase() !== 'pemilik') {
        return reply('Hanya pemilik yang dapat membalas tiket bantuan.', 403, cors);
    }
    let input;
    try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    const ticketId = String(input.ticketId || '').trim().toUpperCase();
    const replyText = String(input.reply || '').trim().slice(0, 1200);
    const nextStatus = ['open', 'answered', 'closed'].includes(String(input.status || '').toLowerCase())
        ? String(input.status).toLowerCase()
        : (replyText ? 'answered' : 'closed');
    if (!/^TKT-[A-Z0-9-]{4,32}$/.test(ticketId)) return reply('ID tiket tidak valid.', 400, cors);
    if (!replyText && nextStatus !== 'closed') return reply('Isi balasan tidak boleh kosong.', 400, cors);

    const ticket = await firebaseRest(env, `support_tickets/${ticketId}`).catch(() => null);
    if (!ticket) return reply('Tiket bantuan tidak ditemukan.', 404, cors);

    const now = Date.now();
    const replies = Array.isArray(ticket.replies) ? ticket.replies.slice(-20) : [];
    if (replyText) {
        replies.push({
            by: sess.u || 'Admin',
            role: 'admin',
            message: replyText,
            createdAt: now,
        });
    }
    await firebaseRest(env, `support_tickets/${ticketId}`, 'PATCH', {
        status: nextStatus,
        replies,
        updatedAt: now,
        lastRepliedBy: sess.u || 'Admin',
    });

    let telegramDelivered = false;
    if (ticket.telegramUserId && replyText) {
        const msg =
            `💬 <b>BALASAN TIKET BANTUAN #${escapeHtmlTg(ticketId)}</b>\n` +
            `<blockquote><b>Subjek:</b> ${escapeHtmlTg(ticket.subject || '-')}\n` +
            `<b>Balasan Admin:</b>\n${escapeHtmlTg(replyText)}</blockquote>\n` +
            `Status tiket: <b>${escapeHtmlTg(nextStatus.toUpperCase())}</b>`;
        telegramDelivered = await sendTelegramMessage(env, ticket.telegramUserId, msg);
    }

    return jsonHttp({ ok: true, ticketId, status: nextStatus, replies, telegramDelivered }, 200, cors);
}

async function handleAdminTelegramBroadcast(request, env, cors) {
    const sess = await verifySession(env, request);
    if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
    if (String(sess.r || '').toLowerCase() !== 'pemilik') {
        return reply('Hanya pemilik yang dapat mengirim siaran Telegram.', 403, cors);
    }
    let input;
    try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    const title = String(input.title || 'PENGUMUMAN ZEROIXDARK').trim().slice(0, 120);
    const message = String(input.message || '').trim().slice(0, 2000);
    if (!message) return reply('Isi pesan siaran wajib diisi.', 400, cors);

    const html =
        `📢 <b>${escapeHtmlTg(title.toUpperCase())}</b>\n` +
        `━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
        `${escapeHtmlTg(message)}\n\n` +
        `🌐 <b>Toko:</b> https://zeroixdarkmarket.web.id/store`;

    const targets = [
        String(env.TELEGRAM_NOTIFY_CHANNEL_ID || '').trim(),
        String(env.TELEGRAM_NOTIFY_GROUP_ID || '').trim(),
        String(env.TELEGRAM_OWNER_ID || env.TELEGRAM_CHAT_ID || '').trim(),
    ].filter((v, i, a) => v && a.indexOf(v) === i);

    let sent = 0;
    for (const cid of targets) {
        if (await sendTelegramMessage(env, cid, html)) sent++;
    }

    const botNotifyUrl = String(env.BOT_NOTIFY_URL || '').trim().replace(/\/+$/, '');
    const botApiKey = String(env.BOT_API_KEY || '').trim();
    if (botNotifyUrl) {
        await fetch(`${botNotifyUrl}/api/notify/broadcast`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(botApiKey ? { 'x-api-key': botApiKey } : {}),
            },
            body: JSON.stringify({ title, message }),
        }).catch(() => {});
    }

    return jsonHttp({ ok: true, attempted: targets.length, sent }, 200, cors);
}

const SUGGESTION_CATEGORIES = new Set([
    'Tampilan & UI',
    'Fitur Baru',
    'Performa & Stabilitas',
    'Lainnya',
]);

async function handleSuggestionCreate(request, env, cors) {
    const sess = await verifySession(env, request);
    if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
    const ip = request.headers.get('CF-Connecting-IP') || 'anon';
    if (!checkRateLimit('sugg_create', ip, 12, 600000)) {
        return reply('Terlalu sering mengirim masukan. Tunggu beberapa menit lalu coba lagi.', 429, cors);
    }
    const role = String(sess.r || '').trim().toLowerCase();
    if (role === 'demo') return reply('Sesi Demo tidak dapat mengirim masukan.', 403, cors);

    const liveUser = await getSessionUser(env, sess).catch(() => null);
    if (!liveUser) return reply('Sesi tidak valid lagi. Silakan login ulang.', 401, cors);

    let input;
    try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    const rawCategory = String(input.category || 'Lainnya').trim();
    const category = SUGGESTION_CATEGORIES.has(rawCategory) ? rawCategory : 'Lainnya';
    const message = String(input.message || '').trim().slice(0, 1000);
    if (message.length < 5) {
        return reply('Isi masukan minimal 5 karakter.', 400, cors);
    }

    const now = Date.now();
    const payload = {
        authorUid: sess.uid,
        authorUsername: String(liveUser.username || sess.u || 'Pengguna'),
        authorRole: String(liveUser.role || role || 'reseller_public').toLowerCase(),
        category,
        message,
        status: 'open',
        createdAt: now,
    };

    try {
        const res = await dbCall(env, 'suggestion_box', 'POST', payload);
        return jsonHttp({ ok: true, id: res?.name || null, item: payload }, 200, cors);
    } catch {
        return reply('Gagal menyimpan masukan ke database.', 502, cors);
    }
}

async function handleSuggestionWarn(request, env, cors) {
    const sess = await verifySession(env, request);
    if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
    if (String(sess.r || '').trim().toLowerCase() !== 'pemilik') {
        return reply('Hanya role Pemilik yang berhak menandai akun & memberi Surat Peringatan.', 403, cors);
    }

    let input;
    try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    const suggestionId = String(input.suggestionId || '').trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(suggestionId)) {
        return reply('ID masukan tidak valid.', 400, cors);
    }
    const reason = String(input.reason || 'Masukan nyeleneh / tidak sesuai aturan Kotak Masukan').trim().slice(0, 160);

    const suggestion = await firebaseRest(env, `suggestion_box/${suggestionId}`).catch(() => null);
    if (!suggestion) return reply('Isi Kotak Masukan tidak ditemukan.', 404, cors);
    if (suggestion.status === 'warned') {
        return reply('Masukan ini sudah pernah ditandai dengan Surat Peringatan.', 409, cors);
    }

    const authorUid = String(suggestion.authorUid || '').trim();
    if (!authorUid || !/^[A-Za-z0-9_-]{1,128}$/.test(authorUid)) {
        return reply('UID pengirim tidak valid.', 400, cors);
    }

    const targetUser = await firebaseRest(env, `users/${authorUid}`).catch(() => null);
    if (!targetUser || !targetUser.username) {
        return reply('Akun pengirim tidak ditemukan di database.', 404, cors);
    }
    if (String(targetUser.role || '').trim().toLowerCase() === 'pemilik') {
        return reply('Akun Pemilik dibebaskan dari Surat Peringatan dan penalti.', 400, cors);
    }

    const now = Date.now();
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    const prevWarn = Math.max(0, parseInt(targetUser.warningCount, 10) || 0);
    const prevTotal = Math.max(0, parseInt(targetUser.totalWarnings, 10) || 0);
    const nextWarn = Math.min(3, prevWarn + 1);
    const nextTotal = prevTotal + 1;
    const penaltyApplied = nextWarn >= 3;

    const updates = {
        [`users/${authorUid}/warningCount`]: nextWarn,
        [`users/${authorUid}/totalWarnings`]: nextTotal,
        [`users/${authorUid}/lastWarningAt`]: now,
        [`users/${authorUid}/lastWarningReason`]: reason,
        [`suggestion_box/${suggestionId}/status`]: 'warned',
        [`suggestion_box/${suggestionId}/flaggedBy`]: sess.u || 'admin',
        [`suggestion_box/${suggestionId}/flaggedAt`]: now,
        [`suggestion_box/${suggestionId}/warningNumber`]: nextWarn,
        [`suggestion_box/${suggestionId}/warningReason`]: reason,
        [`suggestion_box/${suggestionId}/penaltyApplied`]: penaltyApplied,
        [`suggestion_box/${suggestionId}/penaltyDays`]: penaltyApplied ? 1 : 0,
    };

    let newExpiredAt = null;
    if (penaltyApplied) {
        const prevPenalty = Math.max(0, parseInt(targetUser.penaltyCount, 10) || 0);
        updates[`users/${authorUid}/penaltyCount`] = prevPenalty + 1;
        const curExp = saneTs(targetUser.expiredAt);
        if (curExp > 0) {
            newExpiredAt = Math.max(1, curExp - ONE_DAY_MS);
            updates[`users/${authorUid}/expiredAt`] = newExpiredAt;
            updates[`users/${authorUid}/expiredStatus`] = newExpiredAt <= now ? 'expired' : 'active';
            updates[`users/${authorUid}/expiredUpdatedAt`] = now;
            updates[`users/${authorUid}/expiredUpdatedBy`] = sess.u || 'admin';
            updates[`users/${authorUid}/expiredUpdatedByUid`] = sess.uid;
            updates[`users/${authorUid}/expiredNote`] = `Pengurangan otomatis 1 hari (SP ${nextWarn}/3 Kotak Masukan)`;
        }
    }

    const notifMsg = penaltyApplied
        ? `Akun ${targetUser.username} mencapai batas SP ${nextWarn}/3 di Kotak Masukan (${reason}) dan dikenakan pengurangan masa aktif 1 hari.`
        : `Akun ${targetUser.username} mendapat Surat Peringatan SP ${nextWarn}/3 di Kotak Masukan (${reason}).`;
    updates[`notifikasi/${now}_sp_${authorUid}`] = {
        tipe: 'peringatan',
        pesan: notifMsg,
        maker: sess.u || 'admin',
        timestamp: now,
    };

    await firebaseRest(env, '', 'PATCH', updates);
    return jsonHttp({
        ok: true,
        suggestionId,
        authorUsername: targetUser.username,
        warningNumber: nextWarn,
        totalWarnings: nextTotal,
        penaltyApplied,
        penaltyDays: penaltyApplied ? 1 : 0,
        newExpiredAt,
    }, 200, cors);
}

async function handleSuggestionReply(request, env, cors) {
    const sess = await verifySession(env, request);
    if (!sess) return reply('Sesi berakhir, silakan login.', 401, cors);
    if (String(sess.r || '').trim().toLowerCase() !== 'pemilik') {
        return reply('Hanya role Pemilik yang berhak membalas isi Kotak Masukan.', 403, cors);
    }
    const ip = request.headers.get('CF-Connecting-IP') || 'anon';
    if (!checkRateLimit('sugg_reply', ip, 30, 600000)) {
        return reply('Terlalu sering mengirim balasan. Tunggu sebentar.', 429, cors);
    }

    let input;
    try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }
    const suggestionId = String(input.suggestionId || '').trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(suggestionId)) {
        return reply('ID masukan tidak valid.', 400, cors);
    }
    const replyText = String(input.reply || input.message || '').trim().slice(0, 1000);
    if (replyText.length < 2) {
        return reply('Isi balasan minimal 2 karakter.', 400, cors);
    }

    const suggestion = await firebaseRest(env, `suggestion_box/${suggestionId}`).catch(() => null);
    if (!suggestion) return reply('Isi Kotak Masukan tidak ditemukan.', 404, cors);

    const now = Date.now();
    const replies = Array.isArray(suggestion.replies) ? suggestion.replies.slice(-19) : [];
    const entry = {
        by: String(sess.u || 'Pemilik'),
        role: 'pemilik',
        message: replyText,
        createdAt: now,
    };
    replies.push(entry);

    const updates = {
        [`suggestion_box/${suggestionId}/replies`]: replies,
        [`suggestion_box/${suggestionId}/repliedAt`]: now,
        [`suggestion_box/${suggestionId}/repliedBy`]: entry.by,
    };

    await firebaseRest(env, '', 'PATCH', updates);
    return jsonHttp({
        ok: true,
        suggestionId,
        replies,
        reply: entry,
    }, 200, cors);
}

async function findRenewTarget(env, targetType, mode, username) {
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.@-]{1,63}$/.test(cleanUser)) {
        throw new PayError('Username tidak valid.', 400);
    }
    if (targetType === 'role') {
        const users = await firebaseRest(env, 'users') || {};
        const entry = Object.entries(users).find(([, u]) => u && String(u.username || '').trim().toLowerCase() === cleanUser);
        if (!entry) throw new PayError('Akun website dengan username tersebut tidak ditemukan.', 404);
        const [uid, u] = entry;
        const targetRole = String(u.role || '').toLowerCase();
        if (targetRole === 'pemilik') {
            throw new PayError('Akun administrator tidak memerlukan perpanjangan.', 400);
        }
        if (['reseller_private', 'partner_private', 'reseller_public_v2', 'partner_public_v2', 'reseller'].includes(targetRole)) {
            throw new PayError('Role Private / Public V2 sudah tidak tersedia. Saat ini hanya mendukung Role Panel Server Publik.', 410);
        }
        return {
            targetType: 'role',
            mode: 'website',
            uid,
            username: u.username,
            role: u.role,
            phone: normalizePhoneDigits(u.phone),
            currentExpiredAt: saneTs(u.expiredAt),
        };
    }

    const panel = PANELS[mode];
    if (!panel) throw new PayError('Tipe panel tidak dikenal.', 400);
    const apiKey = env[panel.key];
    if (!apiKey) throw new PayError('Panel API key not configured in Worker', 500);
    const ptero = pteroClient(panel, apiKey);
    const res = await ptero(`/users?filter[username]=${encodeURIComponent(cleanUser)}&include=servers`);
    const match = (res?.data || []).find(u => String(u.attributes?.username || '').trim().toLowerCase() === cleanUser);
    if (!match) throw new PayError(`User "${cleanUser}" tidak ditemukan di panel ${mode}.`, 404);
    const pteroUserId = match.attributes.id;
    const domainKey = panel.host.replace(/\./g, '_');
    const expRec = await firebaseRest(env, `ptero_users_expired/${domainKey}/${pteroUserId}`).catch(() => null);
    const servers = (match.attributes?.relationships?.servers?.data || []).map(s => ({
        id: s.attributes.id,
        name: s.attributes.name || `Server #${s.attributes.id}`,
        ram: Number(s.attributes.limits?.memory ?? 0),
        disk: Number(s.attributes.limits?.disk ?? 0),
        cpu: Number(s.attributes.limits?.cpu ?? 0),
    }));
    const hasUnlimited = servers.some(s => s.ram === 0);
    const maxRam = hasUnlimited ? 0 : servers.reduce((m, s) => Math.max(m, s.ram), 0);
    return {
        targetType: 'panel',
        mode,
        pteroUserId,
        username: match.attributes.username,
        email: match.attributes.email || '',
        phone: extractPhoneFromEmail(match.attributes.email),
        servers,
        hasServers: servers.length > 0,
        maxRam,
        currentExpiredAt: saneTs(expRec?.expiredAt),
    };
}

async function handlePayment(pathname, request, env, cors) {
    const ok200 = (data) => new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...SEC_HEADERS, ...cors },
    });
    const payIp = request.headers.get('CF-Connecting-IP') || 'anon';
    const sensitivePayPaths = new Set([
        '/pay/portal-status', '/pay/portal-reset-password', '/pay/order-lookup',
        '/pay/support-create', '/pay/support-track', '/pay/voucher-check',
        '/pay/renew-check', '/pay/upgrade-check', '/pay/create', '/pay/renew-create', '/pay/upgrade-create',
    ]);
    if (request.method === 'POST' && sensitivePayPaths.has(pathname)) {
        if (!checkRateLimit('pay:' + pathname, payIp, 25, 600000)) {
            return reply('Terlalu banyak permintaan dari jaringan Anda. Tunggu beberapa menit lalu coba lagi.', 429, cors);
        }
    }

    try {
        // ---------- STATUS KONEKSI MERCHANT JAGOBAYAR ----------
        if (pathname === '/pay/me' && request.method === 'GET') {
            if (!getPayKey(env)) return reply('Payment key JagoBayar belum dikonfigurasi di Worker', 500, cors);
            const me = await payApi(env, '/me', undefined, 'GET');
            return ok200({
                project: me.project || null,
                mode: me.mode || (isSandboxMode(env) ? 'sandbox' : 'live'),
                merchant_name: me.merchant_name || me.name || '',
                qris_ready: Boolean(me.qris_ready),
                pay_method: me.pay_method || null,
                detector_status: me.detector_status || null,
                shopee_status: me.shopee_status || null,
                gopay_status: me.gopay_status || null,
                plan_active: me.plan_active !== false,
                plan_until: me.plan_until || null,
            });
        }

        // ---------- WEBHOOK JAGOBAYAR (HMAC-SHA256 X-Signature) ----------
        if (pathname === '/pay/webhook') {
            if (request.method !== 'POST') return reply('Method not allowed', 405, cors);
            const rawBody = await request.text();
            const webhookSecret = String(env.JAGOBAYAR_WEBHOOK_SECRET || '').trim();
            if (!webhookSecret) return reply('Webhook secret belum dikonfigurasi.', 503, cors);

            const sigHex = request.headers.get('X-Signature') || request.headers.get('x-signature') || '';
            const validSig = await verifyWebhookSignature(rawBody, sigHex, webhookSecret);
            if (!validSig) return reply('Invalid webhook signature', 401, cors);

            let payload;
            try { payload = JSON.parse(rawBody); } catch { return reply('Invalid JSON', 400, cors); }
            const event = String(payload?.event || request.headers.get('X-Webhook-Event') || '').trim();
            const data = payload?.data && typeof payload.data === 'object' ? payload.data : null;
            const orderId = String(data?.id || '').trim();
            if (event === 'test' || !orderId) {
                return ok200({ received: true, event: event || 'unknown' });
            }
            if (!ORDER_ID_RE.test(orderId)) return reply('ID order webhook tidak valid', 400, cors);

            const existing = await firebaseRest(env, `store_orders/${orderId}`).catch(() => null);
            if (existing) {
                const incomingStatus = payStatus(data) || event.replace(/^order\./, '') || existing.status;
                const curStatus = String(existing.status || '').toLowerCase();
                // Status akhir (paid / cancelled) tidak diturunkan lagi; order expired tetap bisa menjadi paid
                const keepExisting =
                    (PAID_STATUSES.includes(curStatus) && !PAID_STATUSES.includes(incomingStatus)) ||
                    ((curStatus === 'cancelled' || curStatus === 'cancel') && !PAID_STATUSES.includes(incomingStatus));
                const nextStatus = keepExisting ? curStatus : incomingStatus;
                const patch = {
                    status: nextStatus,
                    updatedAt: Date.now(),
                };
                if (data.receipt_url) patch.receipt_url = data.receipt_url;
                if (data.issuer) patch.issuer = data.issuer;
                if (data.paid_by) patch.paid_by = data.paid_by;
                if (data.transaction_id) patch.transaction_id = data.transaction_id;
                if (data.paid_at) patch.paid_at = data.paid_at;
                await firebaseRest(env, `store_orders/${orderId}`, 'PATCH', patch);
                if (!PAID_STATUSES.includes(curStatus) && PAID_STATUSES.includes(nextStatus)) {
                    await markVoucherUsedIfNeeded(env, orderId, existing);
                    await sendTelegramOwnerAlert(env,
                        `💰 <b>QRIS LUNAS (Webhook)</b>\n` +
                        `• Produk: <b>${escapeHtmlTg(existing.productName || '-')}</b>\n` +
                        `• Nominal: <b>${escapeHtmlTg(formatRpWorker(existing.total ?? existing.amount))}</b>\n` +
                        `• Invoice: <code>${escapeHtmlTg(existing.invoice || orderId)}</code>\n` +
                        `• Pembayar: ${escapeHtmlTg(data.paid_by || data.issuer || '-')}`
                    );
                }
            }
            return ok200({ received: true, event, orderId });
        }

        // ---------- DAFTAR VOUCHER PROMO PUBLIK ----------
        if (pathname === '/pay/promos' && request.method === 'GET') {
            const rawVouchers = (await firebaseRest(env, 'store_vouchers').catch(() => null)) || {};
            const now = Date.now();
            const list = Object.entries(rawVouchers)
                .map(([code, v]) => ({ code, ...(v || {}) }))
                .filter((v) => {
                    if (!v.code || v.active === false || !v.showInStore) return false;
                    if (v.expiresAt && Number(v.expiresAt) > 0 && now > Number(v.expiresAt)) return false;
                    const maxUses = parseInt(v.maxUses || 0, 10) || 0;
                    const usedCount = parseInt(v.usedCount || 0, 10) || 0;
                    if (maxUses > 0 && usedCount >= maxUses) return false;
                    return true;
                })
                .map((v) => ({
                    code: String(v.code).toUpperCase(),
                    type: v.type === 'fixed' ? 'fixed' : 'percent',
                    value: Number(v.value || 0),
                    minAmount: parseInt(v.minAmount || 0, 10) || 0,
                    maxDiscount: parseInt(v.maxDiscount || 0, 10) || 0,
                    appliesTo: String(v.appliesTo || 'all').toLowerCase(),
                    expiresAt: Number(v.expiresAt || 0) || null,
                    remainingUses: v.maxUses > 0 ? Math.max(0, Number(v.maxUses) - Number(v.usedCount || 0)) : null,
                }))
                .slice(0, 10);
            return ok200(list);
        }

        // ---------- AKTIVITAS ORDER TERBARU TERANONIMISASI (SOCIAL PROOF) ----------
        if (pathname === '/pay/recent-activity' && request.method === 'GET') {
            const rawOrders = (await firebaseRest(env, 'store_orders').catch(() => null)) || {};
            const list = Object.values(rawOrders)
                .filter((o) => {
                    if (!o || o.test) return false;
                    const st = String(o.status || '').toLowerCase();
                    if (!PAID_STATUSES.includes(st)) return false;
                    return Boolean(o.productName);
                })
                .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
                .slice(0, 6)
                .map((o) => ({
                    productName: String(o.productName || 'Produk').slice(0, 72),
                    orderType: String(o.orderType || 'new').toLowerCase(),
                    createdAt: Number(o.paid_at || o.createdAt || Date.now()),
                }));
            return ok200(list);
        }

        if (request.method !== 'POST') return reply('Method not allowed', 405, cors);

        // ---------- PUSAT BANTUAN & TIKET PELANGGAN ----------
        if (pathname === '/pay/ticket-create' || pathname === '/pay/ticket-status') {
            let tInput;
            try { tInput = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }

            if (pathname === '/pay/ticket-create') {
                const name = String(tInput.name || '').trim().slice(0, 60);
                const contact = String(tInput.contact || '').trim().slice(0, 64);
                const category = ['payment', 'server', 'account', 'other'].includes(String(tInput.category || '').toLowerCase())
                    ? String(tInput.category).toLowerCase()
                    : 'other';
                const invoice = String(tInput.invoice || '').trim().slice(0, 64);
                const subject = String(tInput.subject || '').trim().slice(0, 100);
                const message = String(tInput.message || '').trim().slice(0, 1200);
                if (!contact || contact.length < 4) return reply('Nomor WhatsApp / username Telegram wajib diisi.', 400, cors);
                if (!subject || !message) return reply('Subjek dan detail kendala wajib diisi.', 400, cors);

                const ticketId = generateReferenceId('TKT').slice(0, 16);
                const now = Date.now();
                const ticket = {
                    id: ticketId,
                    name: name || 'Pelanggan',
                    contact,
                    contactDigits: normalizePhoneDigits(contact),
                    category,
                    invoice,
                    subject,
                    message,
                    source: 'web',
                    status: 'open',
                    replies: [],
                    createdAt: now,
                    updatedAt: now,
                };
                await firebaseRest(env, `support_tickets/${ticketId}`, 'PUT', ticket);
                await sendTelegramOwnerAlert(env,
                    `🎫 <b>TIKET BANTUAN BARU (#${escapeHtmlTg(ticketId)})</b>\n` +
                    `• Kategori: <b>${escapeHtmlTg(category.toUpperCase())}</b>\n` +
                    `• Nama: ${escapeHtmlTg(ticket.name)} (${escapeHtmlTg(contact)})\n` +
                    (invoice ? `• Invoice: <code>${escapeHtmlTg(invoice)}</code>\n` : '') +
                    `• Subjek: <b>${escapeHtmlTg(subject)}</b>\n` +
                    `<blockquote>${escapeHtmlTg(message.slice(0, 400))}</blockquote>\n` +
                    `<i>Balas via Dashboard Website atau /admin di Bot Telegram.</i>`
                );
                return ok200({ ticketId, status: 'open', createdAt: now });
            }

            // /pay/ticket-status
            const ticketId = String(tInput.ticketId || '').trim().toUpperCase();
            const verifier = String(tInput.contact || tInput.verifier || '').trim();
            if (!/^TKT-[A-Z0-9-]{4,32}$/.test(ticketId)) return reply('Format ID Tiket tidak valid (contoh: TKT-...).', 400, cors);
            if (!verifier) return reply('Masukkan No. WA / kontak untuk verifikasi tiket.', 400, cors);
            const ticket = await firebaseRest(env, `support_tickets/${ticketId}`).catch(() => null);
            if (!ticket) return reply('Tiket bantuan tidak ditemukan.', 404, cors);
            const vDigits = normalizePhoneDigits(verifier);
            const tDigits = String(ticket.contactDigits || normalizePhoneDigits(ticket.contact) || '');
            const matchContact =
                verifier.toLowerCase() === String(ticket.contact || '').trim().toLowerCase() ||
                (vDigits.length >= 8 && tDigits && vDigits === tDigits);
            if (!matchContact) return reply('Kontak verifikasi tidak cocok dengan data tiket ini.', 403, cors);
            return ok200({
                id: ticket.id || ticketId,
                subject: ticket.subject,
                category: ticket.category,
                status: ticket.status || 'open',
                message: ticket.message,
                replies: Array.isArray(ticket.replies) ? ticket.replies : [],
                createdAt: ticket.createdAt,
                updatedAt: ticket.updatedAt,
            });
        }

        if (!getPayKey(env)) return reply('Payment key JagoBayar belum dikonfigurasi di Worker', 500, cors);

        let input;
        try { input = await request.json(); } catch { return reply('Invalid JSON', 400, cors); }

        // ---------- PORTAL PELANGGAN MANDIRI: CEK STATUS & LIST SERVER ----------
        if (pathname === '/pay/portal-status') {
            const targetType = String(input.targetType || 'panel').trim().toLowerCase() === 'role' ? 'role' : 'panel';
            const mode = targetType === 'role' ? 'website' : String(input.mode || 'public').trim().toLowerCase();
            const username = String(input.username || '').trim().toLowerCase();
            const verifier = String(input.verifier || '').trim();
            if (!verifier) {
                throw new PayError('Masukkan Nomor WhatsApp atau Nomor Invoice untuk verifikasi kepemilikan.', 400);
            }
            const portal = await inspectAndVerifyPortalOwner(env, targetType, mode, username, verifier);
            return ok200(portal);
        }

        // ---------- PORTAL PELANGGAN MANDIRI: RESET PASSWORD ----------
        if (pathname === '/pay/portal-reset-password') {
            const targetType = String(input.targetType || 'panel').trim().toLowerCase() === 'role' ? 'role' : 'panel';
            const mode = targetType === 'role' ? 'website' : String(input.mode || 'public').trim().toLowerCase();
            const username = String(input.username || '').trim().toLowerCase();
            const verifier = String(input.verifier || '').trim();
            const newPassword = String(input.newPassword || '');
            if (!verifier) {
                throw new PayError('Masukkan Nomor WhatsApp atau Nomor Invoice untuk verifikasi kepemilikan.', 400);
            }
            if (newPassword.length < 8 || newPassword.length > 72) {
                throw new PayError('Password baru harus minimal 8 karakter dan maksimal 72 karakter.', 400);
            }
            const res = await resetPortalAccountPassword(env, targetType, mode, username, verifier, newPassword);
            return ok200(res);
        }

        // ---------- CEK KODE VOUCHER / PROMO ----------
        if (pathname === '/pay/voucher-check') {
            const productId = String(input.productId || '').trim();
            const orderType = String(input.orderType || 'new').trim().toLowerCase();
            let baseAmount = parseInt(input.amount, 10) || 0;
            const settings = await getStoreSettings(env);
            if (productId && /^[A-Za-z0-9_-]{1,128}$/.test(productId)) {
                const product = await firebaseRest(env, `store_products/${productId}`).catch(() => null);
                if (product && parseInt(product.harga, 10) > 0 && !(baseAmount > 0 && orderType === 'upgrade')) {
                    let unitAmount = parseInt(product.harga, 10);
                    if (orderType === 'renew' && isRolePanelProduct(product)) {
                        const roleRenewMap = settings?.roleRenewPrices || await firebaseRest(env, 'store_settings/roleRenewPrices').catch(() => null);
                        const customMap = parseInt(roleRenewMap?.[productId], 10);
                        const customField = parseInt(product?.hargaPerpanjang ?? product?.renewPrice, 10);
                        if (Number.isFinite(customMap) && customMap > 0) unitAmount = customMap;
                        else if (Number.isFinite(customField) && customField > 0) unitAmount = customField;
                    }
                    baseAmount = resolveDurationPricing(unitAmount, input.durationMonths, settings?.multiMonthDiscounts).finalPrice;
                }
            }
            if (!(baseAmount > 0)) return reply('Nominal dasar pesanan tidak valid.', 400, cors);
            const vRes = await evaluateVoucher(env, input.code || input.voucherCode, { baseAmount, productId, orderType });
            if (!vRes) return reply('Masukkan kode voucher terlebih dahulu.', 400, cors);
            return ok200({ valid: true, ...vRes });
        }

        // ---------- SELF-SERVICE UPGRADE SPESIFIKASI SERVER ----------
        if (pathname === '/pay/upgrade-check') {
            const mode = String(input.mode || 'public').trim().toLowerCase();
            const username = String(input.username || '').trim().toLowerCase();
            const out = await getPanelUpgradeOptions(env, mode, username, input.serverId);
            return ok200(out);
        }

        if (pathname === '/pay/upgrade-create') {
            const mode = String(input.mode || 'public').trim().toLowerCase();
            const username = String(input.username || '').trim().toLowerCase();
            const serverId = parseInt(input.serverId, 10);
            const targetProductId = String(input.targetProductId || '').trim();
            if (!(serverId > 0) || !/^[A-Za-z0-9_-]{1,128}$/.test(targetProductId)) {
                return reply('Server atau paket upgrade tujuan tidak valid.', 400, cors);
            }
            const info = await getPanelUpgradeOptions(env, mode, username, serverId);
            const srv = info.servers.find(s => s.id === serverId);
            if (!srv) return reply('Server tidak ditemukan pada akun panel tersebut.', 404, cors);
            const opt = srv.upgradeOptions.find(o => o.productId === targetProductId);
            if (!opt) return reply('Paket upgrade tersebut tidak tersedia untuk kapasitas server saat ini.', 400, cors);

            const baseAmount = Number(opt.upgradePrice);
            if (!(baseAmount >= 1000)) return reply('Nominal upgrade tidak memenuhi batas minimal transaksi.', 400, cors);
            const voucher = input.voucherCode
                ? await evaluateVoucher(env, input.voucherCode, { baseAmount, productId: targetProductId, orderType: 'upgrade' })
                : null;
            const amount = voucher ? voucher.finalAmount : baseAmount;
            if (!(amount >= 1000)) return reply('Nominal upgrade tidak memenuhi batas minimal transaksi.', 400, cors);

            const sandbox = isSandboxMode(env);
            const referenceId = generateReferenceId('UPG');
            const payload = {
                amount,
                reference_id: referenceId,
                description: `Upgrade ${srv.name} -> ${opt.productName}`.slice(0, 120),
                customer_name: String(info.username || '').slice(0, 64),
                return_url: 'https://zeroixdarkmarket.web.id/store',
                metadata: { order_type: 'upgrade', mode, server_id: serverId, target_product_id: targetProductId, username: info.username },
            };
            const data = await payApi(env, '/orders', payload, 'POST', sandbox);
            const nexId = String(data.id || '');
            if (!ORDER_ID_RE.test(nexId)) throw new PayError('ID order gateway tidak valid.', 502);

            const chargeAmount = Number(data.total ?? data.amount ?? amount);
            const uniqueCode = Number(data.unique_code || 0);
            const isTestOrder = Boolean(data.test ?? sandbox);
            const invoice = String(data.reference_id || referenceId);
            const upgTag = `upgrade:${mode}:${serverId}:${targetProductId}`;
            const order = {
                orderType: 'upgrade',
                productId: targetProductId,
                productName: `Upgrade: ${srv.name} → ${opt.productName}`,
                baseAmount,
                discountAmount: voucher ? voucher.discount : 0,
                ...(voucher ? { voucherCode: voucher.code } : {}),
                amount: chargeAmount,
                total: chargeAmount,
                unique_code: uniqueCode,
                fee: uniqueCode,
                test: isTestOrder,
                invoice,
                status: payStatus(data) || 'pending',
                checkout_url: data.checkout_url || null,
                receipt_url: data.receipt_url || null,
                expiresAt: data.expires_at || null,
                createdAt: Date.now(),
                upgradeTarget: {
                    mode,
                    username: info.username,
                    pteroUserId: info.pteroUserId,
                    phone: info.phone || '',
                    serverId,
                    serverName: srv.name,
                    fromRam: srv.memory,
                    toRam: opt.ram,
                    toDisk: opt.disk,
                    toCpu: opt.cpu,
                    targetProductId,
                    targetProductName: opt.productName,
                },
                sig: await signOrder(env, nexId, targetProductId, chargeAmount, upgTag, isTestOrder),
            };
            await firebaseRest(env, `store_orders/${nexId}`, 'PUT', order);
            return ok200({
                orderType: 'upgrade',
                nexpay_transaction_id: nexId,
                id: nexId,
                invoice: order.invoice,
                productName: order.productName,
                durationMonths: dur.months,
                durationDays: dur.days,
                durationDiscount: dur.durationDiscount,
                durationDiscountPct: dur.discountPct,
                reminderStages,
                baseAmount,
                discountAmount: voucher ? voucher.discount : 0,
                voucherCode: voucher ? voucher.code : null,
                amount: chargeAmount,
                total: chargeAmount,
                unique_code: uniqueCode,
                test: isTestOrder,
                status: order.status,
                upgradeTarget: order.upgradeTarget,
                qr_string: data.qris_string || data.qr_string || '',
                qr_image: data.qr_image_url || data.qr_image || '',
                qr_image_url: data.qr_image_url || data.qr_image || '',
                checkout_url: order.checkout_url,
                receipt_url: order.receipt_url,
                expires_at: order.expiresAt,
            });
        }

        // ---------- CEK TARGET PERPANJANGAN ----------
        if (pathname === '/pay/renew-check') {
            const target = await findRenewTarget(env, String(input.targetType || 'panel'), 'public', input.username);
            const now = Date.now();
            return ok200({
                found: true,
                targetType: target.targetType,
                mode: target.mode,
                username: target.username,
                role: target.role || null,
                servers: target.servers || [],
                hasServers: Boolean(target.hasServers),
                maxRam: Number(target.maxRam || 0),
                currentExpiredAt: target.currentExpiredAt,
                isGracePeriod: !!(target.currentExpiredAt && target.currentExpiredAt <= now && target.currentExpiredAt + GRACE_MS > now),
            });
        }

        // ---------- BUAT TAGIHAN PERPANJANGAN ----------
        if (pathname === '/pay/renew-create') {
            const productId = String(input.productId || '');
            if (!/^[A-Za-z0-9_-]{1,128}$/.test(productId)) return reply('Produk tidak valid', 400, cors);
            const product = await firebaseRest(env, `store_products/${productId}`);
            const buyAmount = parseInt(product?.harga, 10);
            if (!product || !(buyAmount > 0)) return reply('Produk tidak ditemukan', 404, cors);

            if (isDeprecatedPanelProduct(product)) {
                return reply('Layanan Panel Private dan Public V2 sudah tidak tersedia. Saat ini hanya tersedia Panel Server Publik.', 410, cors);
            }
            const spec = jenisProduk(product);
            let unitAmount = buyAmount;
            const settings = await getStoreSettings(env);
            if (isRolePanelProduct(product)) {
                const roleRenewMap = settings?.roleRenewPrices || await firebaseRest(env, 'store_settings/roleRenewPrices').catch(() => null);
                const customMap = parseInt(roleRenewMap?.[productId], 10);
                const customField = parseInt(product?.hargaPerpanjang ?? product?.renewPrice, 10);
                if (Number.isFinite(customMap) && customMap > 0) {
                    unitAmount = customMap;
                } else if (Number.isFinite(customField) && customField > 0) {
                    unitAmount = customField;
                }
            }

            const dur = resolveDurationPricing(unitAmount, input.durationMonths, settings?.multiMonthDiscounts);
            const baseAmount = dur.finalPrice;
            const reminderStages = normalizeReminderStages(input.reminderStages, dur.months);

            const targetType = spec?.type === 'role' ? 'role' : 'panel';
            const mode = targetType === 'role' ? 'website' : (spec?.mode || 'public');
            const target = await findRenewTarget(env, targetType, mode, input.username);
            if (targetType === 'role') {
                const targetRole = String(target.role || '').toLowerCase();
                if (spec?.role && targetRole && spec.role !== targetRole) {
                    return reply(`Paket "${product.nama}" tidak cocok dengan role akun (${target.role}). Pilih paket perpanjangan yang sesuai.`, 400, cors);
                }
            } else if (target.hasServers) {
                const prodRam = parseInt(spec?.ram ?? 0, 10) || 0;
                if (target.maxRam === 0 && prodRam !== 0) {
                    return reply(`Server Anda berkapasitas Unlimited, sehingga wajib memperpanjang menggunakan paket Unlimited pada panel ${mode}.`, 400, cors);
                }
                if (target.maxRam > 0 && prodRam !== 0 && prodRam < target.maxRam) {
                    const needGb = Math.round(target.maxRam / 1024);
                    return reply(`Server Anda memakai kapasitas ${needGb} GB RAM. Pilih paket perpanjangan minimal ${needGb} GB pada panel ${mode}.`, 400, cors);
                }
            }

            const voucher = input.voucherCode
                ? await evaluateVoucher(env, input.voucherCode, { baseAmount, productId, orderType: 'renew' })
                : null;
            const amount = voucher ? voucher.finalAmount : baseAmount;

            const sandbox = isSandboxMode(env);
            const referenceId = generateReferenceId('RNW');
            const payload = {
                amount,
                reference_id: referenceId,
                description: `Perpanjang ${product.nama || productId} (${dur.months} Bln · ${target.username})`.slice(0, 120),
                customer_name: String(target.username || '').slice(0, 64),
                return_url: 'https://zeroixdarkmarket.web.id/store',
                metadata: { order_type: 'renew', product_id: productId, target_type: target.targetType, mode: target.mode, username: target.username, duration_months: dur.months },
            };
            const data = await payApi(env, '/orders', payload, 'POST', sandbox);
            const nexId = String(data.id || '');
            if (!ORDER_ID_RE.test(nexId)) throw new PayError('ID order gateway tidak valid.', 502);

            const chargeAmount = Number(data.total ?? data.amount ?? amount);
            const uniqueCode = Number(data.unique_code || 0);
            const isTestOrder = Boolean(data.test ?? sandbox);
            const invoice = String(data.reference_id || referenceId);
            const renewTag = `${target.targetType}:${target.mode}:${target.username}`;
            const order = {
                orderType: 'renew',
                productId,
                productName: dur.months > 1 ? `Perpanjang: ${product.nama || '-'} (${dur.months} Bulan)` : `Perpanjang: ${product.nama || '-'}`,
                unitAmount,
                durationMonths: dur.months,
                durationDays: dur.days,
                durationDiscount: dur.durationDiscount,
                durationDiscountPct: dur.discountPct,
                reminderStages,
                baseAmount,
                discountAmount: voucher ? voucher.discount : 0,
                ...(voucher ? { voucherCode: voucher.code } : {}),
                amount: chargeAmount,
                total: chargeAmount,
                unique_code: uniqueCode,
                fee: uniqueCode,
                test: isTestOrder,
                invoice,
                status: payStatus(data) || 'pending',
                checkout_url: data.checkout_url || null,
                receipt_url: data.receipt_url || null,
                expiresAt: data.expires_at || null,
                createdAt: Date.now(),
                renewTarget: {
                    targetType: target.targetType,
                    mode: target.mode,
                    username: target.username,
                    uid: target.uid || null,
                    pteroUserId: target.pteroUserId || null,
                    phone: target.phone || '',
                },
                sig: await signOrder(env, nexId, productId, chargeAmount, renewTag, isTestOrder),
            };
            await firebaseRest(env, `store_orders/${nexId}`, 'PUT', order);
            return ok200({
                orderType: 'renew',
                nexpay_transaction_id: nexId,
                id: nexId,
                invoice: order.invoice,
                productName: order.productName,
                durationMonths: dur.months,
                durationDays: dur.days,
                durationDiscount: dur.durationDiscount,
                durationDiscountPct: dur.discountPct,
                reminderStages,
                baseAmount,
                discountAmount: voucher ? voucher.discount : 0,
                voucherCode: voucher ? voucher.code : null,
                amount: chargeAmount,
                total: chargeAmount,
                unique_code: uniqueCode,
                test: isTestOrder,
                status: order.status,
                renewTarget: order.renewTarget,
                qr_string: data.qris_string || data.qr_string || '',
                qr_image: data.qr_image_url || data.qr_image || '',
                qr_image_url: data.qr_image_url || data.qr_image || '',
                checkout_url: order.checkout_url,
                receipt_url: order.receipt_url,
                expires_at: order.expiresAt,
            });
        }

        // ---------- LACAK PESANAN LINTAS PERANGKAT ----------
        if (pathname === '/pay/lookup') {
            const query = String(input.query || '').trim();
            const phone = normalizePhoneDigits(input.phone);
            if (!query) return reply('Masukkan Nomor Invoice atau ID Transaksi.', 400, cors);

            const orders = await firebaseRest(env, 'store_orders') || {};
            const entry = Object.entries(orders).find(([k, o]) =>
                o && (k === query || String(o.invoice || '').trim().toUpperCase() === query.toUpperCase())
            );
            if (!entry) return reply('Pesanan tidak ditemukan.', 404, cors);

            const [nexId, order] = entry;
            let status = order.status;
            let receiptUrl = order.receipt_url || null;
            if (status === 'pending' || status === 'expired') {
                const live = await payApi(env, `/orders/${encodeURIComponent(nexId)}`, undefined, 'GET', Boolean(order.test)).catch(() => null);
                const liveStatus = live ? payStatus(live) : '';
                if (live?.receipt_url) receiptUrl = live.receipt_url;
                if (liveStatus && liveStatus !== status) {
                    status = liveStatus;
                    const patch = { status, updatedAt: Date.now() };
                    if (live?.receipt_url) patch.receipt_url = live.receipt_url;
                    if (live?.issuer) patch.issuer = live.issuer;
                    if (live?.paid_by) patch.paid_by = live.paid_by;
                    if (live?.transaction_id) patch.transaction_id = live.transaction_id;
                    if (live?.paid_at) patch.paid_at = live.paid_at;
                    await firebaseRest(env, `store_orders/${nexId}`, 'PATCH', patch).catch(() => {});
                }
            }

            const prov = order.provision || null;
            const settings = await getStoreSettings(env);
            const instantUnlock = Boolean(settings?.instantUnlock);
            if (prov && prov.status === 'done') {
                let provPhone = normalizePhoneDigits(
                    prov.phone || order.phone || order.renewTarget?.phone || order.upgradeTarget?.phone
                );
                if (!provPhone && (order.orderType === 'renew' || order.orderType === 'upgrade')) {
                    const targetMeta = order.renewTarget || order.upgradeTarget;
                    if (targetMeta?.username) {
                        const tType = targetMeta.targetType === 'role' ? 'role' : 'panel';
                        const tMode = tType === 'role' ? 'website' : (targetMeta.mode || 'public');
                        const resolved = await findRenewTarget(env, tType, tMode, targetMeta.username).catch(() => null);
                        provPhone = normalizePhoneDigits(resolved?.phone);
                    }
                }
                if (!phone || !provPhone || phone !== provPhone) {
                    return reply('Nomor WhatsApp tidak cocok dengan data pesanan ini.', 403, cors);
                }
                return ok200({
                    nexpay_transaction_id: nexId,
                    id: nexId,
                    invoice: order.invoice,
                    productId: order.productId,
                    productName: order.productName,
                    amount: Number(order.total ?? order.amount),
                    total: Number(order.total ?? order.amount),
                    unique_code: Number(order.unique_code || 0),
                    test: Boolean(order.test),
                    receipt_url: receiptUrl,
                    status,
                    orderType: order.orderType || 'new',
                    renewTarget: order.renewTarget || null,
                    upgradeTarget: order.upgradeTarget || null,
                    autoUnlocked: instantUnlock,
                    createdAt: order.createdAt || null,
                    panel: prov,
                });
            }

            return ok200({
                nexpay_transaction_id: nexId,
                id: nexId,
                invoice: order.invoice,
                productId: order.productId,
                productName: order.productName,
                amount: Number(order.total ?? order.amount),
                total: Number(order.total ?? order.amount),
                unique_code: Number(order.unique_code || 0),
                test: Boolean(order.test),
                receipt_url: receiptUrl,
                checkout_url: order.checkout_url || null,
                status,
                orderType: order.orderType || 'new',
                renewTarget: order.renewTarget || null,
                upgradeTarget: order.upgradeTarget || null,
                autoUnlocked: instantUnlock,
                hasPrefill: Boolean(order.pendingData),
                createdAt: order.createdAt || null,
                expires_at: order.expiresAt || null,
                panel: null,
            });
        }

        // ---------- BUAT TAGIHAN ----------
        if (pathname === '/pay/create') {
            const productId = String(input.productId || '');
            if (!/^[A-Za-z0-9_-]{1,128}$/.test(productId)) return reply('Produk tidak valid', 400, cors);
            const product = await firebaseRest(env, `store_products/${productId}`);
            const unitAmount = parseInt(product?.harga, 10);
            if (!product || !(unitAmount > 0)) return reply('Produk tidak ditemukan', 404, cors);

            const settings = await getStoreSettings(env);
            if (isDeprecatedPanelProduct(product)) {
                return reply('Layanan Panel Private dan Public V2 sudah tidak tersedia. Saat ini hanya tersedia Panel Server Publik.', 410, cors);
            }
            const spec = jenisProduk(product);
            const dur = spec
                ? resolveDurationPricing(unitAmount, input.durationMonths, settings?.multiMonthDiscounts)
                : { months: 1, days: PANEL_DAYS, unitPrice: unitAmount, grossAmount: unitAmount, discountPct: 0, durationDiscount: 0, finalPrice: unitAmount };
            const baseAmount = dur.finalPrice;
            const reminderStages = normalizeReminderStages(input.reminderStages, dur.months);

            const voucher = input.voucherCode
                ? await evaluateVoucher(env, input.voucherCode, { baseAmount, productId, orderType: 'new' })
                : null;
            const amount = voucher ? voucher.finalAmount : baseAmount;
            // Validasi data panel & cek username + kapasitas node sebelum membuat tagihan QRIS
            let prefillClean = null;
            if (spec && input.prefill && typeof input.prefill === 'object') {
                prefillClean = validateProvisionFields(spec, input.prefill);
            }

            if (spec?.type === 'role' && prefillClean) {
                const users = await firebaseRest(env, 'users') || {};
                const dipakai = Object.values(users).some(u => String(u?.username || '').trim().toLowerCase() === prefillClean.username);
                if (dipakai) {
                    return reply(`Username "${prefillClean.username}" sudah digunakan oleh pengguna lain. Silakan pilih username lain sebelum lanjut ke pembayaran QRIS.`, 409, cors);
                }
            }

            const targetMode = getPanelModeForSpec(spec);
            if (targetMode) {
                const panel = PANELS[targetMode];
                const apiKey = panel && env[panel.key];
                const modeName = targetMode.replace('_', ' ').toUpperCase();
                if (!panel || !apiKey) {
                    return reply(`Maaf, server ${modeName} sedang tidak tersedia saat ini. Pembayaran belum dibuat — silakan pilih tipe panel lain atau hubungi Admin.`, 503, cors);
                }
                const ptero = pteroClient(panel, apiKey);
                let nodeStatus = { online: false, freePorts: 0 };
                let existingUsers = null;
                try {
                    const checks = [inspectPanelNodeStatus(panel, apiKey, DEPLOY.locationId, spec?.type === 'panel')];
                    if (spec?.type === 'panel' && prefillClean) {
                        checks.push(ptero(`/users?filter[username]=${encodeURIComponent(prefillClean.username)}`));
                    }
                    const [statusRes, userRes] = await Promise.race([
                        Promise.all(checks),
                        new Promise((_, rej) => setTimeout(() => rej(new Error('node_timeout')), 4500)),
                    ]);
                    nodeStatus = statusRes;
                    existingUsers = userRes;
                } catch (e) {
                    if (e instanceof PayError && e.status === 409) return reply(e.message, 409, cors);
                    return reply(`Maaf, server ${modeName} sedang maintenance / tidak dapat dihubungi saat ini. Pembayaran QRIS belum dibuat agar dana Anda aman — silakan hubungi Admin.`, 503, cors);
                }
                if (!nodeStatus?.online) {
                    return reply(`Maaf, node server ${modeName} sedang OFF / maintenance saat ini sehingga produk ini tidak dapat dibeli. Pembayaran QRIS belum dibuat.`, 503, cors);
                }
                if (spec?.type === 'panel' && nodeStatus.freePorts === 0) {
                    return reply(`Maaf, server ${modeName} saat ini sedang penuh dan semua slot server sudah terpakai. Pembayaran belum dibuat — silakan hubungi Admin.`, 503, cors);
                }
                if (spec?.type === 'panel' && prefillClean && existingUsers?.data?.some(u => String(u.attributes?.username || '').toLowerCase() === prefillClean.username)) {
                    return reply(`Username "${prefillClean.username}" sudah digunakan oleh pengguna lain. Silakan ganti ke username lain sebelum lanjut ke pembayaran QRIS.`, 409, cors);
                }
            }

            const sandbox = isSandboxMode(env);
            const referenceId = generateReferenceId('INV');
            const payload = {
                amount,
                reference_id: referenceId,
                description: `Pembelian ${product.nama || productId}`.slice(0, 120),
                return_url: 'https://zeroixdarkmarket.web.id/store',
                metadata: { order_type: 'new', product_id: productId },
            };
            if (prefillClean?.username) {
                payload.customer_name = String(prefillClean.username).slice(0, 64);
            }
            const data = await payApi(env, '/orders', payload, 'POST', sandbox);
            const nexId = String(data.id || '');
            if (!ORDER_ID_RE.test(nexId)) throw new PayError('ID order gateway tidak valid.', 502);

            const chargeAmount = Number(data.total ?? data.amount ?? amount);
            const uniqueCode = Number(data.unique_code || 0);
            const isTestOrder = Boolean(data.test ?? sandbox);
            const invoice = String(data.reference_id || referenceId);
            const order = {
                productId,
                productName: dur.months > 1 ? `${product.nama || '-'} (${dur.months} Bulan)` : (product.nama || '-'),
                unitAmount,
                durationMonths: dur.months,
                durationDays: dur.days,
                durationDiscount: dur.durationDiscount,
                durationDiscountPct: dur.discountPct,
                reminderStages,
                baseAmount,
                discountAmount: voucher ? voucher.discount : 0,
                ...(voucher ? { voucherCode: voucher.code } : {}),
                amount: chargeAmount,
                total: chargeAmount,
                unique_code: uniqueCode,
                fee: uniqueCode,
                test: isTestOrder,
                invoice,
                status: payStatus(data) || 'pending',
                checkout_url: data.checkout_url || null,
                receipt_url: data.receipt_url || null,
                expiresAt: data.expires_at || null,
                createdAt: Date.now(),
                sig: await signOrder(env, nexId, productId, chargeAmount, '', isTestOrder),
            };
            if (prefillClean) {
                order.pendingData = await encryptPendingInput(env, prefillClean);
            }
            await firebaseRest(env, `store_orders/${nexId}`, 'PUT', order);
            return ok200({
                nexpay_transaction_id: nexId,
                id: nexId,
                invoice: order.invoice,
                productName: order.productName,
                durationMonths: dur.months,
                durationDays: dur.days,
                durationDiscount: dur.durationDiscount,
                durationDiscountPct: dur.discountPct,
                reminderStages,
                baseAmount,
                discountAmount: voucher ? voucher.discount : 0,
                voucherCode: voucher ? voucher.code : null,
                amount: chargeAmount,
                total: chargeAmount,
                unique_code: uniqueCode,
                test: isTestOrder,
                status: order.status,
                hasPrefill: Boolean(prefillClean),
                qr_string: data.qris_string || data.qr_string || '',
                qr_image: data.qr_image_url || data.qr_image || '',
                qr_image_url: data.qr_image_url || data.qr_image || '',
                checkout_url: order.checkout_url,
                receipt_url: order.receipt_url,
                expires_at: order.expiresAt,
            });
        }

        // ---------- CEK STATUS / BATALKAN / SIMULASI SANDBOX / BUAT PANEL / PERPANJANG / UPGRADE ----------
        if (!['/pay/status', '/pay/cancel', '/pay/simulate', '/pay/provision', '/pay/renew-apply', '/pay/upgrade-apply'].includes(pathname)) return reply('Not found', 404, cors);
        const nexId = String(input.nexpay_transaction_id || input.order_id || input.id || '');
        if (!ORDER_ID_RE.test(nexId)) return reply('ID transaksi tidak valid', 400, cors);
        const order = await firebaseRest(env, `store_orders/${nexId}`);
        if (!order) return reply('Order tidak ditemukan', 404, cors);

        if (pathname === '/pay/renew-apply') {
            return ok200(await applyRenewalOrder(env, nexId, order));
        }

        if (pathname === '/pay/upgrade-apply') {
            return ok200(await applyUpgradeOrder(env, nexId, order));
        }

        if (pathname === '/pay/provision') {
            try {
                return ok200(await provisionPanel(env, nexId, order, input));
            } catch (provErr) {
                if (provErr instanceof PayError && [500, 502, 503].includes(provErr.status)) {
                    await sendTelegramOwnerAlert(env,
                        `🚨 <b>PROVISION GAGAL (SUDAH LUNAS)</b>\n` +
                        `• Invoice: <code>${escapeHtmlTg(order.invoice || nexId)}</code>\n` +
                        `• Produk: <b>${escapeHtmlTg(order.productName || '-')}</b>\n` +
                        `• Nominal: <b>${escapeHtmlTg(formatRpWorker(order.total ?? order.amount))}</b>\n` +
                        `• Penyebab: ${escapeHtmlTg(provErr.message)}`
                    );
                }
                throw provErr;
            }
        }

        const isTestOrder = Boolean(order.test);
        if (pathname === '/pay/simulate') {
            if (!isSandboxMode(env) || !isTestOrder) {
                return reply('Simulasi pembayaran hanya tersedia untuk order mode Sandbox.', 403, cors);
            }
            if (order.status !== 'pending') {
                return ok200({
                    nexpay_transaction_id: nexId,
                    id: nexId,
                    invoice: order.invoice,
                    status: order.status,
                    receipt_url: order.receipt_url || null,
                    checkout_url: order.checkout_url || null,
                    test: isTestOrder,
                });
            }
            const data = await payApi(env, `/orders/${encodeURIComponent(nexId)}/simulate`, {}, 'POST', true);
            const status = payStatus(data) || 'paid';
            const patch = { status, updatedAt: Date.now() };
            if (data.receipt_url) patch.receipt_url = data.receipt_url;
            if (data.issuer) patch.issuer = data.issuer;
            if (data.paid_by) patch.paid_by = data.paid_by;
            if (data.transaction_id) patch.transaction_id = data.transaction_id;
            if (data.paid_at) patch.paid_at = data.paid_at;
            await firebaseRest(env, `store_orders/${nexId}`, 'PATCH', patch);
            if (PAID_STATUSES.includes(status)) {
                await markVoucherUsedIfNeeded(env, nexId, order);
            }
            return ok200({
                nexpay_transaction_id: nexId,
                id: nexId,
                invoice: order.invoice,
                status,
                total: Number(data.total ?? order.total ?? order.amount),
                unique_code: Number(data.unique_code ?? order.unique_code ?? 0),
                receipt_url: data.receipt_url || order.receipt_url || null,
                checkout_url: data.checkout_url || order.checkout_url || null,
                test: isTestOrder,
            });
        }
        if (pathname === '/pay/cancel') {
            if (order.status !== 'pending') {
                return ok200({ nexpay_transaction_id: nexId, id: nexId, invoice: order.invoice, status: order.status });
            }
            const data = await payApi(env, `/orders/${encodeURIComponent(nexId)}/cancel`, {}, 'POST', isTestOrder);
            const status = payStatus(data) || 'cancelled';
            if (status !== order.status) {
                await firebaseRest(env, `store_orders/${nexId}`, 'PATCH', { status, updatedAt: Date.now() });
            }
            return ok200({ nexpay_transaction_id: nexId, id: nexId, invoice: order.invoice, status });
        }

        // /pay/status: JagoBayar memungkinkan order expired berubah menjadi paid bila ditandai manual oleh seller
        if (PAID_STATUSES.includes(order.status) || order.status === 'cancelled' || order.status === 'cancel') {
            const settings = await getStoreSettings(env);
            const instantUnlock = Boolean(settings?.instantUnlock);
            return ok200({
                nexpay_transaction_id: nexId,
                id: nexId,
                invoice: order.invoice,
                status: order.status,
                total: Number(order.total ?? order.amount),
                unique_code: Number(order.unique_code || 0),
                receipt_url: order.receipt_url || null,
                checkout_url: order.checkout_url || null,
                hasPrefill: Boolean(order.pendingData),
                orderType: order.orderType || 'new',
                instantUnlock,
                provisionStatus: order.provision?.status || null,
                ...(order.provision?.status === 'done' ? { panel: order.provision, autoUnlocked: instantUnlock } : {}),
                test: isTestOrder,
            });
        }

        const data = await payApi(env, `/orders/${encodeURIComponent(nexId)}`, undefined, 'GET', isTestOrder);
        const status = payStatus(data) || order.status;
        if (status !== order.status || (data.receipt_url && data.receipt_url !== order.receipt_url)) {
            const patch = { status, updatedAt: Date.now() };
            if (data.receipt_url) patch.receipt_url = data.receipt_url;
            if (data.issuer) patch.issuer = data.issuer;
            if (data.paid_by) patch.paid_by = data.paid_by;
            if (data.transaction_id) patch.transaction_id = data.transaction_id;
            if (data.paid_at) patch.paid_at = data.paid_at;
            await firebaseRest(env, `store_orders/${nexId}`, 'PATCH', patch);
            if (PAID_STATUSES.includes(status)) {
                await markVoucherUsedIfNeeded(env, nexId, order);
            }
        }
        const settings = await getStoreSettings(env);
        const instantUnlock = Boolean(settings?.instantUnlock);
        return ok200({
            nexpay_transaction_id: nexId,
            id: nexId,
            invoice: order.invoice,
            status,
            total: Number(data.total ?? order.total ?? order.amount),
            unique_code: Number(data.unique_code ?? order.unique_code ?? 0),
            receipt_url: data.receipt_url || order.receipt_url || null,
            checkout_url: data.checkout_url || order.checkout_url || null,
            hasPrefill: Boolean(order.pendingData),
            orderType: order.orderType || 'new',
            instantUnlock,
            provisionStatus: order.provision?.status || null,
            ...(order.provision?.status === 'done' ? { panel: order.provision, autoUnlocked: instantUnlock } : {}),
            test: isTestOrder,
        });
    } catch (error) {
        return reply(error.message, error.status || 502, cors);
    }
}

// ==========================================
// PESANAN OTOMATIS SETELAH LUNAS
//   Jenis produk ditentukan jenisProduk(): panel Pterodactyl (user + server) atau akun login website.
//   Author = "admin", masa aktif PANEL_DAYS hari. Untuk panel ditulis ke ptero_users_expired
//   (Auto-Sweeper yang mengurus suspend/hapus), untuk akun website ke users/{id}/expiredAt.
// ==========================================
const PANEL_DAYS = 30;
const ALLOWED_DURATION_MONTHS = new Set([1, 2, 3, 6]);
const DEFAULT_MULTI_MONTH_DISCOUNTS = { 1: 0, 2: 5, 3: 10, 6: 15 };
const VALID_REMINDER_STAGES = new Set(['h14', 'h7', 'h3', 'h1', 'monthly']);

function normalizeMultiMonthDiscounts(raw) {
    const out = { ...DEFAULT_MULTI_MONTH_DISCOUNTS };
    if (raw && typeof raw === 'object') {
        for (const m of [2, 3, 6]) {
            const val = raw[m] ?? raw[String(m)];
            if (val !== undefined && val !== null && val !== '') {
                const n = parseInt(val, 10);
                if (Number.isFinite(n)) out[m] = Math.min(50, Math.max(0, n));
            }
        }
    }
    return out;
}

function resolveDurationPricing(unitPrice, rawMonths, rawDiscounts) {
    const mNum = parseInt(rawMonths, 10);
    const months = ALLOWED_DURATION_MONTHS.has(mNum) ? mNum : 1;
    const days = PANEL_DAYS * months;
    const cleanUnit = Math.max(0, parseInt(unitPrice, 10) || 0);
    const grossAmount = cleanUnit * months;
    const discounts = normalizeMultiMonthDiscounts(rawDiscounts);
    const discountPct = months === 1 ? 0 : (discounts[months] || 0);
    const durationDiscount = Math.round((grossAmount * discountPct) / 100);
    const finalPrice = grossAmount > 0 ? Math.max(1000, grossAmount - durationDiscount) : 0;
    return { months, days, unitPrice: cleanUnit, grossAmount, discountPct, durationDiscount, finalPrice };
}

function normalizeReminderStages(rawStages, months = 1) {
    const m = ALLOWED_DURATION_MONTHS.has(Number(months)) ? Number(months) : 1;
    if (Array.isArray(rawStages)) {
        const cleaned = [...new Set(rawStages.map(s => String(s || '').trim().toLowerCase()).filter(s => VALID_REMINDER_STAGES.has(s)))];
        if (cleaned.length) return cleaned;
    }
    return m >= 2 ? ['h14', 'h7', 'h3', 'h1', 'monthly'] : ['h3', 'h1'];
}

function getOrderDurationMeta(order) {
    const mNum = parseInt(order?.durationMonths, 10);
    const months = ALLOWED_DURATION_MONTHS.has(mNum) ? mNum : 1;
    const days = parseInt(order?.durationDays, 10) || (PANEL_DAYS * months);
    const reminderStages = normalizeReminderStages(order?.reminderStages, months);
    return { months, days, reminderStages };
}
const PANEL_AUTHOR = 'admin';
const DEPLOY = { locationId: 1, nestId: 5 }; // sama dengan GlobalConfig.getDefaultDeploy()
const NODE_STARTUP = "if [[ -d .git ]] && [[ {{AUTO_UPDATE}} == \"1\" ]]; then git pull; fi; if [[ ! -z ${NODE_PACKAGES} ]]; then /usr/local/bin/npm install ${NODE_PACKAGES}; fi; if [[ ! -z ${UNNODE_PACKAGES} ]]; then /usr/local/bin/npm uninstall ${UNNODE_PACKAGES}; fi; if [ -f /home/container/package.json ]; then /usr/local/bin/npm install; fi; if [[ ! -z ${CUSTOM_ENVIRONMENT_VARIABLES} ]]; then vars=$(echo ${CUSTOM_ENVIRONMENT_VARIABLES} | tr \";\" \"\\n\"); for line in $vars; do export $line; done fi; /usr/local/bin/${CMD_RUN};";
const PYTHON_STARTUP = "if [[ -d .git ]] && [[ \"{{AUTO_UPDATE}}\" == \"1\" ]]; then git pull; fi; if [[ ! -z \"{{PY_PACKAGES}}\" ]]; then pip install -U --prefix .local {{PY_PACKAGES}}; fi; if [[ -f /home/container/${REQUIREMENTS_FILE} ]]; then pip install -U --prefix .local -r ${REQUIREMENTS_FILE}; fi; /usr/local/bin/python /home/container/{{PY_FILE}}";
const RUST_STARTUP = "./RustDedicated -batchmode +server.port {{SERVER_PORT}} +server.identity \"rust\" +rcon.port {{RCON_PORT}} +rcon.web true +server.hostname \"{{HOSTNAME}}\" +server.level \"{{LEVEL}}\" +server.description \"{{DESCRIPTION}}\" +server.url \"{{SERVER_URL}}\" +server.headerimage \"{{SERVER_IMG}}\" +server.maxplayers {{MAX_PLAYERS}} +rcon.password \"{{RCON_PASS}}\" +server.saveinterval {{SAVEINTERVAL}} {{ADDITIONAL_ARGS}}";
const EGG_PROFILES = {
    14: {
        isPython: false,
        isRust: true,
        nestId: 4,
        eggId: 14,
        image: 'ghcr.io/pterodactyl/games:rust',
        startup: RUST_STARTUP,
        environment: {
            HOSTNAME: 'A Rust Server',
            LEVEL: 'Procedural Map',
            DESCRIPTION: 'Powered by Pterodactyl',
            SERVER_URL: '',
            SERVER_IMG: '',
            SERVER_LOGO: '',
            WORLD_SIZE: '3000',
            WORLD_SEED: '',
            MAX_PLAYERS: '40',
            RCON_PORT: '28016',
            RCON_PASS: 'CHANGEME',
            SAVEINTERVAL: '60',
            APP_PORT: '28017',
            ADDITIONAL_ARGS: '',
        },
    },
    15: {
        isPython: false,
        isRust: false,
        nestId: 5,
        eggId: 15,
        image: 'ghcr.io/parkervcp/yolks:nodejs_20',
        startup: NODE_STARTUP,
        environment: { INST: 'npm', USER_UPLOAD: '0', AUTO_UPDATE: '0', CMD_RUN: 'npm start' },
    },
    18: {
        isPython: true,
        isRust: false,
        nestId: 6,
        eggId: 18,
        image: 'ghcr.io/ptero-eggs/yolks:python_3.13',
        startup: PYTHON_STARTUP,
        environment: { USER_UPLOAD: '0', AUTO_UPDATE: '0', PY_FILE: 'app.py', REQUIREMENTS_FILE: 'requirements.txt', PY_PACKAGES: '' },
    },
};
EGG_PROFILES[20] = EGG_PROFILES[18]; // alias kompatibilitas untuk klien lama
const PROVISION_LOCK_MS = 3 * 60 * 1000; // kunci "processing" dianggap macet setelah 3 menit
const WEB_LOGIN_URL = 'https://zeroixdarkmarket.web.id/login';

async function resolveWorkerEggConfig(ptero, requestedEggId) {
    const reqId = parseInt(requestedEggId, 10) || 15;
    const fallback = EGG_PROFILES[reqId] || EGG_PROFILES[15];
    let resolvedNestId = fallback.nestId;
    let resolvedEggId = fallback.eggId;
    let matchedCandidate = null;

    try {
        const firstNests = await ptero('/nests?include=eggs&per_page=100');
        const nestPages = [...(firstNests?.data || [])];
        const totalPages = Number(firstNests?.meta?.pagination?.total_pages || 1);
        for (let page = 2; page <= totalPages; page++) {
            const nextNests = await ptero(`/nests?include=eggs&per_page=100&page=${page}`);
            if (Array.isArray(nextNests?.data)) nestPages.push(...nextNests.data);
        }

        const candidates = [];
        for (const n of nestPages) {
            const nId = parseInt(n.attributes?.id, 10);
            const nName = String(n.attributes?.name || '');
            for (const e of n.relationships?.eggs?.data || []) {
                candidates.push({
                    nestId: nId,
                    nestName: nName,
                    eggId: parseInt(e.attributes?.id, 10),
                    eggName: String(e.attributes?.name || ''),
                });
            }
        }
        const match = fallback.isRust
            ? (candidates.find((c) => c.eggId === reqId && c.nestId === fallback.nestId)
                || candidates.find((c) => c.eggId === reqId)
                || candidates.find((c) => /\brust\b/i.test(`${c.eggName} ${c.nestName}`)))
            : fallback.isPython
                ? (candidates.find((c) => (c.eggId === 18 || c.eggId === reqId) && /python|phyton/i.test(`${c.eggName} ${c.nestName}`))
                    || candidates.find((c) => /python|phyton/i.test(c.eggName))
                    || candidates.find((c) => /python|phyton/i.test(c.nestName))
                    || candidates.find((c) => c.eggId === 18 || c.eggId === reqId))
                : (candidates.find((c) => c.eggId === reqId && c.nestId === fallback.nestId)
                    || candidates.find((c) => c.eggId === reqId)
                    || candidates.find((c) => /node|bot|js|wa|tele/i.test(c.eggName)));
        if (match) {
            resolvedNestId = match.nestId;
            resolvedEggId = match.eggId;
            matchedCandidate = match;
        }
    } catch {}

    try {
        const egg = await ptero(`/nests/${resolvedNestId}/eggs/${resolvedEggId}?include=variables`);
        const eggAttr = egg?.attributes || {};
        const eggMetaText = `${matchedCandidate?.eggName || ''} ${matchedCandidate?.nestName || ''} ${eggAttr.name || ''}`;
        const resolvedIsRust = fallback.isRust || resolvedEggId === 14 || /\brust\b/i.test(eggMetaText);
        const resolvedIsPython = !resolvedIsRust && (matchedCandidate ? /python|phyton/i.test(eggMetaText) : fallback.isPython);
        const resolvedIsNode = !resolvedIsRust && !resolvedIsPython && (matchedCandidate
            ? /node|bot|js|wa|tele/i.test(eggMetaText)
            : (reqId === 15));

        const preset = {};
        if (resolvedIsPython) {
            Object.assign(preset, {
                PY_FILE: 'app.py',
                REQUIREMENTS_FILE: 'requirements.txt',
                PY_PACKAGES: '',
                USER_UPLOAD: '0',
                AUTO_UPDATE: '0',
            });
        } else if (resolvedIsNode) {
            Object.assign(preset, {
                MAIN_FILE: 'index.js',
                CMD_RUN: 'npm start',
                INST: 'npm',
                USER_UPLOAD: '0',
                AUTO_UPDATE: '0',
            });
        }

        const environment = {};
        for (const v of eggAttr.relationships?.variables?.data || []) {
            const a = v.attributes || {};
            const key = a.env_variable;
            if (!key) continue;
            if (Object.prototype.hasOwnProperty.call(preset, key)) environment[key] = preset[key];
            else if (String(a.rules || '').includes('required')) {
                environment[key] = (a.default_value !== undefined && a.default_value !== null && a.default_value !== '') ? String(a.default_value) : 'default';
            } else if (a.default_value !== undefined && a.default_value !== null && a.default_value !== '') {
                environment[key] = String(a.default_value);
            }
        }
        const dockerValues = Object.values(eggAttr.docker_images || {}).filter(Boolean);
        let dockerImage = eggAttr.docker_image || dockerValues[0] || fallback.image;
        if (resolvedIsNode && dockerValues.includes('ghcr.io/parkervcp/yolks:nodejs_20')) {
            dockerImage = 'ghcr.io/parkervcp/yolks:nodejs_20';
        }
        return {
            nestId: resolvedNestId,
            eggId: resolvedEggId,
            dockerImage,
            startup: eggAttr.startup || fallback.startup,
            environment: Object.keys(environment).length ? environment : fallback.environment,
        };
    } catch {
        return { ...fallback, dockerImage: fallback.dockerImage || fallback.image };
    }
}

async function applyRenewalOrder(env, nexId, order) {
    if (order.orderType !== 'renew' || !order.renewTarget) {
        throw new PayError('Order ini bukan order perpanjangan.', 400);
    }
    const rt = order.renewTarget;
    const renewTag = `${rt.targetType}:${rt.mode}:${rt.username}`;
    const isTestOrder = Boolean(order.test);
    const expectedTotal = Number(order.total ?? order.amount);
    if (!order.sig || order.sig !== await signOrder(env, nexId, order.productId, expectedTotal, renewTag, isTestOrder)) {
        throw new PayError('Order perpanjangan tidak valid.', 403);
    }

    const pay = await payApi(env, `/orders/${encodeURIComponent(nexId)}`, undefined, 'GET', isTestOrder);
    if (!PAID_STATUSES.includes(payStatus(pay)) || Number(pay.total ?? pay.amount) !== expectedTotal) {
        throw new PayError('Pembayaran belum terverifikasi lunas.', 402);
    }
    const receiptUrl = pay.receipt_url || order.receipt_url || null;

    await claimProvision(env, nexId);
    const now = Date.now();
    const { months: durationMonths, days: durationDays, reminderStages } = getOrderDurationMeta(order);
    const addMs = durationDays * 24 * 60 * 60 * 1000;

    try {
        if (rt.targetType === 'role') {
            const target = await findRenewTarget(env, 'role', 'website', rt.username);
            const base = target.currentExpiredAt > now ? target.currentExpiredAt : now;
            const newExpiredAt = base + addMs;
            const result = {
                kind: 'renew_role',
                username: target.username,
                role: target.role,
                phone: target.phone || rt.phone || '',
                loginUrl: WEB_LOGIN_URL,
                receiptUrl,
                createdAt: now,
                expiredAt: newExpiredAt,
                durationMonths,
                durationDays,
                reminderStages,
            };
            const pesan = `Toko: perpanjangan lisensi website ${target.username} (+${durationDays} hari) lunas, invoice ${order.invoice}. Expired baru ${tanggalWIB(newExpiredAt)}.`;
            const patch = {
                [`users/${target.uid}/expiredAt`]: newExpiredAt,
                [`users/${target.uid}/expiredStatus`]: 'active',
                [`users/${target.uid}/expiredNote`]: `Perpanjangan otomatis ${durationDays} Hari via QRIS (${order.invoice}).`,
                [`users/${target.uid}/reminderStages`]: reminderStages,
                [`users/${target.uid}/expiredUpdatedAt`]: now,
                [`users/${target.uid}/expiredUpdatedBy`]: 'Sistem',
                [`store_orders/${nexId}/provision`]: { status: 'done', ...result },
                [`store_orders/${nexId}/status`]: payStatus(pay),
                [`activity_logs/store_${now}`]: { uid: 'system', username: 'Toko Otomatis', role: 'system', action: pesan, timestamp: now },
                [`notifikasi/${now}_toko`]: { tipe: 'toko', pesan, maker: PANEL_AUTHOR, timestamp: now },
            };
            if (receiptUrl) patch[`store_orders/${nexId}/receipt_url`] = receiptUrl;
            if (pay.issuer) patch[`store_orders/${nexId}/issuer`] = pay.issuer;
            if (pay.paid_by) patch[`store_orders/${nexId}/paid_by`] = pay.paid_by;
            if (pay.transaction_id) patch[`store_orders/${nexId}/transaction_id`] = pay.transaction_id;
            if (pay.paid_at) patch[`store_orders/${nexId}/paid_at`] = pay.paid_at;
            await firebaseRest(env, '', 'PATCH', patch);
            await markVoucherUsedIfNeeded(env, nexId, order);
            await sendTelegramOwnerAlert(env,
                `🔄 <b>PERPANJANGAN ROLE WEB</b>\n` +
                `• Username: <code>${escapeHtmlTg(target.username)}</code> (${escapeHtmlTg(target.role || '-')})\n` +
                `• Nominal: <b>${escapeHtmlTg(formatRpWorker(order.total ?? order.amount))}</b>\n` +
                `• Expired Baru: ${escapeHtmlTg(tanggalWIB(newExpiredAt))}\n` +
                `• Invoice: <code>${escapeHtmlTg(order.invoice)}</code>`
            );
            return { ...result, productName: order.productName, invoice: order.invoice, autoUnlocked: true };
        }

        const panel = PANELS[rt.mode];
        const apiKey = panel && env[panel.key];
        if (!panel || !apiKey) throw new PayError('Panel tidak tersedia.', 500);
        const ptero = pteroClient(panel, apiKey);
        const target = await findRenewTarget(env, 'panel', rt.mode, rt.username);
        const base = target.currentExpiredAt > now ? target.currentExpiredAt : now;
        const newExpiredAt = base + addMs;
        const domainKey = panel.host.replace(/\./g, '_');

        const userDetail = await ptero(`/users/${target.pteroUserId}?include=servers`);
        const servers = userDetail?.attributes?.relationships?.servers?.data || [];
        const updates = {
            [`ptero_users_expired/${domainKey}/${target.pteroUserId}`]: {
                expiredAt: newExpiredAt,
                username: target.username,
                maker: PANEL_AUTHOR,
                reminderStages,
                expiredUpdatedAt: now,
            },
            [`ptero_sweeper_state/${domainKey}/users/${target.pteroUserId}`]: null,
        };
        for (const s of servers) {
            const sid = s.attributes?.id;
            if (!sid) continue;
            await ptero(`/servers/${sid}/unsuspend`, 'POST').catch(() => {});
            updates[`ptero_servers_expired/${domainKey}/${sid}`] = {
                expiredAt: newExpiredAt,
                serverName: s.attributes.name || '',
                maker: PANEL_AUTHOR,
                reminderStages,
                expiredUpdatedAt: now,
            };
            updates[`ptero_sweeper_state/${domainKey}/servers/${sid}`] = null;
        }

        const result = {
            kind: 'renew_panel',
            username: target.username,
            mode: rt.mode,
            phone: target.phone || rt.phone || '',
            panelUrl: `https://${panel.host}`,
            serversCount: servers.length,
            receiptUrl,
            createdAt: now,
            expiredAt: newExpiredAt,
            durationMonths,
            durationDays,
            reminderStages,
        };
        const pesan = `[${rt.mode}] Toko: perpanjangan panel ${target.username} (+${durationDays} hari, ${servers.length} server dipulihkan) lunas, invoice ${order.invoice}. Expired baru ${tanggalWIB(newExpiredAt)}.`;
        updates[`store_orders/${nexId}/provision`] = { status: 'done', ...result };
        updates[`store_orders/${nexId}/status`] = payStatus(pay);
        if (receiptUrl) updates[`store_orders/${nexId}/receipt_url`] = receiptUrl;
        if (pay.issuer) updates[`store_orders/${nexId}/issuer`] = pay.issuer;
        if (pay.paid_by) updates[`store_orders/${nexId}/paid_by`] = pay.paid_by;
        if (pay.transaction_id) updates[`store_orders/${nexId}/transaction_id`] = pay.transaction_id;
        if (pay.paid_at) updates[`store_orders/${nexId}/paid_at`] = pay.paid_at;
        updates[`activity_logs/store_${now}`] = { uid: 'system', username: 'Toko Otomatis', role: 'system', action: pesan, timestamp: now };
        updates[`notifikasi/${now}_toko`] = { tipe: 'toko', pesan, maker: PANEL_AUTHOR, timestamp: now };

        await firebaseRest(env, '', 'PATCH', updates);
        await markVoucherUsedIfNeeded(env, nexId, order);
        await sendTelegramOwnerAlert(env,
            `🔄 <b>PERPANJANGAN PANEL OTOMATIS</b>\n` +
            `• Mode: <b>${escapeHtmlTg(rt.mode.toUpperCase())}</b>\n` +
            `• Username: <code>${escapeHtmlTg(target.username)}</code>\n` +
            `• Server dipulihkan: ${servers.length}\n` +
            `• Nominal: <b>${escapeHtmlTg(formatRpWorker(order.total ?? order.amount))}</b>\n` +
            `• Expired Baru: ${escapeHtmlTg(tanggalWIB(newExpiredAt))}\n` +
            `• Invoice: <code>${escapeHtmlTg(order.invoice)}</code>`
        );
        return { ...result, productName: order.productName, invoice: order.invoice, autoUnlocked: true };
    } catch (error) {
        await firebaseRest(env, `store_orders/${nexId}/provision`, 'DELETE').catch(() => {});
        throw error;
    }
}

// ==========================================
// PORTAL PELANGGAN MANDIRI & SELF-SERVICE UPGRADE (Opsi 1 & Opsi 2)
// ==========================================
function matchEmailWithVerifier(rawEmail, verifierRaw, verifierDigits) {
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!email) return false;
    if (verifierRaw && email === verifierRaw.toLowerCase()) return true;
    const localPart = email.split('@')[0] || '';
    const baseLocal = localPart.split('+')[0] || '';
    const localDigits = normalizePhoneDigits(baseLocal);
    return Boolean(verifierDigits && verifierDigits.length >= 9 && localDigits && localDigits === verifierDigits);
}

async function inspectAndVerifyPortalOwner(env, targetType, mode, username, verifier) {
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.@-]{1,63}$/.test(cleanUser)) {
        throw new PayError('Username tidak valid.', 400);
    }
    const verifierRaw = String(verifier || '').trim();
    const verifierUpper = verifierRaw.toUpperCase();
    const verifierDigits = normalizePhoneDigits(verifierRaw);
    const now = Date.now();

    const ordersMap = (await firebaseRest(env, 'store_orders').catch(() => null)) || {};
    const relatedOrders = [];
    let matchedByOrder = false;

    for (const [oid, ord] of Object.entries(ordersMap)) {
        if (!ord) continue;
        const prov = ord.provision || {};
        const matchesUser =
            String(prov.username || '').trim().toLowerCase() === cleanUser ||
            String(ord.renewTarget?.username || '').trim().toLowerCase() === cleanUser ||
            String(ord.upgradeTarget?.username || '').trim().toLowerCase() === cleanUser;
        if (!matchesUser) continue;

        const isPaid = PAID_STATUSES.includes(String(ord.status || '').toLowerCase());
        if (isPaid) {
            const ordInv = String(ord.invoice || '').trim().toUpperCase();
            const ordPhone = normalizePhoneDigits(prov.phone);
            if (oid.toUpperCase() === verifierUpper || (ordInv && ordInv === verifierUpper) || (verifierDigits.length >= 9 && ordPhone && ordPhone === verifierDigits)) {
                matchedByOrder = true;
            }
        }
        relatedOrders.push({
            invoice: ord.invoice || oid,
            productName: ord.productName || '-',
            orderType: ord.orderType || 'new',
            amount: Number(ord.total ?? ord.amount ?? 0),
            status: ord.status || '-',
            createdAt: ord.createdAt || null,
        });
    }
    relatedOrders.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

    if (targetType === 'role') {
        const users = (await firebaseRest(env, 'users').catch(() => null)) || {};
        const entry = Object.entries(users).find(([, u]) => u && String(u.username || '').trim().toLowerCase() === cleanUser);
        if (!entry) throw new PayError('Akun website dengan username tersebut tidak ditemukan.', 404);
        const [uid, u] = entry;
        if (String(u.role || '').toLowerCase() === 'pemilik') {
            throw new PayError('Akun administrator tidak dikelola via portal pelanggan.', 403);
        }
        const userPhone = normalizePhoneDigits(u.phone);
        const phoneMatched = Boolean(verifierDigits.length >= 9 && userPhone && userPhone === verifierDigits);
        if (!matchedByOrder && !phoneMatched) {
            throw new PayError('Verifikasi gagal. Pastikan No. WhatsApp atau Nomor Invoice sesuai dengan data akun tersebut.', 403);
        }
        const expiredAt = saneTs(u.expiredAt);
        const isExpired = Boolean(expiredAt && now >= expiredAt);
        const isGracePeriod = Boolean(expiredAt && now >= expiredAt && now < expiredAt + GRACE_MS);
        return {
            verified: true,
            targetType: 'role',
            mode: 'website',
            uid,
            username: u.username,
            role: u.role,
            loginUrl: WEB_LOGIN_URL,
            expiredAt,
            isExpired,
            isGracePeriod,
            graceEndsAt: expiredAt ? expiredAt + GRACE_MS : 0,
            servers: [],
            recentOrders: relatedOrders.slice(0, 5),
        };
    }

    const panel = PANELS[mode];
    if (!panel) throw new PayError('Mode panel tidak dikenal.', 400);
    const apiKey = env[panel.key];
    if (!apiKey) throw new PayError('Panel API key not configured in Worker', 500);
    const ptero = pteroClient(panel, apiKey);
    const res = await ptero(`/users?filter[username]=${encodeURIComponent(cleanUser)}&include=servers`);
    const match = (res?.data || []).find(u => String(u.attributes?.username || '').trim().toLowerCase() === cleanUser);
    if (!match) throw new PayError(`User "${cleanUser}" tidak ditemukan di panel ${mode}.`, 404);

    const pteroUserId = match.attributes.id;
    const emailMatched = matchEmailWithVerifier(match.attributes.email, verifierRaw, verifierDigits);
    if (!matchedByOrder && !emailMatched) {
        throw new PayError('Verifikasi gagal. Pastikan No. WhatsApp (atau Invoice pembelian) cocok dengan pemilik panel.', 403);
    }

    const domainKey = panel.host.replace(/\./g, '_');
    const expRec = await firebaseRest(env, `ptero_users_expired/${domainKey}/${pteroUserId}`).catch(() => null);
    const expiredAt = saneTs(expRec?.expiredAt);
    const isExpired = Boolean(expiredAt && now >= expiredAt);
    const isGracePeriod = Boolean(expiredAt && now >= expiredAt && now < expiredAt + GRACE_MS);
    const servers = (match.attributes?.relationships?.servers?.data || []).map(s => ({
        id: s.attributes.id,
        name: s.attributes.name || `Server #${s.attributes.id}`,
        suspended: Boolean(s.attributes.suspended),
        memory: Number(s.attributes.limits?.memory ?? 0),
        disk: Number(s.attributes.limits?.disk ?? 0),
        cpu: Number(s.attributes.limits?.cpu ?? 0),
    }));

    return {
        verified: true,
        targetType: 'panel',
        mode,
        pteroUserId,
        username: match.attributes.username,
        panelUrl: `https://${panel.host}`,
        expiredAt,
        isExpired,
        isGracePeriod,
        graceEndsAt: expiredAt ? expiredAt + GRACE_MS : 0,
        servers,
        recentOrders: relatedOrders.slice(0, 5),
    };
}

async function resetPortalAccountPassword(env, targetType, mode, username, verifier, newPassword) {
    const portal = await inspectAndVerifyPortalOwner(env, targetType, mode, username, verifier);
    const now = Date.now();

    if (portal.targetType === 'role') {
        const hashedPassword = await hashPassword(newPassword);
        await firebaseRest(env, '', 'PATCH', {
            [`users/${portal.uid}/password`]: hashedPassword,
            [`users/${portal.uid}/passwordChangedAt`]: now,
            [`users/${portal.uid}/updatedAt`]: now,
            [`activity_logs/portal_pwd_${now}`]: {
                uid: portal.uid,
                username: portal.username,
                role: portal.role || 'portal',
                action: `Portal Mandiri: kata sandi akun website "${portal.username}" diperbarui.`,
                timestamp: now,
            },
        });
        await sendTelegramOwnerAlert(env,
            `🔐 <b>RESET PASSWORD PORTAL</b>\n` +
            `• Tipe: Akun Website (<code>${escapeHtmlTg(portal.role || '-')}</code>)\n` +
            `• Username: <code>${escapeHtmlTg(portal.username)}</code>`
        );
        return { ok: true, targetType: 'role', username: portal.username, loginUrl: portal.loginUrl };
    }

    const panel = PANELS[mode];
    const apiKey = env[panel.key];
    const ptero = pteroClient(panel, apiKey);
    const userRes = await ptero(`/users/${portal.pteroUserId}`);
    const attr = userRes?.attributes;
    if (!attr) throw new PayError('Data user panel tidak ditemukan.', 404);

    await ptero(`/users/${portal.pteroUserId}`, 'PATCH', {
        email: attr.email,
        username: attr.username,
        first_name: attr.first_name || attr.username,
        last_name: attr.last_name || PANEL_AUTHOR,
        language: attr.language || 'en',
        password: newPassword,
    });
    await firebaseRest(env, `activity_logs/portal_pwd_${now}`, 'PUT', {
        uid: 'portal',
        username: attr.username,
        role: `panel_${mode}`,
        action: `[${mode}] Portal Mandiri: password akun panel "${attr.username}" direset oleh pemilik akun.`,
        timestamp: now,
    }).catch(() => {});
    await sendTelegramOwnerAlert(env,
        `🔐 <b>RESET PASSWORD PANEL</b>\n` +
        `• Mode: <b>${escapeHtmlTg(mode.toUpperCase())}</b>\n` +
        `• Username: <code>${escapeHtmlTg(attr.username)}</code>`
    );
    return { ok: true, targetType: 'panel', mode, username: attr.username, panelUrl: `https://${panel.host}` };
}

async function getPanelUpgradeOptions(env, mode, username, requestedServerId = null) {
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.@-]{1,63}$/.test(cleanUser)) {
        throw new PayError('Username panel tidak valid.', 400);
    }
    const panel = PANELS[mode];
    if (!panel) throw new PayError('Pilih node panel yang valid (hanya Panel Public yang tersedia).', 400);
    const apiKey = env[panel.key];
    if (!apiKey) throw new PayError('Panel API key not configured in Worker', 500);

    const ptero = pteroClient(panel, apiKey);
    const [res, productsMap] = await Promise.all([
        ptero(`/users?filter[username]=${encodeURIComponent(cleanUser)}&include=servers`),
        firebaseRest(env, 'store_products').catch(() => ({})),
    ]);
    const match = (res?.data || []).find(u => String(u.attributes?.username || '').trim().toLowerCase() === cleanUser);
    if (!match) throw new PayError(`User "${cleanUser}" tidak ditemukan di panel ${mode}.`, 404);

    const modeProducts = Object.entries(productsMap || {})
        .map(([id, p]) => ({ id, p, spec: jenisProduk(p) }))
        .filter(({ p, spec }) => spec?.type === 'panel' && spec.mode === mode && Number(p?.harga) > 0)
        .map(({ id, p, spec }) => ({
            productId: id,
            productName: p.nama || id,
            harga: Number(p.harga),
            ram: parseInt(spec.ram, 10) || 0,
            disk: parseInt(spec.disk, 10) || 0,
            cpu: parseInt(spec.cpu, 10) || 0,
        }))
        .sort((a, b) => (a.ram === 0 ? Infinity : a.ram) - (b.ram === 0 ? Infinity : b.ram));

    const serversRaw = match.attributes?.relationships?.servers?.data || [];
    if (!serversRaw.length) {
        throw new PayError(`User "${match.attributes.username}" di panel ${mode} belum memiliki server untuk di-upgrade.`, 404);
    }

    const servers = serversRaw.map(s => {
        const attr = s.attributes;
        const curRam = Number(attr.limits?.memory ?? 0);
        const curDisk = Number(attr.limits?.disk ?? 0);
        const curCpu = Number(attr.limits?.cpu ?? 0);

        let baselinePrice = 0;
        if (curRam > 0 && modeProducts.length) {
            const exact = modeProducts.find(mp => mp.ram === curRam);
            if (exact) {
                baselinePrice = exact.harga;
            } else {
                const finite = modeProducts.filter(mp => mp.ram > 0);
                if (finite.length) {
                    const ref = finite.reduce((best, item) =>
                        Math.abs(item.ram - curRam) < Math.abs(best.ram - curRam) ? item : best, finite[0]);
                    baselinePrice = Math.round((curRam / ref.ram) * ref.harga);
                }
            }
        }

        const upgradeOptions = curRam === 0
            ? []
            : modeProducts
                .filter(mp => mp.ram === 0 || mp.ram > curRam)
                .map(mp => {
                    const diff = Math.round(mp.harga - baselinePrice);
                    return {
                        ...mp,
                        upgradePrice: diff,
                    };
                })
                .filter(opt => opt.upgradePrice >= 1000);

        return {
            id: attr.id,
            name: attr.name || `Server #${attr.id}`,
            suspended: Boolean(attr.suspended),
            memory: curRam,
            disk: curDisk,
            cpu: curCpu,
            baselinePrice,
            upgradeOptions,
        };
    });

    const filtered = requestedServerId
        ? servers.filter(s => s.id === parseInt(requestedServerId, 10))
        : servers;

    return {
        mode,
        pteroUserId: match.attributes.id,
        username: match.attributes.username,
        phone: extractPhoneFromEmail(match.attributes.email),
        panelUrl: `https://${panel.host}`,
        servers: filtered.length ? filtered : servers,
    };
}

async function applyUpgradeOrder(env, nexId, order) {
    if (order.orderType !== 'upgrade' || !order.upgradeTarget) {
        throw new PayError('Order ini bukan order upgrade server.', 400);
    }
    const ut = order.upgradeTarget;
    const upgTag = `upgrade:${ut.mode}:${ut.serverId}:${ut.targetProductId}`;
    const isTestOrder = Boolean(order.test);
    const expectedTotal = Number(order.total ?? order.amount);
    if (!order.sig || order.sig !== await signOrder(env, nexId, order.productId, expectedTotal, upgTag, isTestOrder)) {
        throw new PayError('Order upgrade tidak valid.', 403);
    }

    const pay = await payApi(env, `/orders/${encodeURIComponent(nexId)}`, undefined, 'GET', isTestOrder);
    if (!PAID_STATUSES.includes(payStatus(pay)) || Number(pay.total ?? pay.amount) !== expectedTotal) {
        throw new PayError('Pembayaran belum terverifikasi lunas.', 402);
    }
    const receiptUrl = pay.receipt_url || order.receipt_url || null;

    if (order.provision?.status === 'done') {
        return { ...order.provision, productName: order.productName, invoice: order.invoice, autoUnlocked: true };
    }

    const claim = await claimProvision(env, nexId);
    if (claim?.alreadyDone && claim.state) {
        return { ...claim.state, productName: order.productName, invoice: order.invoice, autoUnlocked: true };
    }

    const panel = PANELS[ut.mode];
    const apiKey = panel && env[panel.key];
    if (!panel || !apiKey) throw new PayError('Panel tidak tersedia.', 500);
    const ptero = pteroClient(panel, apiKey);
    const now = Date.now();

    try {
        const srvRes = await ptero(`/servers/${ut.serverId}`);
        const sAttr = srvRes?.attributes;
        if (!sAttr) throw new PayError('Server target tidak ditemukan di panel.', 404);

        await ptero(`/servers/${ut.serverId}/build`, 'PATCH', {
            allocation: sAttr.allocation,
            memory: parseInt(ut.toRam, 10) || 0,
            swap: sAttr.limits?.swap ?? 0,
            disk: parseInt(ut.toDisk, 10) || 0,
            io: sAttr.limits?.io ?? 500,
            cpu: parseInt(ut.toCpu, 10) || 0,
            feature_limits: sAttr.feature_limits || { databases: 5, backups: 5, allocations: 1 },
        });

        const result = {
            kind: 'upgrade_panel',
            username: ut.username,
            mode: ut.mode,
            phone: ut.phone || '',
            serverId: ut.serverId,
            serverName: ut.serverName || sAttr.name,
            fromRam: ut.fromRam,
            ram: parseInt(ut.toRam, 10) || 0,
            disk: parseInt(ut.toDisk, 10) || 0,
            cpu: parseInt(ut.toCpu, 10) || 0,
            panelUrl: `https://${panel.host}`,
            receiptUrl,
            createdAt: now,
        };
        const ramLabel = result.ram === 0 ? 'Unlimited' : `${Math.round(result.ram / 1024)} GB`;
        const pesan = `[${ut.mode}] Toko: upgrade server "${result.serverName}" milik ${ut.username} ke ${ramLabel} lunas, invoice ${order.invoice}.`;
        const updates = {
            [`store_orders/${nexId}/provision`]: { status: 'done', ...result },
            [`store_orders/${nexId}/status`]: payStatus(pay),
            [`activity_logs/store_${now}`]: { uid: 'system', username: 'Toko Otomatis', role: 'system', action: pesan, timestamp: now },
            [`notifikasi/${now}_toko`]: { tipe: 'toko', pesan, maker: PANEL_AUTHOR, timestamp: now },
        };
        if (receiptUrl) updates[`store_orders/${nexId}/receipt_url`] = receiptUrl;
        if (pay.issuer) updates[`store_orders/${nexId}/issuer`] = pay.issuer;
        if (pay.paid_by) updates[`store_orders/${nexId}/paid_by`] = pay.paid_by;
        if (pay.transaction_id) updates[`store_orders/${nexId}/transaction_id`] = pay.transaction_id;
        if (pay.paid_at) updates[`store_orders/${nexId}/paid_at`] = pay.paid_at;

        await firebaseRest(env, '', 'PATCH', updates);
        await markVoucherUsedIfNeeded(env, nexId, order);
        await sendTelegramOwnerAlert(env,
            `⚡ <b>UPGRADE SERVER OTOMATIS</b>\n` +
            `• Mode: <b>${escapeHtmlTg(ut.mode.toUpperCase())}</b>\n` +
            `• Username: <code>${escapeHtmlTg(ut.username)}</code>\n` +
            `• Server: <b>${escapeHtmlTg(result.serverName)}</b>\n` +
            `• Target RAM: <b>${escapeHtmlTg(ramLabel)}</b>\n` +
            `• Nominal: <b>${escapeHtmlTg(formatRpWorker(order.total ?? order.amount))}</b>\n` +
            `• Invoice: <code>${escapeHtmlTg(order.invoice)}</code>`
        );
        return { ...result, productName: order.productName, invoice: order.invoice, autoUnlocked: true };
    } catch (error) {
        await firebaseRest(env, `store_orders/${nexId}/provision`, 'DELETE').catch(() => {});
        throw error;
    }
}

// Harus sama dengan GlobalConfig.jenisProduk() di config.js
function isDeprecatedPanelProduct(p) {
    const norm = (s) => String(s || '').toLowerCase().replace(/publik/g, 'public').replace(/privat\b/g, 'private').replace(/reseler/g, 'reseller');
    const kat = norm(p?.kategori), nama = norm(p?.nama);
    const mode = String(p?.panel?.mode || '').toLowerCase();
    if (mode === 'private' || mode === 'public_v2') return true;
    const hasDeprecated = (s) => /(?:^|[^a-z0-9]|public)v\s*2(?![a-z0-9])/i.test(s) || /\bprivate\b/.test(s);
    if (/\b(panel|role|reseller|partner)\b/.test(kat) && (hasDeprecated(kat) || hasDeprecated(nama))) return true;
    if (/\b(role|reseller|partner)\b/.test(nama) && !/\b(script|sc|bot)\b/.test(kat) && hasDeprecated(nama)) return true;
    return false;
}

function jenisProduk(p) {
    if (isDeprecatedPanelProduct(p)) return null;
    const norm = (s) => String(s || '').toLowerCase().replace(/publik/g, 'public').replace(/privat\b/g, 'private').replace(/reseler/g, 'reseller');
    const kat = norm(p?.kategori), nama = norm(p?.nama);
    const area = (s) => /public/.test(s) ? 'public' : null;

    if (/\brole\b/.test(kat) || (/\brole\b/.test(nama) && !/\b(script|sc|bot)\b/.test(kat))) {
        const tier = /partner/.test(nama) ? 'partner' : /reseller/.test(nama) ? 'reseller' : null;
        const roleArea = area(nama) || area(kat) || (tier ? 'public' : null);
        const role = tier && roleArea ? `${tier}_${roleArea}` : null;
        const roles = ['reseller_public', 'partner_public'];
        return roles.includes(role) ? { type: 'role', role } : null;
    }
    if (p?.panel?.mode) return p.panel.mode === 'public' ? { type: 'panel', ...p.panel } : null;
    const panelArea = area(kat) || area(nama);
    if (/\bpanel\b/.test(kat) && panelArea === 'public') {
        const gb = nama.match(/(\d+)\s*gb/) || nama.match(/\bram\s*(\d+)\b/);
        if (/unli/.test(nama)) return { type: 'panel', mode: 'public', ram: 0, disk: 0, cpu: 0 };
        if (gb) return { type: 'panel', mode: 'public', ram: parseInt(gb[1], 10) * 1024, disk: parseInt(gb[1], 10) * 1024, cpu: 100 };
    }
    return null;
}

function getPanelModeForSpec(spec) {
    if (!spec) return null;
    if (spec.type === 'panel' && spec.mode) return spec.mode === 'public' ? 'public' : null;
    if (spec.type === 'role' && spec.role) {
        const m = String(spec.role).match(/_(public)$/);
        return m ? m[1] : null;
    }
    return null;
}

function isRolePanelProduct(p) {
    if (!p || isDeprecatedPanelProduct(p)) return false;
    const spec = jenisProduk(p);
    if (spec?.type === 'role') return true;
    return /\brole\b/i.test(String(p?.kategori || '').toLowerCase());
}

function validateProvisionFields(spec, rawInput) {
    const username = String(rawInput?.username || '').trim().toLowerCase();
    const password = String(rawInput?.password || '');
    const serverName = String(rawInput?.serverName || '').trim();
    const phone = String(rawInput?.phone || '').replace(/\D/g, '');
    const eggId = parseInt(rawInput?.eggId, 10);
    if (!/^[a-z0-9][a-z0-9_.-]{2,29}$/.test(username)) {
        throw new PayError('Username harus 3–30 karakter: huruf kecil, angka, titik, strip (-), atau underscore (_).', 400);
    }
    if (password.length < 8 || password.length > 72) {
        throw new PayError('Password minimal 8 karakter (maksimal 72 karakter).', 400);
    }
    if (!/^\d{9,15}$/.test(phone)) {
        throw new PayError('Nomor WhatsApp tidak valid (gunakan 9–15 digit angka, contoh: 081234567890).', 400);
    }
    if (spec?.type === 'panel') {
        if (!serverName || serverName.length > 50) {
            throw new PayError('Nama server wajib diisi (maksimal 50 karakter).', 400);
        }
        if (!EGG_PROFILES[eggId]) {
            throw new PayError('Lingkungan server tidak valid.', 400);
        }
    }
    return { username, password, serverName, phone, eggId };
}

// Akun login website (sama dengan buatAkunWeb() di manage_panel_users.html), author "admin", aktif PANEL_DAYS hari
async function buatAkunWebsite(env, nexId, order, jenis, { username, password, phone }) {
    const users = await firebaseRest(env, 'users') || {};
    const dipakai = Object.values(users).some(u => String(u?.username || '').trim().toLowerCase() === username);
    if (dipakai) throw new PayError(`Username "${username}" sudah digunakan oleh pengguna lain. Tenang, pembayaran Anda tetap aman — silakan ganti ke username lain (misalnya tambahkan angka di belakangnya) lalu klik "Buat Sekarang" lagi.`, 409);

    const createdAt = Date.now();
    const { months: durationMonths, days: durationDays, reminderStages } = getOrderDurationMeta(order);
    const expiredAt = createdAt + durationDays * 24 * 60 * 60 * 1000;
    const hashedPassword = await hashPassword(password);
    const res = await fetch(`${FIREBASE_URL}/users.json${env.FIREBASE_SECRET ? `?auth=${env.FIREBASE_SECRET}` : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            username,
            usernameLower: username,
            password: hashedPassword,
            role: jenis.role,
            maker: PANEL_AUTHOR,
            phone,
            isOnline: false,
            profilePic: '',
            timestamp: createdAt,
            createdAt,
            lastLoginAt: 0,
            expiredStatus: 'active',
            expiredAt,
            expiredNote: `Lisensi otomatis ${durationDays} Hari (${durationMonths} Bln) dari pembelian toko (${order.invoice}).`,
            reminderStages,
            expiredUpdatedAt: createdAt,
            expiredUpdatedBy: 'Sistem',
            expiredUpdatedByUid: 'system',
        }),
    });
    if (!res.ok) throw new Error(`Firebase POST users: ${res.status}`);
    const uid = (await res.json()).name;

    const pesan = `Toko: akun website ${username} (${jenis.role}) dibuat otomatis untuk ${phone}, invoice ${order.invoice}. Expired ${tanggalWIB(expiredAt)}.`;
    const result = { kind: 'role', username, role: jenis.role, phone, uid, loginUrl: WEB_LOGIN_URL, createdAt, expiredAt, durationMonths, durationDays, reminderStages };
    try {
        await firebaseRest(env, '', 'PATCH', {
            [`store_orders/${nexId}/provision`]: { status: 'done', ...result },
            [`store_orders/${nexId}/pendingData`]: null,
            [`activity_logs/store_${createdAt}`]: { uid: 'system', username: 'Toko Otomatis', role: 'system', action: pesan, timestamp: createdAt },
            [`notifikasi/${createdAt}_toko`]: { tipe: 'toko', pesan, maker: PANEL_AUTHOR, timestamp: createdAt },
        });
    } catch {
        throw new PayError(`Akun sudah dibuat tapi gagal dicatat. Hubungi admin dengan invoice ${order.invoice}.`, 500);
    }
    const settings = await getStoreSettings(env);
    await markVoucherUsedIfNeeded(env, nexId, order);
    await sendTelegramOwnerAlert(env,
        `🛡️ <b>AKUN ROLE WEB BARU</b>\n` +
        `• Produk: <b>${escapeHtmlTg(order.productName || '-')}</b>\n` +
        `• Username: <code>${escapeHtmlTg(username)}</code> (${escapeHtmlTg(jenis.role)})\n` +
        `• WhatsApp: ${escapeHtmlTg(phone)}\n` +
        `• Nominal: <b>${escapeHtmlTg(formatRpWorker(order.total ?? order.amount))}</b>\n` +
        `• Invoice: <code>${escapeHtmlTg(order.invoice)}</code>`
    );
    return { ...result, productName: order.productName, invoice: order.invoice, autoUnlocked: Boolean(settings?.instantUnlock) };
}

const tanggalWIB = (ms) => new Date(ms).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
}) + ' WIB';

// Terjemahkan respons error mentah dari Pterodactyl API ke bahasa awam yang ramah pembeli
function formatPteroApiError(status, data, text) {
    const detail = data?.errors?.map(e => e?.detail || e?.code || '').filter(Boolean).join('; ') || String(text || '').slice(0, 240);
    const low = detail.toLowerCase();
    if (/username.*already been taken/.test(low)) {
        return new PayError('Username tersebut sudah digunakan oleh pengguna lain. Tenang, pembayaran Anda aman — silakan ganti ke username lain (misalnya tambahkan angka di belakangnya) lalu klik "Buat Sekarang" lagi.', 409);
    }
    if (/email.*already been taken/.test(low)) {
        return new PayError('Nomor WhatsApp / email tersebut sudah pernah terdaftar di panel ini. Silakan hubungi Admin via WhatsApp agar dibantu pengecekan.', 409);
    }
    if (/allocation.*(already.*(assigned|taken)|invalid|not found|available)|no suitable allocation|available allocation|viable node|not have enough (memory|disk)|disk space|out of memory/.test(low) || status === 507) {
        return new PayError('Maaf, kapasitas server (node) untuk paket ini saat ini sedang penuh dan tidak cukup menampung server baru. Pembayaran Anda sudah lunas & aman — silakan hubungi Admin lewat WhatsApp agar dibantu dipindahkan atau ditambah slotnya.', 503);
    }
    if (/password.*(at least|minimal|between|characters|too short)/.test(low)) {
        return new PayError('Password terlalu pendek atau belum sesuai ketentuan. Gunakan minimal 8 karakter gabungan huruf dan angka.', 400);
    }
    if (/username.*(may only contain|alpha_dash|format|between|at least)/.test(low)) {
        return new PayError('Format username belum sesuai. Gunakan 3–30 karakter huruf kecil atau angka tanpa spasi (boleh titik, strip -, atau underscore _).', 400);
    }
    if (status === 429) {
        return new PayError('Server sedang sibuk menerima banyak permintaan. Tunggu beberapa detik lalu klik "Buat Sekarang" lagi.', 429);
    }
    if (status >= 500) {
        return new PayError('Server panel sedang mengalami gangguan sementara. Silakan tunggu sebentar lalu klik "Buat Sekarang" lagi, atau hubungi Admin jika masih gagal.', 502);
    }
    return new PayError(detail ? `Gagal membuat server di panel: ${detail}. Coba lagi atau hubungi Admin.` : `Gagal membuat server di panel (kode ${status}). Silakan hubungi Admin.`, 502);
}

function pteroClient(panel, apiKey, defaultTimeoutMs = 0) {
    return async (path, method = 'GET', body, timeoutMs = defaultTimeoutMs) => {
        const ctrl = (timeoutMs > 0 && typeof AbortController !== 'undefined') ? new AbortController() : null;
        const tid = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        try {
            const res = await fetch(`https://${panel.host}/api/application${path}`, {
                method,
                headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
                body: body ? JSON.stringify(body) : undefined,
                redirect: 'manual',
                ...(ctrl ? { signal: ctrl.signal } : {}),
            });
            const text = await res.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch {}
            if (!res.ok) {
                throw formatPteroApiError(res.status, data, text);
            }
            return data;
        } finally {
            if (tid) clearTimeout(tid);
        }
    };
}

// Kunci order supaya 1 pembayaran hanya menghasilkan 1 panel (pakai ETag Firebase)
async function claimProvision(env, nexId) {
    const auth = env.FIREBASE_SECRET ? `?auth=${env.FIREBASE_SECRET}` : '';
    const url = `${FIREBASE_URL}/store_orders/${nexId}/provision.json${auth}`;
    const cur = await fetch(url, { headers: { 'X-Firebase-ETag': 'true' } });
    if (!cur.ok) throw new Error(`Firebase GET provision: ${cur.status}`);
    const state = await cur.json();
    if (state?.status === 'done') return { alreadyDone: true, state };
    if (state?.status === 'processing' && Date.now() - state.at < PROVISION_LOCK_MS) {
        throw new PayError('Pesanan sedang diproses, tunggu sebentar lalu coba lagi.', 409);
    }
    const put = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'if-match': cur.headers.get('ETag') },
        body: JSON.stringify({ status: 'processing', at: Date.now() }),
    });
    if (put.status === 412) throw new PayError('Pesanan sedang diproses, tunggu sebentar lalu coba lagi.', 409);
    if (!put.ok) throw new Error(`Firebase PUT provision: ${put.status}`);
    return { alreadyDone: false };
}

async function provisionPanel(env, nexId, order, input) {
    // 1. Order harus asli dari Worker ini dan produknya bisa diproses otomatis
    const isTestOrder = Boolean(order.test);
    if (!order.sig || order.sig !== await signOrder(env, nexId, order.productId, order.amount, '', isTestOrder)) {
        throw new PayError('Order tidak valid.', 403);
    }

    // 2. Cek ulang ke JagoBayar API, jangan percaya status di Firebase
    const pay = await payApi(env, `/orders/${encodeURIComponent(nexId)}`, undefined, 'GET', isTestOrder);
    const expectedTotal = Number(order.total ?? order.amount);
    const gatewayTotal = Number(pay.total ?? pay.amount);
    if (!PAID_STATUSES.includes(payStatus(pay)) || gatewayTotal !== expectedTotal) {
        throw new PayError('Pembayaran belum terverifikasi lunas.', 402);
    }
    const receiptUrl = pay.receipt_url || order.receipt_url || order.receiptUrl || null;

    // Jika order sudah selesai di-provision sebelumnya, kembalikan hasilnya agar pembeli tidak terjebak
    if (order.provision?.status === 'done') {
        const settings = await getStoreSettings(env);
        return {
            ...order.provision,
            ...(receiptUrl && !order.provision.receiptUrl ? { receiptUrl } : {}),
            productName: order.productName,
            invoice: order.invoice,
            autoUnlocked: Boolean(settings?.instantUnlock),
        };
    }

    const product = await firebaseRest(env, `store_products/${order.productId}`);
    const spec = jenisProduk(product);
    if (!spec) throw new PayError('Produk ini tidak bisa diproses otomatis. Hubungi admin.', 400);
    const panel = spec.type === 'panel' ? PANELS[spec.mode] : null;
    if (spec.type === 'panel' && !panel) {
        throw new PayError('Panel untuk produk ini tidak dikenal. Hubungi admin.', 400);
    }
    const apiKey = panel && env[panel.key];
    if (panel && !apiKey) throw new PayError('Panel API key not configured in Worker', 500);

    // 3. Ambil & validasi input (langsung dari client atau fallback dari encrypted pendingData sebelum QRIS)
    let rawInput = input;
    if ((!rawInput?.username || !rawInput?.password) && order.pendingData) {
        const decrypted = await decryptPendingInput(env, order.pendingData);
        if (decrypted) rawInput = decrypted;
    }
    const { username, password, serverName, phone, eggId } = validateProvisionFields(spec, rawInput);

    const claim = await claimProvision(env, nexId);
    if (claim?.alreadyDone && claim.state) {
        const settings = await getStoreSettings(env);
        return {
            ...claim.state,
            ...(receiptUrl && !claim.state.receiptUrl ? { receiptUrl } : {}),
            productName: order.productName,
            invoice: order.invoice,
            autoUnlocked: Boolean(settings?.instantUnlock),
        };
    }
    if (spec.type === 'role') {
        try {
            const roleRes = await buatAkunWebsite(env, nexId, order, spec, { username, password, phone });
            await firebaseRest(env, `store_orders/${nexId}`, 'PATCH', {
                status: payStatus(pay),
                ...(receiptUrl ? { receiptUrl, receipt_url: receiptUrl } : {}),
                ...(pay.issuer ? { issuer: pay.issuer } : {}),
                ...(pay.paid_by ? { paidBy: pay.paid_by, paid_by: pay.paid_by } : {}),
                ...(pay.transaction_id ? { transactionId: pay.transaction_id, transaction_id: pay.transaction_id } : {}),
                ...(pay.paid_at ? { paidAt: pay.paid_at, paid_at: pay.paid_at } : {}),
            }).catch(() => {});
            return { ...roleRes, receiptUrl };
        } catch (error) {
            if (!(error instanceof PayError && error.status === 500)) {
                await firebaseRest(env, `store_orders/${nexId}/provision`, 'DELETE').catch(() => {});
            }
            throw error;
        }
    }
    const ptero = pteroClient(panel, apiKey);
    let userId = null;
    let serverDibuat = false;
    try {
        // 4. Username harus unik; email = nomor telepon @gmail.com (kalau sudah dipakai, pakai alias +kode)
        const sama = (list, field, value) => (list?.data || []).some(u => String(u.attributes?.[field]).toLowerCase() === value);
        if (sama(await ptero(`/users?filter[username]=${encodeURIComponent(username)}`), 'username', username)) {
            throw new PayError(`Username "${username}" sudah digunakan oleh pengguna lain. Tenang, pembayaran Anda tetap aman — silakan ganti ke username lain (misalnya tambahkan angka di belakangnya) lalu klik "Buat Sekarang" lagi.`, 409);
        }
        let email = `${phone}@gmail.com`;
        if (sama(await ptero(`/users?filter[email]=${encodeURIComponent(email)}`), 'email', email)) {
            email = `${phone}+${nexId.slice(-6)}@gmail.com`;
        }

        const createdAt = Date.now();
        const { months: durationMonths, days: durationDays, reminderStages } = getOrderDurationMeta(order);
        const expiredAt = createdAt + durationDays * 24 * 60 * 60 * 1000;

        const user = await ptero('/users', 'POST', {
            email, username, first_name: username, last_name: PANEL_AUTHOR, password, root_admin: false,
        });
        userId = user.attributes.id;

        // 5. Cari port kosong (sama dengan getFreeNodeAndAllocation)
        const nodes = (await ptero('/nodes'))?.data || [];
        let nodesInLoc = nodes.filter(n => parseInt(n.attributes?.location_id) === DEPLOY.locationId);
        if (!nodesInLoc.length) nodesInLoc = nodes;
        let alloc = null;
        for (const node of nodesInLoc) {
            for (let page = 1, total = 1; page <= total && !alloc; page++) {
                const res = await ptero(`/nodes/${node.attributes.id}/allocations?page=${page}`);
                alloc = (res?.data || []).find(a => a.attributes?.assigned === false);
                if (alloc) alloc = { nodeId: node.attributes.id, allocId: alloc.attributes.id };
                total = res?.meta?.pagination?.total_pages || 1;
            }
            if (alloc) break;
        }
        if (!alloc) throw new PayError(`Maaf, server (node) untuk paket ini saat ini sedang penuh sehingga server belum bisa dibuat otomatis. Pembayaran Anda sudah lunas & tercatat aman (Invoice: ${order.invoice}) — silakan hubungi Admin lewat WhatsApp agar dibantu dipindahkan atau ditambah slotnya.`, 503);

        // 6. Konfigurasi egg dinamis dari panel (nest, egg, docker_image, startup, environment)
        const eggCfg = await resolveWorkerEggConfig(ptero, eggId);

        const server = await ptero('/servers', 'POST', {
            name: serverName,
            description: `Pembelian toko: ${order.productName} (${order.invoice}). Dibuat: ${tanggalWIB(createdAt)}. Expired: ${tanggalWIB(expiredAt)}.`,
            user: userId,
            node: alloc.nodeId,
            allocation: { default: alloc.allocId },
            egg: eggCfg.eggId,
            docker_image: eggCfg.dockerImage,
            startup: eggCfg.startup,
            environment: eggCfg.environment,
            limits: { memory: parseInt(spec.ram) || 0, swap: 0, disk: parseInt(spec.disk) || 0, io: 500, cpu: parseInt(spec.cpu) || 0 },
            feature_limits: { databases: 5, backups: 5, allocations: 1 },
        });
        serverDibuat = true;

        // 7. Catat expired (dibaca Auto-Sweeper), order, log aktivitas, notifikasi
        const domainKey = panel.host.replace(/\./g, '_');
        const pesan = `[${spec.mode}] Toko: panel ${username} (${order.productName}) dibuat otomatis untuk ${phone}, invoice ${order.invoice}. Expired ${tanggalWIB(expiredAt)}.`;
        const result = {
            kind: 'panel', username, email, phone, serverName,
            userId, serverId: server.attributes.id, mode: spec.mode,
            panelUrl: `https://${panel.host}`,
            ram: parseInt(spec.ram) || 0, disk: parseInt(spec.disk) || 0, cpu: parseInt(spec.cpu) || 0,
            receiptUrl,
            createdAt, expiredAt, durationMonths, durationDays, reminderStages,
        };
        await firebaseRest(env, '', 'PATCH', {
            [`ptero_users_expired/${domainKey}/${userId}`]: { expiredAt, username, maker: PANEL_AUTHOR, reminderStages },
            [`store_orders/${nexId}/provision`]: { status: 'done', ...result },
            [`store_orders/${nexId}/status`]: payStatus(pay),
            ...(receiptUrl ? { [`store_orders/${nexId}/receiptUrl`]: receiptUrl, [`store_orders/${nexId}/receipt_url`]: receiptUrl } : {}),
            ...(pay.issuer ? { [`store_orders/${nexId}/issuer`]: pay.issuer } : {}),
            ...(pay.paid_by ? { [`store_orders/${nexId}/paidBy`]: pay.paid_by, [`store_orders/${nexId}/paid_by`]: pay.paid_by } : {}),
            ...(pay.transaction_id ? { [`store_orders/${nexId}/transactionId`]: pay.transaction_id, [`store_orders/${nexId}/transaction_id`]: pay.transaction_id } : {}),
            ...(pay.paid_at ? { [`store_orders/${nexId}/paidAt`]: pay.paid_at, [`store_orders/${nexId}/paid_at`]: pay.paid_at } : {}),
            [`store_orders/${nexId}/pendingData`]: null,
            [`activity_logs/store_${createdAt}`]: { uid: 'system', username: 'Toko Otomatis', role: 'system', action: pesan, timestamp: createdAt },
            [`notifikasi/${createdAt}_toko`]: { tipe: 'toko', pesan, maker: PANEL_AUTHOR, timestamp: createdAt },
        });
        const settings = await getStoreSettings(env);
        await markVoucherUsedIfNeeded(env, nexId, order);
        await sendTelegramOwnerAlert(env,
            `🚀 <b>PANEL BARU TERDEPLOY</b>\n` +
            `• Mode: <b>${escapeHtmlTg(spec.mode.toUpperCase())}</b>\n` +
            `• Produk: <b>${escapeHtmlTg(order.productName || '-')}</b>\n` +
            `• Username: <code>${escapeHtmlTg(username)}</code>\n` +
            `• Server: <b>${escapeHtmlTg(serverName)}</b>\n` +
            `• WhatsApp: ${escapeHtmlTg(phone)}\n` +
            `• Nominal: <b>${escapeHtmlTg(formatRpWorker(order.total ?? order.amount))}</b>\n` +
            `• Invoice: <code>${escapeHtmlTg(order.invoice)}</code>`
        );
        return { ...result, productName: order.productName, invoice: order.invoice, autoUnlocked: Boolean(settings?.instantUnlock) };
    } catch (error) {
        // Server sudah jadi tapi gagal dicatat: jangan dihapus, biar admin yang membereskan
        if (serverDibuat) throw new PayError(`Panel sudah dibuat tapi gagal dicatat. Hubungi admin dengan invoice ${order.invoice}.`, 500);
        // Gagal di tengah jalan: hapus user yang terlanjur dibuat dan lepas kunci supaya pembeli bisa coba lagi
        if (userId) await ptero(`/users/${userId}`, 'DELETE').catch(() => {});
        await firebaseRest(env, `store_orders/${nexId}/provision`, 'DELETE').catch(() => {});
        throw error;
    }
}

// ==========================================
// AUTO-SWEEPER EXPIRED (jalan di Cloudflare, tidak perlu ada yang buka website)
//   expiredAt tercapai            -> server di-SUSPEND (masa tenggang dimulai)
//   expiredAt + GRACE_DAYS lewat  -> server/user DIHAPUS permanen
//   diperpanjang / timer dihapus  -> server yang di-suspend sweeper otomatis di-UNSUSPEND
//   Notifikasi: ditulis ke Firebase `notifikasi/` dan ditampilkan sebagai lonceng di website
// ==========================================
// Cloudflare free plan membatasi 50 subrequest per eksekusi.
const SUBREQUEST_BUDGET = 45;

const ok = (status) => status === 204 || status === 200 || status === 404; // 404 = sudah tidak ada

async function sweepExpired(env, scheduledTime) {
    let budget = SUBREQUEST_BUDGET;
    const now = Date.now();
    const updates = {}; // ditulis sekaligus ke Firebase di akhir (1 request)
    const aksi = [];    // ringkasan jumlah aksi untuk log konsol
    const segeraExpired = []; // akan expired dalam WARN_MS (untuk ringkasan harian)
    const rusakData = [];     // record dengan expiredAt tidak valid (insiden 28 Okt 2026)
    const jumlahTenggang = {}; // per mode: server/user yang sedang masa tenggang
    let logSeq = 0;

    const firebase = async (path, method = 'GET', body) => {
        budget--;
        const auth = env.FIREBASE_SECRET ? `?auth=${env.FIREBASE_SECRET}` : '';
        const res = await fetch(`${FIREBASE_URL}/${path}.json${auth}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        if (!res.ok) throw new Error(`Firebase ${method} ${path}: ${res.status}`);
        return res.json();
    };

    // Satu aksi = dua catatan: Log Aktivitas (riwayat) dan notifikasi (lonceng di website)
    const log = (action, maker) => {
        const key = `${now}_${logSeq++}`;
        updates[`activity_logs/sweeper_${key}`] = {
            uid: 'system', username: 'Auto-Sweeper', role: 'system', action, timestamp: Date.now(),
        };
        updates[`notifikasi/${key}`] = { tipe: 'sweeper', pesan: action, maker: maker || 'system', timestamp: Date.now() };
        aksi.push(action);
    };

    // Baca data seluruh akun website & state pengingat expired
    let allWebsiteUsers = {};
    let reminderState = {};
    try {
        const [uRes, rRes] = await Promise.all([
            firebase('users'),
            firebase('ptero_sweeper_state/reminders').catch(() => ({})),
        ]);
        allWebsiteUsers = uRes || {};
        reminderState = rRes || {};
    } catch (err) {
        console.error('[Sweeper] Gagal membaca tabel users:', err);
    }

    const remindersToSend = [];
    const queueExpiryReminder = (remKey, { jenis, mode, username, nama, sisaMs, expiredAt, phone, reminderStages }) => {
        const stages = Array.isArray(reminderStages) ? reminderStages : ['h3', 'h1'];
        const dayMs = 24 * 60 * 60 * 1000;
        let bucket = null;
        if (sisaMs <= 0) {
            bucket = 'grace';
        } else if (sisaMs <= dayMs) {
            bucket = 'h1';
        } else if (sisaMs <= 3 * dayMs) {
            bucket = 'h3';
        } else if (sisaMs <= 7 * dayMs && stages.includes('h7')) {
            bucket = 'h7';
        } else if (sisaMs <= 14 * dayMs && stages.includes('h14')) {
            bucket = 'h14';
        } else if (sisaMs > 15 * dayMs && stages.includes('monthly')) {
            const monthIdx = Math.floor(sisaMs / (30 * dayMs));
            const remInCycle = sisaMs % (30 * dayMs);
            if (monthIdx >= 1 && remInCycle <= dayMs) {
                bucket = `m${monthIdx}`;
            }
        }
        if (!bucket) return;
        const prev = reminderState?.[remKey];
        if (prev && prev.bucket === bucket && Number(prev.expiredAt || 0) === Number(expiredAt || 0)) {
            return;
        }
        const cleanUname = String(username || nama || '').trim();
        const renewUrl = cleanUname
            ? `https://zeroixdarkmarket.web.id/store?renew=${encodeURIComponent(cleanUname)}${mode && mode !== 'website' ? `&mode=${encodeURIComponent(mode)}` : ''}`
            : 'https://zeroixdarkmarket.web.id/store';
        reminderState[remKey] = { bucket, expiredAt: Number(expiredAt || 0), at: now };
        updates[`ptero_sweeper_state/reminders/${remKey}`] = { bucket, expiredAt: Number(expiredAt || 0), at: now };
        remindersToSend.push({
            key: remKey,
            stage: bucket,
            jenis,
            mode: mode || 'website',
            username: cleanUname || '-',
            nama: nama || cleanUname || '-',
            sisaHari: Math.max(0, Number((sisaMs / 86400000).toFixed(1))),
            expiredAt,
            phone: phone || '',
            renewUrl,
        });
    };

    const websiteUsersToPurge = []; // expired + GRACE_MS <= now -> Hapus permanen!
    const websiteUsersInGrace = []; // expired <= now < expired + GRACE_MS -> Masa tenggang 3 hari!
    const websiteUsersActive = [];  // masih aktif atau diperpanjang

    let trashUserCount = 0;
    for (const [uid, u] of Object.entries(allWebsiteUsers)) {
        if (!u || typeof u !== 'object' || !String(u.username || '').trim()) {
            updates[`users/${uid}`] = null;
            trashUserCount++;
            continue;
        }
        const role = String(u.role || '').toLowerCase();
        if (role === 'pemilik') continue; // Administrator utama bebas lisensi
        const expiredAt = saneTs(u.expiredAt);
        if (!expiredAt) continue;

        const deleteAt = expiredAt + GRACE_MS;
        const sisaMs = expiredAt - now;
        if (now >= deleteAt) {
            websiteUsersToPurge.push({ uid, username: u.username, u, expiredAt, deleteAt });
        } else if (now >= expiredAt) {
            websiteUsersInGrace.push({ uid, username: u.username, u, expiredAt, deleteAt });
            queueExpiryReminder(`web_${uid}`, { jenis: 'role', mode: 'website', username: u.username, nama: u.username, sisaMs, expiredAt, phone: u.phone });
        } else {
            websiteUsersActive.push({ uid, username: u.username, u, expiredAt, deleteAt });
            const wStages = Array.isArray(u.reminderStages) ? u.reminderStages : ['h3', 'h1'];
            const maxWinDays = wStages.includes('monthly') ? 185 : (wStages.includes('h14') ? 14 : (wStages.includes('h7') ? 7 : GRACE_DAYS));
            if (sisaMs <= maxWinDays * 86400000) {
                queueExpiryReminder(`web_${uid}`, { jenis: 'role', mode: 'website', username: u.username, nama: u.username, sisaMs, expiredAt, phone: u.phone, reminderStages: wStages });
            }
        }
    }
    if (trashUserCount > 0) {
        log(`[Cleanup] ${trashUserCount} entitas trash (sisa isOnline / tanpa username) dihapus otomatis dari users.`);
    }

    for (const [mode, panel] of Object.entries(PANELS)) {
        const apiKey = env[panel.key];
        if (!apiKey || budget < 5) continue;
        const domainKey = panel.host.replace(/\./g, '_');

        const ptero = async (path, method = 'GET') => {
            budget--;
            const res = await fetch(`https://${panel.host}/api/application${path}`, {
                method,
                headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${apiKey}` },
                redirect: 'manual',
            });
            return { status: res.status, data: method === 'GET' && res.ok ? await res.json() : null };
        };

        // Jalankan aksi ke beberapa server; true kalau semuanya berhasil
        const serversAction = async (ids, action) => {
            for (const id of ids) {
                if (budget < 2) return false;
                const path = action === 'delete' ? `/servers/${id}/force` : `/servers/${id}/${action}`;
                const { status } = await ptero(path, action === 'delete' ? 'DELETE' : 'POST');
                if (!ok(status)) return false;
            }
            return true;
        };

        // null = user tidak ada di panel, undefined = gagal baca
        const userServerIds = async (userId) => {
            const { status, data } = await ptero(`/users/${userId}?include=servers`);
            if (status === 404) return null;
            if (status !== 200) return undefined;
            return (data?.attributes?.relationships?.servers?.data || []).map(s => s.attributes.id);
        };

        const [serverRecs, userRecs, state] = await Promise.all([
            firebase(`ptero_servers_expired/${domainKey}`),
            firebase(`ptero_users_expired/${domainKey}`),
            firebase(`ptero_sweeper_state/${domainKey}`),
        ]).then(r => r.map(x => x || {}));
        const serverState = state.servers || {};
        const userState = state.users || {};
        jumlahTenggang[mode] = Object.keys(serverState).length + Object.keys(userState).length;

        const catatSegera = (jenis, id, rec) => {
            const sisa = Number(rec?.expiredAt) - now;
            if (sisa > 0 && sisa <= WARN_MS) {
                segeraExpired.push({ mode, jenis, id, nama: rec?.serverName || rec?.username || '#' + id, maker: rec?.maker, sisa });
            }
            const rStages = Array.isArray(rec?.reminderStages) ? rec.reminderStages : ['h3', 'h1'];
            const maxWinDays = rStages.includes('monthly') ? 185 : (rStages.includes('h14') ? 14 : (rStages.includes('h7') ? 7 : GRACE_DAYS));
            if (sisa > 0 && sisa <= maxWinDays * 86400000) {
                queueExpiryReminder(`${jenis}_${domainKey}_${id}`, {
                    jenis,
                    mode,
                    username: rec?.username || rec?.maker || '',
                    nama: rec?.serverName || rec?.username || '#' + id,
                    sisaMs: sisa,
                    expiredAt: Number(rec?.expiredAt || 0),
                    reminderStages: rStages,
                });
            }
        };

        // ---------- SERVER PTERODACTYL (ptero_servers_expired) ----------
        for (const id of new Set([...Object.keys(serverRecs), ...Object.keys(serverState)])) {
            if (budget < 3) break;
            const rec = serverRecs[id];
            const suspended = serverState[id];
            const expiredAt = saneTs(rec?.expiredAt);
            if (rec?.expiredAt && !expiredAt) {
                rusakData.push(`• [${mode}] Server #${id} (${rec?.serverName || '-'}) — expiredAt: ${rec.expiredAt}`);
            }
            const recPath = `ptero_servers_expired/${domainKey}/${id}`;
            const statePath = `ptero_sweeper_state/${domainKey}/servers/${id}`;
            const label = `Server #${id} (${rec?.serverName || '-'}) milik ${rec?.maker || '-'}`;

            if (expiredAt && now >= expiredAt + GRACE_MS) {
                if (await serversAction([id], 'delete')) {
                    updates[recPath] = null;
                    updates[statePath] = null;
                    updates[`ptero_sweeper_state/reminders/server_${domainKey}_${id}`] = null;
                    log(`[${mode}] ${label} dihapus permanen (masa tenggang ${GRACE_DAYS} hari habis).`, rec?.maker);
                }
            } else if (expiredAt && now >= expiredAt) {
                if (!suspended && await serversAction([id], 'suspend')) {
                    updates[statePath] = { suspendedAt: now };
                    log(`[${mode}] ${label} di-suspend karena expired. Dihapus permanen dalam ${GRACE_DAYS} hari jika tidak diperpanjang.`, rec?.maker);
                }
                queueExpiryReminder(`server_${domainKey}_${id}`, {
                    jenis: 'server',
                    mode,
                    username: rec?.maker || rec?.serverName || '',
                    nama: rec?.serverName || '#' + id,
                    sisaMs: expiredAt - now,
                    expiredAt,
                });
            } else if (suspended) {
                if (await serversAction([id], 'unsuspend')) {
                    updates[statePath] = null;
                    updates[`ptero_sweeper_state/reminders/server_${domainKey}_${id}`] = null;
                    log(`[${mode}] ${label} dipulihkan (unsuspend) karena masa aktif diperbarui.`, rec?.maker);
                }
            } else {
                catatSegera('server', id, rec);
            }
        }

        // ---------- USER PTERODACTYL (ptero_users_expired) ----------
        for (const id of new Set([...Object.keys(userRecs), ...Object.keys(userState)])) {
            if (parseInt(id) === 1) continue; // akun root panel tidak pernah disentuh
            if (budget < 4) break;
            const rec = userRecs[id];
            const suspended = userState[id];
            const expiredAt = saneTs(rec?.expiredAt);
            if (rec?.expiredAt && !expiredAt) {
                rusakData.push(`• [${mode}] User ${rec?.username || '#' + id} — expiredAt: ${rec.expiredAt}`);
            }
            const recPath = `ptero_users_expired/${domainKey}/${id}`;
            const statePath = `ptero_sweeper_state/${domainKey}/users/${id}`;
            const label = `User ${rec?.username || '#' + id} milik ${rec?.maker || '-'}`;

            const expired = expiredAt && now >= expiredAt;
            if (!expired && !suspended) { catatSegera('user', id, rec); continue; }
            if (expired && suspended && now < expiredAt + GRACE_MS) continue;

            const ids = await userServerIds(id);
            if (ids === undefined) continue;
            if (ids === null) {
                updates[recPath] = null;
                updates[statePath] = null;
                continue;
            }

            if (expired && now >= expiredAt + GRACE_MS) {
                if (await serversAction(ids, 'delete') && budget >= 1) {
                    const { status } = await ptero(`/users/${id}`, 'DELETE');
                    if (ok(status)) {
                        updates[recPath] = null;
                        updates[statePath] = null;
                        updates[`ptero_sweeper_state/reminders/user_${domainKey}_${id}`] = null;
                        log(`[${mode}] ${label} beserta ${ids.length} server dihapus permanen (masa tenggang ${GRACE_DAYS} hari habis).`, rec?.maker);
                    }
                }
            } else if (expired) {
                if (!suspended && await serversAction(ids, 'suspend')) {
                    updates[statePath] = { suspendedAt: now };
                    log(`[${mode}] ${label} expired: ${ids.length} server di-suspend. Dihapus permanen dalam ${GRACE_DAYS} hari jika tidak diperpanjang.`, rec?.maker);
                }
                queueExpiryReminder(`user_${domainKey}_${id}`, {
                    jenis: 'user',
                    mode,
                    username: rec?.username || rec?.maker || '',
                    nama: rec?.username || '#' + id,
                    sisaMs: expiredAt - now,
                    expiredAt,
                });
            } else if (await serversAction(ids, 'unsuspend')) {
                updates[statePath] = null;
                updates[`ptero_sweeper_state/reminders/user_${domainKey}_${id}`] = null;
                log(`[${mode}] ${label} dipulihkan: ${ids.length} server di-unsuspend karena masa aktif diperbarui.`, rec?.maker);
            }
        }

        // ---------- USER WEBSITE & SELURUH SERVER/USER PTERODACTYL TERKAIT ----------
        if ((websiteUsersToPurge.length > 0 || websiteUsersInGrace.length > 0 || websiteUsersActive.length > 0) && budget >= 5) {
            let panelUsers = [];
            try {
                const pRes = await ptero('/users?include=servers&per_page=100');
                if (pRes.status === 200 && pRes.data && pRes.data.data) {
                    panelUsers = pRes.data.data;
                }
            } catch (pErr) {
                console.warn(`[Sweeper] [${mode}] Gagal baca /users panel:`, pErr);
            }

            // 1. Eksekusi pemusnahan jika timer 3 hari user website telah habis!
            for (const wPurge of websiteUsersToPurge) {
                if (budget < 4) break;
                const targetUname = wPurge.username.trim().toLowerCase();
                const pteroUserIds = new Set();
                const pteroServerIds = new Set();

                for (const pu of panelUsers) {
                    const attr = pu.attributes || {};
                    const puId = attr.id;
                    if (puId === 1) continue;
                    const puMaker = String(attr.last_name || '').trim().toLowerCase();
                    const puName = String(attr.username || '').trim().toLowerCase();
                    const isMakerMatch = (puMaker === targetUname || puMaker === `[${targetUname}]` || puMaker.includes(`[${targetUname}]`));
                    const isNameMatch = (puName === targetUname);
                    const isPteroIdMatch = (wPurge.u.ptero_id && parseInt(wPurge.u.ptero_id, 10) === puId);

                    if (isMakerMatch || isNameMatch || isPteroIdMatch) {
                        pteroUserIds.add(puId);
                        const relServers = attr.relationships?.servers?.data || [];
                        for (const s of relServers) {
                            if (s.attributes && s.attributes.id) pteroServerIds.add(s.attributes.id);
                        }
                    }
                }

                for (const [pIdStr, uRec] of Object.entries(userRecs)) {
                    const pId = parseInt(pIdStr, 10);
                    if (!pId || pId === 1) continue;
                    const uMaker = String(uRec?.maker || '').trim().toLowerCase();
                    const uName = String(uRec?.username || '').trim().toLowerCase();
                    if (uMaker === targetUname || uName === targetUname) {
                        pteroUserIds.add(pId);
                    }
                }

                for (const [sIdStr, sRec] of Object.entries(serverRecs)) {
                    const sId = parseInt(sIdStr, 10);
                    if (!sId) continue;
                    if (String(sRec?.maker || '').trim().toLowerCase() === targetUname) {
                        pteroServerIds.add(sId);
                    }
                }

                for (const pUid of pteroUserIds) {
                    if (budget < 3) break;
                    const sIds = await userServerIds(pUid);
                    if (Array.isArray(sIds)) {
                        for (const sid of sIds) pteroServerIds.add(sid);
                    }
                }

                // Hapus semua server Pterodactyl yang bersangkutan
                if (pteroServerIds.size > 0) {
                    await serversAction([...pteroServerIds], 'delete');
                    for (const sid of pteroServerIds) {
                        updates[`ptero_servers_expired/${domainKey}/${sid}`] = null;
                        updates[`ptero_sweeper_state/${domainKey}/servers/${sid}`] = null;
                    }
                }

                // Hapus semua user Pterodactyl yang bersangkutan
                for (const pUid of pteroUserIds) {
                    if (budget < 2) break;
                    const { status } = await ptero(`/users/${pUid}`, 'DELETE');
                    if (ok(status)) {
                        updates[`ptero_users_expired/${domainKey}/${pUid}`] = null;
                        updates[`ptero_sweeper_state/${domainKey}/users/${pUid}`] = null;
                    }
                }

                if (pteroServerIds.size > 0 || pteroUserIds.size > 0) {
                    log(`[${mode}] Pemusnahan data Pterodactyl user website "${wPurge.username}": ${pteroServerIds.size} server dan ${pteroUserIds.size} user Pterodactyl dihapus permanen.`, wPurge.username);
                }
            }

            // 2. Suspend server untuk user website yang sedang dalam masa tenggang 3 hari
            for (const wGrace of websiteUsersInGrace) {
                if (budget < 3) break;
                const targetUname = wGrace.username.trim().toLowerCase();
                const graceServerIds = new Set();

                for (const pu of panelUsers) {
                    const attr = pu.attributes || {};
                    const puMaker = String(attr.last_name || '').trim().toLowerCase();
                    const puName = String(attr.username || '').trim().toLowerCase();
                    if (puMaker === targetUname || puMaker === `[${targetUname}]` || puMaker.includes(`[${targetUname}]`) || puName === targetUname) {
                        const relServers = attr.relationships?.servers?.data || [];
                        for (const s of relServers) {
                            if (s.attributes && s.attributes.id) graceServerIds.add(s.attributes.id);
                        }
                    }
                }
                for (const [sIdStr, sRec] of Object.entries(serverRecs)) {
                    if (String(sRec?.maker || '').trim().toLowerCase() === targetUname) {
                        const sId = parseInt(sIdStr, 10);
                        if (sId) graceServerIds.add(sId);
                    }
                }

                for (const sid of graceServerIds) {
                    if (budget < 2) break;
                    if (!serverState[sid]) {
                        if (await serversAction([sid], 'suspend')) {
                            updates[`ptero_sweeper_state/${domainKey}/servers/${sid}`] = { suspendedAt: now, reason: 'user_website_grace' };
                            log(`[${mode}] Server #${sid} di-suspend (masa tenggang 3 hari akun website ${wGrace.username}).`, wGrace.username);
                        }
                    }
                }
            }

            // 3. Unsuspend server jika akun website diperpanjang
            for (const wActive of websiteUsersActive) {
                if (budget < 3) break;
                const targetUname = wActive.username.trim().toLowerCase();
                for (const [sidStr, st] of Object.entries(serverState)) {
                    if (st && st.reason === 'user_website_grace') {
                        const sid = parseInt(sidStr, 10);
                        const sRec = serverRecs[sidStr];
                        if (String(sRec?.maker || '').trim().toLowerCase() === targetUname) {
                            if (await serversAction([sid], 'unsuspend')) {
                                updates[`ptero_sweeper_state/${domainKey}/servers/${sid}`] = null;
                                log(`[${mode}] Server #${sid} dipulihkan (unsuspend) karena lisensi website ${wActive.username} diperpanjang.`, wActive.username);
                            }
                        }
                    }
                }
            }
        }
    }

    // ---------- PEMUSNAHAN USER WEBSITE PERMANEN DARI FIREBASE ----------
    for (const wPurge of websiteUsersToPurge) {
        const targetUname = wPurge.username.trim().toLowerCase();
        let childCount = 0;
        for (const [childUid, childUser] of Object.entries(allWebsiteUsers)) {
            if (childUid !== wPurge.uid && String(childUser?.maker || '').trim().toLowerCase() === targetUname) {
                updates[`users/${childUid}`] = null;
                childCount++;
            }
        }
        updates[`users/${wPurge.uid}`] = null;
        log(`[Pemusnahan Akun Website] Timer 3 hari habis: Akun website "${wPurge.username}" (UID: ${wPurge.uid})${childCount > 0 ? ` beserta ${childCount} akun bawahan` : ''} telah dihapus permanen dari sistem.`, wPurge.username);
    }

    // Ringkasan harian: 08:00 WIB = 01:00 UTC (cron */5, jadi cukup menit 00-04). Hanya untuk pemilik.
    const t = new Date(scheduledTime || now);
    if (t.getUTCHours() === 1 && t.getUTCMinutes() < 5) {
        const soon = segeraExpired.sort((a, b) => a.sisa - b.sisa)
            .map(x => `• [${x.mode}] ${x.jenis === 'user' ? 'User' : 'Server'} ${x.nama} (${x.maker || '-'}), sisa ${(x.sisa / 86400000).toFixed(1)} hari`);
        const tenggang = Object.entries(jumlahTenggang).map(([m, n]) => `• [${m}] ${n}`);
        const rusak = [...new Set(rusakData)];
        updates[`notifikasi/${now}_ringkasan`] = {
            tipe: 'ringkasan',
            pesan: `Akan expired dalam ${WARN_MS / 86400000} hari (${soon.length}):\n` + (soon.length ? soon.join('\n') : '• Tidak ada') +
                   `\n\nSedang masa tenggang (suspend):\n` + (tenggang.length ? tenggang.join('\n') : '• Tidak ada') +
                   (websiteUsersInGrace.length ? `\n• User website dalam masa tenggang 3 hari: ${websiteUsersInGrace.length}` : '') +
                   (rusak.length ? `\n\n⚠️ Data expired RUSAK — perbaiki via tombol (+):\n` + rusak.join('\n') : ''),
            maker: 'system',
            timestamp: now,
        };
    }

    if (Object.keys(updates).length) {
        await firebase('', 'PATCH', updates);
    }

    const isDailySummaryTick = t.getUTCHours() === 1 && t.getUTCMinutes() < 5;
    if ((aksi.length || remindersToSend.length || isDailySummaryTick) && budget >= 1) {
        const tgLines = [];
        if (aksi.length) {
            tgLines.push(`🧹 <b>AUTO-SWEEPER (${aksi.length} aksi)</b>`);
            aksi.slice(0, 6).forEach(a => tgLines.push(`• ${escapeHtmlTg(a)}`));
        }
        if (remindersToSend.length) {
            tgLines.push(`⏰ <b>PENGINGAT EXPIRED (${remindersToSend.length})</b>`);
            remindersToSend.slice(0, 8).forEach(r => {
                const stTag = r.stage === 'grace' ? 'Tenggang' : (r.stage === 'h1' ? 'H-1' : (r.stage === 'h3' ? 'H-3' : (r.stage === 'h7' ? 'H-7' : (r.stage === 'h14' ? 'H-14' : `Bulanan (${r.stage})`))));
                tgLines.push(`• [${escapeHtmlTg(stTag)}] <code>${escapeHtmlTg(r.username)}</code> (${escapeHtmlTg(r.mode)}) — <a href="${escapeHtmlTg(r.renewUrl)}">Link Perpanjang</a>`);
            });
        }
        if (isDailySummaryTick && !aksi.length && !remindersToSend.length) {
            tgLines.push(`☀️ <b>RINGKASAN HARIAN ZEROIXDARK</b>\n• Akan expired ≤3 hari: ${segeraExpired.length}\n• Masa tenggang: ${Object.values(jumlahTenggang).reduce((s, v) => s + Number(v || 0), 0)}`);
        }
        if (tgLines.length) {
            budget--;
            await sendTelegramOwnerAlert(env, tgLines.join('\n'));
        }
    }

    console.log(`[Sweeper] Selesai. ${aksi.length} aksi, ${remindersToSend.length} pengingat, sisa budget ${budget}.`);
    return {
        success: true,
        timestamp: now,
        actionsCount: aksi.length,
        remindersCount: remindersToSend.length,
        websiteUsersPurged: websiteUsersToPurge.map(u => u.username),
        websiteUsersInGrace: websiteUsersInGrace.map(u => u.username),
        actions: aksi
    };
}
