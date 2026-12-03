// src/baileysLoader.js - Muat @whiskeysockets/baileys ringan tanpa wajib modul berat opsional (sharp / fluent-ffmpeg)
'use strict';

const Module = require('module');

function needsGuard(modName) {
    try {
        require(modName);
        return false;
    } catch {
        return true;
    }
}

function patchLidMessageFallback() {
    try {
        const decodeMod = require('@whiskeysockets/baileys/lib/Utils/decode-wa-message');
        if (!decodeMod || typeof decodeMod.decryptMessageNode !== 'function' || decodeMod.__zeroixLidPatched) {
            return;
        }
        const origDecrypt = decodeMod.decryptMessageNode;
        decodeMod.decryptMessageNode = function wrappedDecryptMessageNode(stanza, ...rest) {
            const attrs = stanza && stanza.attrs;
            if (attrs) {
                if (typeof attrs.from === 'string' && attrs.from.endsWith('@lid') && !attrs.sender_pn && !attrs.peer_recipient_pn) {
                    attrs.peer_recipient_pn = attrs.from;
                }
                if (typeof attrs.participant === 'string' && attrs.participant.endsWith('@lid') && !attrs.participant_pn) {
                    attrs.participant_pn = attrs.participant;
                }
            }
            return origDecrypt.call(this, stanza, ...rest);
        };
        decodeMod.__zeroixLidPatched = true;
    } catch {}
}

function loadBaileys() {
    const missingSharp = needsGuard('sharp');
    const missingFfmpeg = needsGuard('fluent-ffmpeg');

    if (missingSharp || missingFfmpeg) {
        const noopChain = new Proxy(() => noopChain, {
            get: (_, prop) => (prop === 'then' ? undefined : noopChain),
            apply: () => noopChain,
        });
        const origLoad = Module._load;
        Module._load = function (req) {
            if (missingSharp && req === 'sharp') return noopChain;
            if (missingFfmpeg && req === 'fluent-ffmpeg') return noopChain;
            return origLoad.apply(this, arguments);
        };
    }
    patchLidMessageFallback();
    return require('@whiskeysockets/baileys');
}

module.exports = loadBaileys();
