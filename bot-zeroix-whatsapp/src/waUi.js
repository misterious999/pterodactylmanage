// src/waUi.js - Builder Tombol Interaktif & Parser Pesan untuk @whiskeysockets/baileys (github:RahmadTenpoles/baileys)
'use strict';

const crypto = require('crypto');
const {
    generateWAMessageFromContent,
    prepareWAMessageMedia,
    getContentType,
    jidNormalizedUser,
    proto,
} = require('./baileysLoader');
const config = require('./config');

const MAX_TRACKED_SENT_IDS = 2000;
const MAX_PENDING_FALLBACKS = 200;
const sentMessageIds = new Set();
const pendingAckFallbacks = new Map();
const CONTAINER_WRAPPERS = [
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'ephemeralMessage',
    'documentWithCaptionMessage',
    'editedMessage',
    'deviceSentMessage',
    'botInvokeMessage',
    'associatedChildMessage',
];

function trackOutgoingId(id) {
    if (!id) return;
    const key = String(id);
    if (sentMessageIds.size >= MAX_TRACKED_SENT_IDS) {
        const first = sentMessageIds.values().next().value;
        if (first) sentMessageIds.delete(first);
    }
    sentMessageIds.add(key);
}

function registerPendingAckFallback(id, payload) {
    if (!id || !payload) return;
    const key = String(id);
    if (pendingAckFallbacks.size >= MAX_PENDING_FALLBACKS) {
        const first = pendingAckFallbacks.keys().next().value;
        if (first) pendingAckFallbacks.delete(first);
    }
    pendingAckFallbacks.set(key, { ...payload, createdAt: Date.now() });
}

function takePendingAckFallback(id) {
    if (!id) return null;
    const key = String(id);
    const entry = pendingAckFallbacks.get(key) || null;
    pendingAckFallbacks.delete(key);
    if (entry && Date.now() - entry.createdAt > 60000) return null;
    return entry;
}

function buildMenuQuoted(sock, subtitle = '', fallback = undefined) {
    try {
        const raw = sock?.user?.id || sock?.authState?.creds?.me?.id || '0';
        const digits = String(raw).split(':')[0].split('@')[0].replace(/\D/g, '') || '0';
        const jid = `${digits}@s.whatsapp.net`;
        const label = subtitle ? `${config.store.name} · ${subtitle}` : config.store.name;
        return {
            key: { participant: jid, remoteJid: 'status@broadcast' },
            message: {
                orderMessage: {
                    itemCount: 1,
                    status: 1,
                    surface: 1,
                    message: `❀ ${label}`,
                    sellerJid: jid,
                },
            },
        };
    } catch {
        return fallback;
    }
}

function formatFallbackText({ title = '', body = '', buttons = [], rows = [] }) {
    const lines = [title ? `*${title}*` : '', body].filter(Boolean);
    if (Array.isArray(rows) && rows.length) {
        lines.push('', '*Pilihan Menu:*');
        rows.slice(0, 12).forEach((r, i) => {
            if (r?.title) lines.push(`${i + 1}. ${r.title}`);
        });
    }
    if (Array.isArray(buttons) && buttons.length) {
        lines.push('');
        buttons.forEach((b) => {
            try {
                const p = JSON.parse(b.buttonParamsJson || '{}');
                if (p.display_text) {
                    lines.push(p.url ? `• ${p.display_text}: ${p.url}` : `• ${p.display_text}`);
                }
            } catch {}
        });
    }
    return lines.join('\n').trim();
}

function unwrapMessageContainer(rawMessage) {
    let container = rawMessage;
    let mtype = getContentType(container) || Object.keys(container || {})[0] || '';
    for (let i = 0; i < 6 && mtype; i++) {
        if (mtype === 'protocolMessage' && container?.protocolMessage?.editedMessage) {
            container = container.protocolMessage.editedMessage;
            mtype = getContentType(container) || Object.keys(container || {})[0] || '';
            continue;
        }
        if (CONTAINER_WRAPPERS.includes(mtype) && container?.[mtype]?.message) {
            container = container[mtype].message;
            mtype = getContentType(container) || Object.keys(container || {})[0] || '';
            continue;
        }
        break;
    }
    return { mtype, msg: mtype ? container?.[mtype] : null, container };
}

const stripZeroWidth = (val) => String(val || '').replace(/[\u200B-\u200F\uFEFF]/g, '').trim();

