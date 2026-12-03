// src/waUi.js - Builder Tombol Interaktif & Parser Pesan untuk @whiskeysockets/baileys (github:RahmadTenpoles/baileys)
'use strict';

const crypto = require('crypto');
const {
    generateWAMessageFromContent,
    prepareWAMessageMedia,
    getContentType,
    jidNormalizedUser,
    proto,
} = require('@whiskeysockets/baileys');
const config = require('./config');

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

    try {
        const msg = generateWAMessageFromContent(
            chatJid,
            {
                viewOnceMessage: {
                    message: {
                        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
                        interactiveMessage: proto.Message.InteractiveMessage.create({
                            body: proto.Message.InteractiveMessage.Body.create({ text: String(body || '') }),
                            footer: proto.Message.InteractiveMessage.Footer.create({ text: String(footer || '') }),
                            header: proto.Message.InteractiveMessage.Header.create({
                                title: String(title || ''),
                                subtitle: String(subtitle || ''),
                                hasMediaAttachment: Boolean(imageMessage),
                                ...(imageMessage ? { imageMessage } : {}),
                            }),
                            nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                                buttons: flowButtons,
                            }),
                        }),
                    },
                },
            },
            quoted ? { quoted } : {}
        );
        return await sock.relayMessage(chatJid, msg.message, { messageId: msg.key.id });
    } catch {
        const fallbackLines = [title ? `*${title}*` : '', body].filter(Boolean);
        if (buttons.length) {
            fallbackLines.push('');
            buttons.forEach((b) => {
                try {
                    const p = JSON.parse(b.buttonParamsJson || '{}');
                    if (p.display_text) fallbackLines.push(`• ${p.display_text}`);
                } catch {}
            });
        }
        return sock.sendMessage(chatJid, { text: fallbackLines.join('\n') }, quoted ? { quoted } : {});
    }
}

/**
 * Normalisasi pesan masuk Baileys termasuk respons klik tombol interaktif / list / quick_reply.
 */
function parseIncomingMessage(sock, raw) {
    if (!raw || !raw.message || !raw.key) return null;
    const chat = raw.key.remoteJid || '';
    if (!chat || chat === 'status@broadcast' || chat.endsWith('@newsletter')) return null;

    const id = raw.key.id || '';
    const isBaileys = Boolean(
        id && ((id.startsWith('BAE5') && id.length === 16) || (id.startsWith('3EB0') && id.length === 22))
    );
    const fromMe = Boolean(raw.key.fromMe);
    const isGroup = chat.endsWith('@g.us');

    const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id).replace(/:\d+/g, '') : '';
    const rawSender = fromMe ? botJid || chat : raw.key.participant || raw.participant || chat;
    const sender = jidNormalizedUser(rawSender).replace(/:\d+/g, '');
    const senderDigits = sender.split('@')[0].replace(/\D/g, '');
    const isOwner = Boolean(sender === botJid || config.whatsapp.ownerJids.includes(sender) || config.whatsapp.ownerNumbers.includes(senderDigits));

    const mtype = getContentType(raw.message) || Object.keys(raw.message)[0];
    let msg = raw.message[mtype];
    if (
        mtype === 'viewOnceMessage' ||
        mtype === 'viewOnceMessageV2' ||
        mtype === 'viewOnceMessageV2Extension' ||
        mtype === 'ephemeralMessage' ||
        mtype === 'documentWithCaptionMessage'
    ) {
        const inner = msg?.message;
        const innerType = inner ? getContentType(inner) || Object.keys(inner)[0] : null;
        if (inner && innerType) msg = inner[innerType];
    }

    let interactiveId = '';
    if (mtype === 'interactiveResponseMessage' || msg?.nativeFlowResponseMessage) {
        try {
            interactiveId = JSON.parse(msg?.nativeFlowResponseMessage?.paramsJson || '{}')?.id || '';
        } catch {}
    }

    const buttonId =
        interactiveId ||
        raw.message?.buttonsResponseMessage?.selectedButtonId ||
        raw.message?.templateButtonReplyMessage?.selectedId ||
        raw.message?.listResponseMessage?.singleSelectReply?.selectedRowId ||
        '';

    const text =
        raw.message?.conversation ||
        msg?.text ||
        msg?.caption ||
        (mtype === 'extendedTextMessage' && msg?.text) ||
        buttonId ||
        '';

    return {
        raw,
        id,
        chat,
        sender,
        senderDigits,
        fromMe,
        isBaileys,
        isGroup,
        isOwner,
        buttonId: String(buttonId || '').trim(),
        text: String(text || '').trim(),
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
};
