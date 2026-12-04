// src/zeroixBridge.js - Bridge ke Firebase RTDB (Opsi 4/7) & Cloudflare Worker ZeroixDark
'use strict';

const fetch = require('node-fetch');
const config = require('./config');

const PAID_STATUSES = new Set(['paid', 'settlement', 'success', 'completed']);

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 12000) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tid = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
        const res = await fetch(url, { ...(ctrl ? { signal: ctrl.signal } : {}), ...options });
        const raw = await res.text();
        let data = null;
        try { data = raw ? JSON.parse(raw) : null; } catch {}
        return { ok: res.ok, status: res.status, data, raw };
    } finally {
        if (tid) clearTimeout(tid);
    }
}

async function workerRequest(path, method = 'GET', body = undefined, timeoutMs = 12000) {
    const bases = [config.firebase.workerUrl, config.firebase.workerFallbackUrl].filter(Boolean);
    let lastError = null;
    for (const base of bases) {
        try {
            const res = await fetchJsonWithTimeout(
                `${base}${path}`,
                {
                    method,
                    headers: {
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                        Origin: config.firebase.workerOrigin,
                    },
                    body: body !== undefined ? JSON.stringify(body) : undefined,
                },
                timeoutMs
            );
            if (res.ok) return res.data;
            const errMsg = res.data?.error || `Worker HTTP ${res.status}`;
            const err = new Error(errMsg);
            err.status = res.status;
            throw err;
        } catch (err) {
            if (err.status) throw err;
            lastError = err;
        }
    }
    throw lastError || new Error('Gagal terhubung ke Cloudflare Worker.');
}

async function firebaseRest(relPath, method = 'GET', body = undefined, query = '') {
    const clean = String(relPath || '').replace(/^\/+/, '').replace(/\.json$/, '');
    const params = [];
    if (config.firebase.secret) params.push(`auth=${encodeURIComponent(config.firebase.secret)}`);
    if (query) params.push(query);
    const qs = params.length ? `?${params.join('&')}` : '';
    const url = `${config.firebase.databaseURL}/${clean}.json${qs}`;
    const res = await fetchJsonWithTimeout(url, {
        method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
        const msg = res.data?.error || `Firebase HTTP ${res.status}`;
        throw new Error(res.status === 401 ? 'FIREBASE_SECRET belum diisi / tidak valid di .env' : msg);
    }
    return res.data;
}

let cachedSettings = null;
let cachedSettingsAt = 0;

async function getStoreSettings(opts = {}) {
    const { force = false, timeoutMs = 4500 } = opts;
    if (!force && cachedSettings && Date.now() - cachedSettingsAt < 10000) {
        return cachedSettings;
    }
    if (config.firebase.secret) {
        const data = (await firebaseRest('store_settings')) || {};
        cachedSettings = data;
        cachedSettingsAt = Date.now();
        return data;
    }
    try {
        const data = (await workerRequest('/db/store_settings', 'GET', undefined, timeoutMs)) || {};
        cachedSettings = data;
        cachedSettingsAt = Date.now();
        return data;
    } catch {
        return cachedSettings || {};
    }
}

async function setInstantUnlock(enabled) {
    if (!config.firebase.secret) {
        throw new Error('FIREBASE_SECRET belum diisi di .env sehingga bot tidak bisa mengubah store_settings.');
    }
    const res = await firebaseRest('store_settings', 'PATCH', { instantUnlock: Boolean(enabled) });
    cachedSettings = { ...cachedSettings, instantUnlock: Boolean(enabled) };
    cachedSettingsAt = Date.now();
    return res;
}

async function setReferralPercent(percent) {
    if (!config.firebase.secret) {
        throw new Error('FIREBASE_SECRET belum diisi di .env sehingga bot tidak bisa mengubah store_settings.');
    }
    const clamped = Math.min(50, Math.max(0, Number(percent) || 0));
    const res = await firebaseRest('store_settings', 'PATCH', { referralPercent: clamped });
    cachedSettings = { ...cachedSettings, referralPercent: clamped };
    cachedSettingsAt = Date.now();
    return res;
}

async function getNodeStatus() {
    const res = await workerRequest('/status/nodes', 'GET');
    return res?.nodes || {};
}

async function getRecentOrders(limit = 15) {
    if (!config.firebase.secret) {
        throw new Error('FIREBASE_SECRET diperlukan untuk membaca daftar store_orders.');
    }
    const raw = (await firebaseRest('store_orders', 'GET', undefined, `orderBy="$key"&limitToLast=${limit}`)) || {};
    return Object.entries(raw)
        .map(([nexId, ord]) => ({ nexId, ...(ord || {}) }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

async function findOrderByQuery(queryText) {
    if (!config.firebase.secret) {
        throw new Error('FIREBASE_SECRET diperlukan untuk mencari order di database.');
    }
    const q = String(queryText || '').trim();
    if (!q) return null;
    if (/^(?:ord_|NEX-)/i.test(q)) {
        const direct = await firebaseRest(`store_orders/${encodeURIComponent(q)}`).catch(() => null);
        if (direct) return { nexId: q, ...direct };
    }
    const all = (await firebaseRest('store_orders', 'GET', undefined, 'orderBy="$key"&limitToLast=80')) || {};
    const qUp = q.toUpperCase();
    const match = Object.entries(all).find(
        ([k, o]) => o && (k.toUpperCase() === qUp || String(o.invoice || '').trim().toUpperCase() === qUp)
    );
    return match ? { nexId: match[0], ...match[1] } : null;
}

async function payAction(action, body) {
    const res = await workerRequest(`/pay/${action}`, 'POST', body);
    return res?.data ?? res;
}

function isOrderPaid(ord) {
    return PAID_STATUSES.has(String(ord?.status || '').toLowerCase());
}

module.exports = {
    PAID_STATUSES,
    workerRequest,
    firebaseRest,
    getStoreSettings,
    setInstantUnlock,
    setReferralPercent,
    getNodeStatus,
    getRecentOrders,
    findOrderByQuery,
    payAction,
    isOrderPaid,
};