const formatRp = (n) => 'Rp ' + (Number(n) || 0).toLocaleString('id-ID');
const formatWIB = (ms) => {
    if (!ms) return '-';
    return (
        new Date(Number(ms)).toLocaleString('id-ID', {
            timeZone: 'Asia/Jakarta',
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        }) + ' WIB'
    );
};

const btnReply = (text, id) => ({
    name: 'quick_reply',
    buttonParamsJson: JSON.stringify({ display_text: String(text).slice(0, 60), id: String(id) }),
});

const btnUrl = (text, url) => ({
    name: 'cta_url',
    buttonParamsJson: JSON.stringify({
        display_text: String(text).slice(0, 60),
        url: String(url),
        merchant_url: String(url),
    }),
});

const btnCopy = (text, copyCode) => ({
    name: 'cta_copy',
    buttonParamsJson: JSON.stringify({
        display_text: String(text).slice(0, 60),
        id: crypto.randomBytes(4).toString('hex'),
        copy_code: String(copyCode),
    }),
});

/**
 * Mengirim kartu interaktif dengan tombol quick_reply / single_select / cta_url / cta_copy.
 * Otomatis fallback ke teks biasa bila relay interactive ditolak klien tertentu.
 */
async function sendButtons(sock, chatJid, options = {}) {
    const {
        title = '',
        subtitle = '',
        body = '',
        footer = `${config.store.name} · Instant Console`,
        buttons = [],
        rows = [],
        buttonTitle = 'Pilih Aksi',
        sectionTitle = 'Menu Cepat',
        imageBuffer = null,
        quoted = undefined,
    } = options;

    if (!chatJid) return null;

    let imageMessage = null;
    if (imageBuffer) {
        try {
            const media = await prepareWAMessageMedia({ image: imageBuffer }, { upload: sock.waUploadToServer });
            imageMessage = media.imageMessage;
        } catch {}
    }

    const flowButtons = [];
    if (Array.isArray(rows) && rows.length > 0) {
        flowButtons.push({
            name: 'single_select',
            buttonParamsJson: JSON.stringify({
                title: buttonTitle,
                sections: [{ title: sectionTitle, rows: rows.slice(0, 40) }],
            }),
        });
    }
    if (Array.isArray(buttons) && buttons.length > 0) {
        flowButtons.push(...buttons.filter(Boolean).slice(0, 6));
    }

    const selfJid = sock.user?.id || sock.authState?.creds?.me?.id || '';
    const mentionTarget = quoted?.key?.participant || quoted?.key?.remoteJid || chatJid;
    const safeQuoted = buildMenuQuoted(sock, subtitle || title || sectionTitle, quoted) || quoted;
    const genOpts = safeQuoted ? { quoted: safeQuoted, ...(selfJid ? { userJid: selfJid } : {}) } : {};
    const bodyText = title ? `*${title}*\n\n${String(body || '')}` : String(body || '');
    const fallbackText = formatFallbackText({ title, body, buttons, rows });

    let pendingId = '';
    try {
        const msg = generateWAMessageFromContent(
            chatJid,
            {
                viewOnceMessage: {
                    message: {
                        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
                        interactiveMessage: proto.Message.InteractiveMessage.create({
                            body: proto.Message.InteractiveMessage.Body.create({ text: bodyText }),
                            footer: proto.Message.InteractiveMessage.Footer.create({ text: String(footer || '') }),
                            header: proto.Message.InteractiveMessage.Header.create({
                                title: '',
                                subtitle: '',
                                hasMediaAttachment: Boolean(imageMessage),
                                ...(imageMessage ? { imageMessage } : {}),
                            }),
                            nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                                buttons: flowButtons,
                            }),
                            contextInfo: {
                                mentionedJid: mentionTarget && !String(mentionTarget).endsWith('@g.us') ? [mentionTarget] : [],
                            },
                        }),
                    },
                },
            },
            genOpts
        );
        pendingId = msg?.key?.id || '';
        trackOutgoingId(pendingId);
        registerPendingAckFallback(pendingId, { chatJid, text: fallbackText, quoted: quoted || undefined });
        if (typeof sock.__zeroixCacheSent === 'function') sock.__zeroixCacheSent(msg);
        return await sock.relayMessage(chatJid, msg.message, { messageId: msg.key.id });
    } catch (err) {
        if (pendingId) takePendingAckFallback(pendingId);
        console.warn('[UI FALLBACK]', err?.message || err);
        const sent = await sock.sendMessage(chatJid, { text: fallbackText }, safeQuoted ? { quoted: safeQuoted } : {});
        trackOutgoingId(sent?.key?.id);
        if (typeof sock.__zeroixCacheSent === 'function') sock.__zeroixCacheSent(sent);
        return sent;
    }
}

