/*
 * ZeroixDark Page Loader, Living Skeletons & Session Guard
 * Menjaga guard sesi idle 5 jam, registrasi PWA service worker, dan animasi loading terpadu.
 */
(function () {
    // 1. Guard sesi idle 5 jam sebelum merender isi halaman privat
    try {
        var TIMEOUT_5H_MS = 5 * 60 * 60 * 1000;
        var p = (window.location.pathname || '').toLowerCase();
        var isLoginPage = p.endsWith('/login.html') || p.endsWith('/login') || p === 'login.html';
        var lastActiveRaw = localStorage.getItem('zeroix_last_active');
        var hasAuth = !!(localStorage.getItem('panel_user_id') || localStorage.getItem('user_id') || localStorage.getItem('fzb_token'));

        if (hasAuth) {
            if (!lastActiveRaw) {
                try {
                    localStorage.setItem('zeroix_last_active', String(Date.now()));
                } catch {
                    // Storage diblokir di mode privat
                }
            } else {
                var lastActive = parseInt(lastActiveRaw, 10);
                var now = Date.now();
                if (!isNaN(lastActive) && (now - lastActive) >= TIMEOUT_5H_MS) {
                    var authKeys = [
                        'fzb_token', 'panel_user_id', 'user_id', 'user_id_ptero',
                        'panel_username', 'username', 'panel_role', 'role',
                        'panel_password', 'ptero_user_id', 'zeroix_last_active'
                    ];
                    for (var i = 0; i < authKeys.length; i++) {
                        try {
                            localStorage.removeItem(authKeys[i]);
                        } catch {
                            // Abaikan kegagalan hapus storage
                        }
                    }
                    try {
                        sessionStorage.setItem('zeroix_kick_reason', 'timeout_5h');
                        localStorage.setItem('zeroix_kick_reason', 'timeout_5h');
                    } catch {
                        // Abaikan kegagalan tulis penanda kick
                    }

                    if (!isLoginPage) {
                        window.location.replace('login.html');
                        return;
                    }
                }
            }
        }
    } catch {
        // Abaikan bila localStorage tidak tersedia
    }

    if (window.__zxLoader) return;
    window.__zxLoader = true;

    // 2. Registrasi PWA Service Worker
    try {
        if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
            window.addEventListener('load', function () {
                navigator.serviceWorker.register('/sw.js').catch(function () {
                    // Registrasi SW bersifat opsional
                });
            }, { once: true });
        }
    } catch {
        // Abaikan jika browser memblokir serviceWorker
    }

    // 3. Inject shared ZeroixDark Living Loader Stylesheet across every page
    var css = [
        '@keyframes zxSpinCW { to { transform: rotate(360deg); } }',
        '@keyframes zxSpinCCW { to { transform: rotate(-360deg); } }',
        '@keyframes zxCorePulse { 0%, 100% { transform: scale(0.82); opacity: 0.7; } 50% { transform: scale(1.12); opacity: 1; } }',
        '@keyframes zxShimmerSweep { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }',
        '@keyframes zxWaveDot { 0%, 80%, 100% { transform: translateY(0) scale(0.78); opacity: 0.4; } 40% { transform: translateY(-4px) scale(1.1); opacity: 1; } }',
        '@keyframes zxIndetSweep { 0% { transform: translateX(-110%); } 100% { transform: translateX(260%); } }',
        '@keyframes zxRadarPing { 0% { transform: scale(0.95); box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.55); } 70% { transform: scale(1.06); box-shadow: 0 0 0 10px rgba(56, 189, 248, 0); } 100% { transform: scale(0.95); box-shadow: 0 0 0 0 rgba(56, 189, 248, 0); } }',
        '@keyframes zxFadeRise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }',

        /* Top Page & Fetch Progress Beams */
        '#zxLoader { position: fixed; top: 0; left: 0; right: 0; height: 3px; z-index: 2147483000; background: rgba(14, 165, 233, 0.08); pointer-events: none; transition: opacity 240ms ease; }',
        '#zxLoader.zx-hide { opacity: 0; }',
        '#zxLoader i { position: relative; display: block; height: 100%; width: 14%; border-radius: 0 999px 999px 0; background: linear-gradient(90deg, #0284c7 0%, #38bdf8 65%, #bae6fd 100%); box-shadow: 0 0 12px rgba(56, 189, 248, 0.75); transition: width 260ms cubic-bezier(0.16, 1, 0.3, 1); }',
        '#zxLoader i::after { content: ""; position: absolute; right: 0; top: 50%; width: 8px; height: 8px; border-radius: 50%; transform: translate(50%, -50%); background: #e0f2fe; box-shadow: 0 0 12px 3px #38bdf8; }',

        '#zxNetLoader { position: fixed; top: 0; left: 0; right: 0; height: 2px; z-index: 2147482999; pointer-events: none; opacity: 0; overflow: hidden; transition: opacity 200ms ease; }',
        '#zxNetLoader.is-active { opacity: 1; }',
        '#zxNetLoader::after { content: ""; display: block; width: 36%; height: 100%; background: linear-gradient(90deg, transparent, #38bdf8, #bae6fd, transparent); box-shadow: 0 0 10px rgba(56, 189, 248, 0.65); animation: zxIndetSweep 1.15s cubic-bezier(0.4, 0, 0.2, 1) infinite; }',

        /* Dual-Ring Orbital Scanner */
        '.zx-orbital-wrap { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 26px 18px; text-align: center; }',
        '.zx-orbital { position: relative; width: 46px; height: 46px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }',
        '.zx-orbital.zx-orbital-sm { width: 28px; height: 28px; }',
        '.zx-orbital.zx-orbital-lg { width: 58px; height: 58px; }',
        '.zx-orbital::before, .zx-orbital::after { content: ""; position: absolute; inset: 0; border-radius: 50%; border: 2.5px solid transparent; }',
        '.zx-orbital::before { border-top-color: #38bdf8; border-right-color: rgba(56, 189, 248, 0.35); animation: zxSpinCW 0.95s linear infinite; filter: drop-shadow(0 0 6px rgba(56, 189, 248, 0.45)); }',
        '.zx-orbital::after { inset: 6px; border-bottom-color: #7dd3fc; border-left-color: rgba(125, 211, 252, 0.28); animation: zxSpinCCW 1.45s linear infinite; }',
        '.zx-orbital.zx-orbital-sm::after { inset: 4px; }',
        '.zx-orbital-core { width: 8px; height: 8px; border-radius: 50%; background: #38bdf8; box-shadow: 0 0 12px #38bdf8; animation: zxCorePulse 1.3s ease-in-out infinite; }',
        '.zx-orbital.zx-orbital-sm .zx-orbital-core { width: 5px; height: 5px; }',
        '.zx-orbital-title { font-size: 13.5px; font-weight: 700; color: #f1f5f9; letter-spacing: -0.01em; }',
        '.zx-orbital-sub { font-size: 12px; color: #94a3b8; max-width: 340px; line-height: 1.5; }',

        /* Inline Button & Ring Spinners */
        '.zx-btn-spinner { display: inline-block; width: 15px; height: 15px; border-radius: 50%; border: 2px solid rgba(255, 255, 255, 0.28); border-top-color: currentColor; border-right-color: currentColor; animation: zxSpinCW 0.72s linear infinite; flex-shrink: 0; vertical-align: middle; }',
        '.zx-btn-spinner-lg { width: 22px; height: 22px; border-width: 2.5px; }',

        /* Staggered Wave Dots */
        '.zx-wave-dots { display: inline-flex; align-items: center; gap: 4px; vertical-align: middle; }',
        '.zx-wave-dots i { display: inline-block; width: 5px; height: 5px; border-radius: 50%; background: #38bdf8; animation: zxWaveDot 1.15s ease-in-out infinite; font-style: normal; }',
        '.zx-wave-dots i:nth-child(2) { animation-delay: 0.16s; }',
        '.zx-wave-dots i:nth-child(3) { animation-delay: 0.32s; }',

        /* Slate Cloud Shimmer Skeletons */
        '.zx-skel { display: block; border-radius: 8px; background: linear-gradient(110deg, #101622 22%, #1d293e 45%, #101622 68%); background-size: 220% 100%; animation: zxShimmerSweep 1.35s ease-in-out infinite; }',
        '.zx-skel-pill { display: inline-block; width: 76px; height: 22px; border-radius: 999px; }',
        '.zx-skel-num { display: inline-block; width: 92px; height: 28px; border-radius: 8px; vertical-align: middle; }',
        '.zx-skel-line { height: 12px; width: 100%; border-radius: 6px; }',
        '.zx-skel-title { height: 17px; width: 72%; border-radius: 7px; }',
        '.zx-skel-card { display: flex; flex-direction: column; gap: 12px; padding: 20px; border-radius: 12px; border: 1px solid #1e293b; background: #101622; }',
        '.zx-skel-thumb { height: 118px; width: 100%; border-radius: 10px; }',
        '.zx-skel-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-top: 12px; border-top: 1px solid #1e293b; margin-top: auto; }',
        '.zx-skel-btn { height: 38px; width: 108px; border-radius: 9px; }',
        '.zx-skel-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-radius: 10px; border: 1px solid #1e293b; background: #0b1019; }',
        '.zx-skel-table-line { height: 14px; border-radius: 6px; margin: 4px 0; }',

        /* Sweeping Indeterminate Telemetry Bar */
        '.zx-bar-track { position: relative; overflow: hidden; background: #090d14; border-radius: 999px; }',
        '.zx-bar-sweep { position: absolute; inset: 0 auto 0 0; width: 42% !important; background: linear-gradient(90deg, transparent, #0ea5e9, #7dd3fc, transparent) !important; animation: zxIndetSweep 1.35s ease-in-out infinite; }',

        /* Live Checking Marker & Subtle Entrance */
        '.zx-marker-checking { background: #38bdf8 !important; animation: zxRadarPing 1.4s infinite !important; }',
        '.zx-badge-checking { border-color: rgba(56, 189, 248, 0.35) !important; color: #7dd3fc !important; background: rgba(14, 165, 233, 0.1) !important; }',
        '.zx-reveal { animation: zxFadeRise 260ms cubic-bezier(0.16, 1, 0.3, 1) both; }',

        /* Branded ZeroixDark Glassy Capsule Splash Overlay */
        '#zxSplash { position: fixed; inset: 0; z-index: 2147482900; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgba(6, 11, 22, 0.72); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); opacity: 1; transition: opacity 280ms cubic-bezier(0.22, 1, 0.36, 1), visibility 280ms ease; }',
        '#zxSplash.zx-splash-out { opacity: 0; visibility: hidden; pointer-events: none; }',
        '.zx-splash-pill { display: flex; align-items: center; gap: 14px; padding: 14px 20px; border-radius: 999px; background: linear-gradient(180deg, rgba(20, 34, 58, 0.92) 0%, rgba(10, 17, 31, 0.96) 100%); border: 1px solid rgba(56, 189, 248, 0.36); box-shadow: inset 0 1px 0 rgba(186, 230, 253, 0.18), 0 24px 56px rgba(0, 0, 0, 0.65); max-width: min(92vw, 380px); }',
        '.zx-splash-copy { display: flex; flex-direction: column; min-width: 0; }',
        '.zx-splash-title { font-family: "Plus Jakarta Sans", "Sora", system-ui, sans-serif; font-size: 13.5px; font-weight: 800; color: #f8fafc; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
        '.zx-splash-sub { font-family: "JetBrains Mono", monospace; font-size: 11px; color: #7dd3fc; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',

        /* Reduced motion & Lite mode safeguards */
        'body.lite-mode #zxLoader, body.lite-mode #zxNetLoader, body.lite-mode #zxSplash { display: none !important; }',
        'body.lite-mode .zx-orbital::before, body.lite-mode .zx-orbital::after, body.lite-mode .zx-orbital-core, body.lite-mode .zx-btn-spinner, body.lite-mode .zx-wave-dots i, body.lite-mode .zx-skel, body.lite-mode .zx-bar-sweep, body.lite-mode .zx-marker-checking, body.lite-mode .zx-reveal { animation: none !important; }',
        '@media (prefers-reduced-motion: reduce) { .zx-orbital::before, .zx-orbital::after, .zx-orbital-core, .zx-btn-spinner, .zx-wave-dots i, .zx-skel, .zx-bar-sweep, .zx-marker-checking, .zx-reveal, #zxNetLoader::after { animation: none !important; } }'
    ].join('\n');

    var style = document.createElement('style');
    style.id = 'zxLoaderStyle';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);

    // 4. Shared Helper API for all pages
    window.ZeroixLoader = {
        spinner: function (large) {
            return '<span class="zx-btn-spinner' + (large ? ' zx-btn-spinner-lg' : '') + '" aria-hidden="true"></span>';
        },
        dots: function () {
            return '<span class="zx-wave-dots" aria-hidden="true"><i></i><i></i><i></i></span>';
        },
        orbital: function (title, subtitle, size) {
            var cls = size === 'sm' ? ' zx-orbital-sm' : (size === 'lg' ? ' zx-orbital-lg' : '');
            return '<div class="zx-orbital-wrap" role="status" aria-live="polite">'
                + '<span class="zx-orbital' + cls + '" aria-hidden="true"><span class="zx-orbital-core"></span></span>'
                + (title ? '<div class="zx-orbital-title">' + title + '</div>' : '')
                + (subtitle ? '<div class="zx-orbital-sub">' + subtitle + '</div>' : '')
                + '</div>';
        },
        skeletonCards: function (count, withThumb) {
            var n = Math.max(1, count || 3);
            var out = '';
            for (var idx = 0; idx < n; idx++) {
                out += '<div class="zx-skel-card" aria-hidden="true">'
                    + (withThumb ? '<span class="zx-skel zx-skel-thumb"></span>' : '')
                    + '<span class="zx-skel zx-skel-pill"></span>'
                    + '<span class="zx-skel zx-skel-title"></span>'
                    + '<span class="zx-skel zx-skel-line" style="width:92%"></span>'
                    + '<span class="zx-skel zx-skel-line" style="width:68%"></span>'
                    + '<div class="zx-skel-foot"><span class="zx-skel" style="width:86px;height:20px;"></span><span class="zx-skel zx-skel-btn"></span></div>'
                    + '</div>';
            }
            return out;
        },
        skeletonRows: function (cols, rows) {
            var c = Math.max(1, cols || 4);
            var r = Math.max(1, rows || 4);
            var out = '';
            for (var ri = 0; ri < r; ri++) {
                out += '<tr>';
                for (var ci = 0; ci < c; ci++) {
                    var w = ci === 0 ? '78%' : (ci === c - 1 ? '60%' : '86%');
                    out += '<td><span class="zx-skel zx-skel-table-line" style="width:' + w + '"></span></td>';
                }
                out += '</tr>';
            }
            return out;
        },
        setBtn: function (btn, label) {
            if (!btn) return;
            if (!btn.dataset.zxOrigHtml) btn.dataset.zxOrigHtml = btn.innerHTML;
            btn.disabled = true;
            btn.innerHTML = this.spinner(false) + ' <span>' + (label || 'Memproses...') + '</span>';
        },
        resetBtn: function (btn) {
            if (!btn) return;
            btn.disabled = false;
            if (btn.dataset.zxOrigHtml) {
                btn.innerHTML = btn.dataset.zxOrigHtml;
                delete btn.dataset.zxOrigHtml;
            }
        }
    };

    var reduce = (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        || (function () {
            try {
                return localStorage.getItem('lite_mode') === 'true';
            } catch {
                return false;
            }
        })();
    if (reduce) return;

    // 5. Animated Top Page Progress Bar + Incremental Trickle
    var bar = document.createElement('div');
    bar.id = 'zxLoader';
    bar.setAttribute('aria-hidden', 'true');
    var fill = document.createElement('i');
    bar.appendChild(fill);
    (document.body || document.documentElement).appendChild(bar);

    var netBar = document.createElement('div');
    netBar.id = 'zxNetLoader';
    netBar.setAttribute('aria-hidden', 'true');
    (document.body || document.documentElement).appendChild(netBar);

    var splashEl = null;
    var splashHideTimer = null;

    function buildSplash(label, sub) {
        if (splashEl && splashEl.parentNode) {
            var t = splashEl.querySelector('.zx-splash-title');
            var s = splashEl.querySelector('.zx-splash-sub');
            if (t && label) t.textContent = label;
            if (s && sub) s.textContent = sub;
            splashEl.classList.remove('zx-splash-out');
            return splashEl;
        }
        var el = document.createElement('div');
        el.id = 'zxSplash';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.innerHTML = '<div class="zx-splash-pill">'
            + '<span class="zx-orbital zx-orbital-sm" aria-hidden="true"><span class="zx-orbital-core"></span></span>'
            + '<div class="zx-splash-copy">'
            + '<span class="zx-splash-title">ZeroixDark Control</span>'
            + '<span class="zx-splash-sub">Memuat antarmuka...</span>'
            + '</div></div>';
        if (label) el.querySelector('.zx-splash-title').textContent = label;
        if (sub) el.querySelector('.zx-splash-sub').textContent = sub;
        (document.body || document.documentElement).appendChild(el);
        splashEl = el;
        return el;
    }

    function hideSplashOverlay(immediate) {
        if (!splashEl) return;
        clearTimeout(splashHideTimer);
        if (immediate) {
            if (splashEl.parentNode) splashEl.remove();
            return;
        }
        splashEl.classList.add('zx-splash-out');
        setTimeout(function () {
            if (splashEl && splashEl.classList.contains('zx-splash-out') && splashEl.parentNode) {
                splashEl.remove();
            }
        }, 300);
    }

    // Expose showSplash / hideSplash inside ZeroixLoader
    var manualSplash = false;
    window.ZeroixLoader.showSplash = function (label, sub) {
        if (reduce) return;
        manualSplash = true;
        clearTimeout(splashHideTimer);
        buildSplash(label || 'ZeroixDark', sub || 'Menyiapkan data...');
    };
    window.ZeroixLoader.hideSplash = function () {
        manualSplash = false;
        hideSplashOverlay(false);
    };

    var pathLower = (window.location.pathname || '/').toLowerCase();
    var isSplashRoute = /\/(dashboard|store|status|inbox|manage_)/.test(pathLower) || pathLower === '/' || pathLower === '/index.html';
    var splashStartedAt = Date.now();
    if (isSplashRoute) {
        var routeSub = pathLower.includes('dashboard') ? 'Sinkronisasi Control Center...'
            : pathLower.includes('store') ? 'Memuat katalog & node QRIS...'
            : pathLower.includes('status') ? 'Mengecek kesiapan server...'
            : pathLower.includes('inbox') ? 'Membuka Kotak Masukan...'
            : pathLower.includes('manage_') ? 'Menyiapkan panel kelola...'
            : 'Menyiapkan platform ZeroixDark...';
        buildSplash('ZeroixDark', routeSub);
        setTimeout(function () { if (!manualSplash) hideSplashOverlay(false); }, 1800);
    }

    var progress = 16;
    var closed = false;
    var trickleTimer = null;

    function startTrickle() {
        clearInterval(trickleTimer);
        fill.style.width = progress + '%';
        trickleTimer = setInterval(function () {
            if (closed) return clearInterval(trickleTimer);
            progress = progress < 72 ? progress + 12 : Math.min(92, progress + 3);
            fill.style.width = progress + '%';
        }, 160);
    }

    function closeLoader() {
        if (closed) return;
        closed = true;
        clearInterval(trickleTimer);
        fill.style.width = '100%';
        if (!manualSplash) {
            var elapsed = Date.now() - splashStartedAt;
            var minShowMs = 520;
            var waitSplash = isSplashRoute ? Math.max(0, minShowMs - elapsed) : 0;
            clearTimeout(splashHideTimer);
            splashHideTimer = setTimeout(function () { if (!manualSplash) hideSplashOverlay(false); }, waitSplash);
        }
        setTimeout(function () {
            bar.classList.add('zx-hide');
            setTimeout(function () {
                if (bar.parentNode) bar.remove();
            }, 240);
        }, 110);
    }

    startTrickle();
    if (document.readyState === 'complete') closeLoader();
    else window.addEventListener('load', closeLoader, { once: true });
    setTimeout(closeLoader, 2400);

    // Trigger page progress bar & orbital capsule splash again when clicking same-origin links
    document.addEventListener('click', function (ev) {
        if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        var anchor = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
        if (!anchor) return;
        var href = anchor.getAttribute('href') || '';
        if (!href || href.startsWith('#') || href.startsWith('javascript:') || anchor.target === '_blank') return;
        try {
            var targetUrl = new URL(anchor.href, window.location.href);
            if (targetUrl.origin !== window.location.origin) return;
            if (targetUrl.pathname === window.location.pathname && targetUrl.search === window.location.search && targetUrl.hash) return;
            closed = false;
            progress = 28;
            bar.classList.remove('zx-hide');
            if (!bar.parentNode) (document.body || document.documentElement).appendChild(bar);
            startTrickle();
            buildSplash('ZeroixDark', 'Membuka halaman...');
        } catch {
            // Abaikan URL tidak valid
        }
    });

    // Lightweight background network fetch pulse bar
    if (typeof window.fetch === 'function') {
        var origFetch = window.fetch;
        var activeFetches = 0;
        var netShowTimer = null;
        window.fetch = function () {
            activeFetches++;
            if (activeFetches === 1) {
                clearTimeout(netShowTimer);
                netShowTimer = setTimeout(function () {
                    if (activeFetches > 0 && closed) netBar.classList.add('is-active');
                }, 120);
            }
            return origFetch.apply(this, arguments).finally(function () {
                activeFetches = Math.max(0, activeFetches - 1);
                if (activeFetches === 0) {
                    clearTimeout(netShowTimer);
                    netBar.classList.remove('is-active');
                }
            });
        };
    }

    window.addEventListener('pageshow', function (e) {
        if (!e.persisted) return;
        document.querySelectorAll('#zxLoader, #zxSplash').forEach(function (n) { n.remove(); });
        netBar.classList.remove('is-active');
    });
})();
