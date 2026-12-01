/*
 * ZeroixDark Page Loader & Session Guard
 * Menjaga guard sesi idle 5 jam, registrasi PWA service worker, dan transisi halaman ringkas.
 */
(function () {
    // Guard sesi idle 5 jam sebelum merender isi halaman privat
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

    const reduce = (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        || (() => {
            try {
                return localStorage.getItem('lite_mode') === 'true';
            } catch {
                return false;
            }
        })();
    if (reduce) return;

    const css = `
        #zxLoader { position: fixed; top: 0; left: 0; right: 0; height: 2px; z-index: 2147483000; background: transparent; pointer-events: none; transition: opacity 180ms ease; }
        #zxLoader.zx-hide { opacity: 0; }
        #zxLoader i { display: block; height: 100%; width: 32%; background: linear-gradient(90deg, #0ea5e9, #7dd3fc); transition: width 220ms ease; }
    `;

    const style = document.createElement('style');
    style.id = 'zxLoaderStyle';
    style.textContent = css;
    document.head.appendChild(style);

    const bar = document.createElement('div');
    bar.id = 'zxLoader';
    bar.setAttribute('aria-hidden', 'true');
    const fill = document.createElement('i');
    bar.appendChild(fill);
    (document.body || document.documentElement).appendChild(bar);

    let closed = false;
    function closeLoader() {
        if (closed) return;
        closed = true;
        fill.style.width = '100%';
        setTimeout(() => {
            bar.classList.add('zx-hide');
            setTimeout(() => bar.remove(), 200);
        }, 80);
    }

    if (document.readyState === 'complete') closeLoader();
    else window.addEventListener('load', closeLoader, { once: true });
    setTimeout(closeLoader, 2000);

    window.addEventListener('pageshow', (e) => {
        if (!e.persisted) return;
        document.querySelectorAll('#zxLoader').forEach(n => n.remove());
    });
})();
