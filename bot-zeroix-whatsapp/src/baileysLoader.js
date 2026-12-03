// src/baileysLoader.js - Loader aman @whiskeysockets/baileys (fallback jimp saat sharp native diblokir mount noexec)
'use strict';

const Module = require('module');

function loadBaileys() {
    try {
        require('sharp');
    } catch (err) {
        if (err && (err.code === 'ERR_DLOPEN_FAILED' || err.code === 'MODULE_NOT_FOUND' || /sharp/i.test(err.message))) {
            const jimp = require('jimp');
            const sharpFallback = function (input) {
                const opts = { w: null, h: null, fmt: 'jpeg' };
                const chain = {
                    resize(w, h) {
                        opts.w = w;
                        opts.h = h;
                        return chain;
                    },
                    jpeg() { opts.fmt = 'jpeg'; return chain; },
                    png() { opts.fmt = 'png'; return chain; },
                    webp() { opts.fmt = 'png'; return chain; },
                    async toBuffer() {
                        const img = await jimp.read(input);
                        if (opts.w || opts.h) img.resize(opts.w || jimp.AUTO, opts.h || jimp.AUTO);
                        return img.getBufferAsync(opts.fmt === 'png' ? jimp.MIME_PNG : jimp.MIME_JPEG);
                    },
                };
                return chain;
            };
            const origLoad = Module._load;
            Module._load = function (req, parent, isMain) {
                if (req === 'sharp') return sharpFallback;
                return origLoad.apply(this, arguments);
            };
        }
    }
    return require('@whiskeysockets/baileys');
}

module.exports = loadBaileys();
