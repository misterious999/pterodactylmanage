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
    return require('@whiskeysockets/baileys');
}

module.exports = loadBaileys();