/**
 * Normalisasi pesan masuk Baileys termasuk respons klik tombol interaktif / list / quick_reply.
 */
function parseIncomingMessage(sock, raw) {
    if (!raw || !raw.message || !raw.key) return null;
    const chat = raw.key.remoteJid || raw.key.remoteJidAlt || '';
    if (!chat || chat === 'status@broadcast' || chat.endsWith('@newsletter')) return null;

    const id = raw.key.id || '';
    const fromMe = Boolean(raw.key.fromMe);
    // Hanya anggap pesan bot jika ID berasal dari pesan keluar bot sendiri (jangan blokir 3EB0 WhatsApp Web / owner manusia)
    const isBaileys = Boolean(
        id &&
            (sentMessageIds.has(id) ||
                (fromMe && (id.startsWith('CLUTCH-') || (id.startsWith('BAE5') && id.length === 16))))
    );
    const isGroup = chat.endsWith('@g.us');

    const rawMeId = sock.user?.id || sock.authState?.creds?.me?.id || '';
    const rawMeLid = sock.user?.lid || sock.authState?.creds?.me?.lid || '';
    const botJid = rawMeId ? jidNormalizedUser(rawMeId).replace(/:\d+/g, '') : '';
    const botLid = rawMeLid ? jidNormalizedUser(rawMeLid).replace(/:\d+/g, '') : '';

    const rawSender = fromMe
        ? botJid || chat
        : raw.key.participantAlt || raw.key.participant || raw.participant || raw.key.senderPn || raw.key.remoteJidAlt || chat;
    const sender = jidNormalizedUser(rawSender).replace(/:\d+/g, '');
    const senderDigits = sender.split('@')[0].replace(/\D/g, '');
    const altJid = raw.key.senderPn || raw.key.participantAlt || raw.key.remoteJidAlt || '';
    const altDigits = altJid ? jidNormalizedUser(altJid).split('@')[0].replace(/\D/g, '') : '';

    const isOwner = Boolean(
        (botJid && sender === botJid) ||
            (botLid && (sender === botLid || chat === botLid)) ||
            config.whatsapp.ownerJids.includes(sender) ||
            config.whatsapp.ownerNumbers.includes(senderDigits) ||
            (altDigits && config.whatsapp.ownerNumbers.includes(altDigits))
    );

    const { mtype, msg, container } = unwrapMessageContainer(raw.message);

    let interactiveId = '';
    if (mtype === 'interactiveResponseMessage' || msg?.nativeFlowResponseMessage) {
        try {
            interactiveId = JSON.parse(msg?.nativeFlowResponseMessage?.paramsJson || '{}')?.id || '';
        } catch {}
    }

    const buttonId = stripZeroWidth(
        interactiveId ||
            msg?.selectedButtonId ||
            msg?.selectedId ||
            msg?.singleSelectReply?.selectedRowId ||
            container?.buttonsResponseMessage?.selectedButtonId ||
            container?.templateButtonReplyMessage?.selectedId ||
            container?.listResponseMessage?.singleSelectReply?.selectedRowId ||
            raw.message?.buttonsResponseMessage?.selectedButtonId ||
            raw.message?.templateButtonReplyMessage?.selectedId ||
            raw.message?.listResponseMessage?.singleSelectReply?.selectedRowId ||
            ''
    );

    const rawText =
        typeof msg === 'string'
            ? msg
            : msg?.text ||
              msg?.caption ||
              msg?.contentText ||
              msg?.hydratedContentText ||
              msg?.title ||
              msg?.name ||
              container?.conversation ||
              container?.extendedTextMessage?.text ||
              raw.message?.conversation ||
              raw.message?.extendedTextMessage?.text ||
              buttonId ||
              '';

    return {
        raw,
        id,
        chat,
        sender,
        senderDigits: altDigits || senderDigits,
        fromMe,
        isBaileys,
        isGroup,
        isOwner,
        buttonId,
        text: stripZeroWidth(rawText),
    };
}

module.exports = {
    formatRp,
    formatWIB,
    btnReply,
    btnUrl,
    btnCopy,
    sendButtons,
    parseIncomingMessage,
    trackOutgoingId,
    buildMenuQuoted,
    takePendingAckFallback,
};
