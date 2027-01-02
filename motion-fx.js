/*
 * ZeroixDark Motion & Modern UX Orchestrator
 * Mengelola GSAP + ScrollTrigger, Lenis Smooth Scroll, Motion spring physics,
 * Toast Notification, Floating Back-to-Top, dan Command Palette (Ctrl+K / ⌘K).
 */
(function () {
    'use strict';

    if (window.__zxMotionInit) return;
    window.__zxMotionInit = true;

    var lenisInstance = null;
    var tickerCb = null;
    var modalObserver = null;
    var liteObserver = null;

    function isMotionDisabled() {
        var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        var lite = document.body && document.body.classList.contains('lite-mode');
        try {
            if (localStorage.getItem('lite_mode') === 'true') lite = true;
        } catch {
            // Storage diblokir di mode privat
        }
        return !!(reduced || lite);
    }

    function hasOpenModal() {
        if (document.querySelector('.pay-overlay.show')) return true;
        if (document.querySelector('#zxCmdPalette.is-open')) return true;
        var promo = document.getElementById('promoIntro');
        if (promo && !promo.classList.contains('promo-hidden')) return true;
        var sysModals = document.querySelectorAll('.system-modal-overlay');
        for (var i = 0; i < sysModals.length; i++) {
            var st = window.getComputedStyle(sysModals[i]);
            if (st.display !== 'none' && st.visibility !== 'hidden') return true;
        }
        return false;
    }

    function syncLenisModalState() {
        if (!lenisInstance) return;
        if (hasOpenModal()) lenisInstance.stop();
        else lenisInstance.start();
    }

    function injectSharedStyles() {
        if (document.getElementById('zxFxStyle')) return;
        var style = document.createElement('style');
        style.id = 'zxFxStyle';
        style.textContent = [
            'html.lenis, html.lenis body { height: auto; }',
            '.lenis.lenis-smooth { scroll-behavior: auto !important; }',
            '.lenis.lenis-smooth [data-lenis-prevent] { overscroll-behavior: contain; }',
            '.lenis.lenis-stopped { overflow: hidden; }',

            /* Floating Kotak Masukan (Glassy V10 Capsule) & Back-to-Top */
            '#zxKotakMasukanFab { position: fixed; right: max(16px, env(safe-area-inset-right)); bottom: max(18px, env(safe-area-inset-bottom)); z-index: 9490; min-height: 44px; padding: 10px 16px; border-radius: 999px; border: 1px solid rgba(56, 189, 248, 0.42); background: linear-gradient(180deg, rgba(20, 34, 58, 0.86) 0%, rgba(10, 17, 31, 0.94) 100%); backdrop-filter: blur(18px) saturate(140%); -webkit-backdrop-filter: blur(18px) saturate(140%); color: #f8fafc; box-shadow: inset 0 1px 0 rgba(186, 230, 253, 0.18), 0 14px 32px rgba(0, 0, 0, 0.52); display: inline-flex; align-items: center; justify-content: center; gap: 8px; font-family: "Plus Jakarta Sans", "Sora", system-ui, sans-serif; font-size: 13px; font-weight: 700; text-decoration: none; cursor: pointer; transition: transform 150ms ease, filter 150ms ease, border-color 150ms ease, box-shadow 150ms ease; }',
            '#zxKotakMasukanFab svg { color: #38bdf8; }',
            '#zxKotakMasukanFab.zx-fab-left { right: auto; left: max(18px, env(safe-area-inset-left)); }',
            'body.lite-mode #zxKotakMasukanFab { background: #101622; backdrop-filter: none; -webkit-backdrop-filter: none; }',
            '#zxKotakMasukanFab:hover { filter: brightness(1.08); border-color: #7dd3fc; transform: translateY(-2px); color: #ffffff; box-shadow: inset 0 1px 0 rgba(186, 230, 253, 0.24), 0 16px 36px rgba(14, 165, 233, 0.22); }',
            '#zxKotakMasukanFab:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }',
            '#zxKotakMasukanFab svg { width: 18px; height: 18px; flex-shrink: 0; }',
            '@media (max-width: 520px) { #zxKotakMasukanFab { padding: 10px 13px; font-size: 12px; gap: 6px; } }',
            '#zxBackToTop { position: fixed; right: max(16px, env(safe-area-inset-right)); bottom: calc(max(18px, env(safe-area-inset-bottom)) + 56px); z-index: 9500; width: 44px; height: 44px; border-radius: 10px; border: 1px solid #334155; background: #101622; color: #38bdf8; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 10px 24px rgba(0, 0, 0, 0.45); display: inline-flex; align-items: center; justify-content: center; font-size: 18px; cursor: pointer; opacity: 0; pointer-events: none; transform: translateY(12px) scale(0.92); transition: opacity 180ms ease, transform 200ms ease, border-color 150ms ease; }',
            '#zxBackToTop.is-visible { opacity: 1; pointer-events: auto; transform: translateY(0) scale(1); }',
            '#zxBackToTop:hover { border-color: #38bdf8; color: #bae6fd; background: #172030; }',
            '#zxBackToTop:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }',

            /* Global Non-Blocking Toast */
            '#zxToastStack { position: fixed; left: 50%; bottom: max(20px, env(safe-area-inset-bottom)); transform: translateX(-50%); z-index: 1000010; display: flex; flex-direction: column; align-items: center; gap: 8px; width: min(380px, calc(100vw - 32px)); pointer-events: none; }',
            '.zx-toast { pointer-events: auto; display: inline-flex; align-items: center; gap: 10px; width: 100%; padding: 11px 14px; border-radius: 10px; border: 1px solid #334155; background: #101622; color: #f8fafc; font-family: "Plus Jakarta Sans", "Sora", system-ui, sans-serif; font-size: 13px; font-weight: 600; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 16px 36px rgba(0, 0, 0, 0.55); }',
            '.zx-toast i { font-size: 17px; flex-shrink: 0; color: #38bdf8; }',
            '.zx-toast.is-success i { color: #34d399; }',
            '.zx-toast.is-error i { color: #f87171; }',
            '.zx-toast.is-warning i { color: #fbbf24; }',

            /* Command Palette (Ctrl+K / Cmd+K) */
            '#zxCmdPalette { position: fixed; inset: 0; z-index: 1000000; background: rgba(7, 10, 16, 0.80); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); display: none; align-items: flex-start; justify-content: center; padding: min(12vh, 92px) 16px 24px; }',
            '#zxCmdPalette.is-open { display: flex; }',
            '.zx-cmd-box { width: 100%; max-width: 540px; border-radius: 14px; border: 1px solid #334155; background: #101622; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 28px 60px rgba(0, 0, 0, 0.68); overflow: hidden; font-family: "Plus Jakarta Sans", "Sora", system-ui, sans-serif; }',
            '.zx-cmd-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid #1e293b; }',
            '.zx-cmd-head i { color: #38bdf8; font-size: 18px; flex-shrink: 0; }',
            '.zx-cmd-input { flex: 1; min-width: 0; background: transparent; border: none; outline: none; color: #f8fafc; font-family: inherit; font-size: 14.5px; font-weight: 500; min-height: 36px; }',
            '.zx-cmd-input::placeholder { color: #64748b; }',
            '.zx-cmd-esc { font-family: "JetBrains Mono", monospace; font-size: 11px; color: #94a3b8; background: #172030; border: 1px solid #1e293b; padding: 6px 10px; border-radius: 8px; cursor: pointer; min-height: 44px; min-width: 44px; }',
            '.zx-cmd-list { max-height: min(56dvh, 380px); overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }',
            '.zx-cmd-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; text-align: left; min-height: 46px; padding: 10px 12px; border-radius: 9px; border: 1px solid transparent; background: transparent; color: #f8fafc; font-family: inherit; cursor: pointer; text-decoration: none; transition: background-color 120ms ease, border-color 120ms ease; }',
            '.zx-cmd-item:hover, .zx-cmd-item.is-active { background: #172030; border-color: #38bdf8; }',
            '.zx-cmd-left { display: flex; align-items: center; gap: 10px; min-width: 0; }',
            '.zx-cmd-left i { width: 28px; height: 28px; border-radius: 7px; background: #090d14; border: 1px solid #1e293b; color: #38bdf8; display: inline-flex; align-items: center; justify-content: center; font-size: 15px; flex-shrink: 0; }',
            '.zx-cmd-title { font-size: 13.5px; font-weight: 600; color: #f8fafc; display: block; }',
            '.zx-cmd-sub { font-size: 11.5px; color: #94a3b8; display: block; }',
            '.zx-cmd-tag { font-family: "JetBrains Mono", monospace; font-size: 10.5px; font-weight: 700; color: #bae6fd; background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.28); padding: 3px 7px; border-radius: 6px; flex-shrink: 0; }',
            '.zx-cmd-empty { padding: 24px 14px; text-align: center; color: #94a3b8; font-size: 13px; }',
            '.zx-cmd-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 9px 14px; border-top: 1px solid #1e293b; background: #090d14; font-size: 11px; color: #94a3b8; font-family: "JetBrains Mono", monospace; }',
            '.zx-cmd-trigger { display: inline-flex; align-items: center; gap: 8px; min-height: 42px; padding: 8px 12px; border-radius: 10px; border: 1px solid #263449; background: #101622; color: #cbd5e1; font-family: "Plus Jakarta Sans", "Sora", system-ui, sans-serif; font-size: 12.5px; font-weight: 600; cursor: pointer; transition: border-color 150ms ease, color 150ms ease, background-color 150ms ease; }',
            '.zx-cmd-trigger:hover { border-color: #38bdf8; color: #f8fafc; background: #172030; }',
            '.zx-cmd-trigger kbd { font-family: "JetBrains Mono", monospace; font-size: 10.5px; padding: 2px 6px; border-radius: 5px; background: #172030; border: 1px solid #334155; color: #bae6fd; }',
            '@media (max-width: 760px) { .zx-cmd-trigger kbd, .zx-cmd-foot { display: none; } }',
            '@media (prefers-reduced-motion: reduce) { #zxBackToTop, .zx-toast, .zx-cmd-box { transition: none !important; } }'
        ].join('\n');
        (document.head || document.documentElement).appendChild(style);
    }

    function destroyLenis() {
        if (tickerCb && window.gsap) {
            window.gsap.ticker.remove(tickerCb);
            tickerCb = null;
        }
        if (lenisInstance) {
            lenisInstance.destroy();
            lenisInstance = null;
        }
    }

    function shouldUseLenis() {
        var p = (window.location.pathname || '/').toLowerCase();
        var allowed = [
            '/', '/index.html',
            '/store', '/store.html',
            '/status', '/status.html',
            '/privasi', '/privasi.html',
            '/syarat-ketentuan', '/syarat-ketentuan.html'
        ];
        return allowed.indexOf(p) >= 0;
    }

    function initLenis() {
        if (!shouldUseLenis() || typeof window.Lenis !== 'function') return;

        lenisInstance = new window.Lenis({
            duration: 1.05,
            easing: function (t) { return Math.min(1, 1.001 - Math.pow(2, -10 * t)); },
            smoothWheel: true,
            touchMultiplier: 1.35
        });

        var preventSelectors = '.pay-overlay, .pay-box, .nav-links, .store-nav-drawer, .system-modal-overlay, #promoIntro, #zxCmdPalette, .zx-cmd-list';
        document.querySelectorAll(preventSelectors).forEach(function (el) {
            el.setAttribute('data-lenis-prevent', '');
        });

        if (window.ScrollTrigger) {
            lenisInstance.on('scroll', window.ScrollTrigger.update);
        }

        if (window.gsap) {
            tickerCb = function (time) {
                if (lenisInstance) lenisInstance.raf(time * 1000);
            };
            window.gsap.ticker.add(tickerCb);
            window.gsap.ticker.lagSmoothing(0);
        } else {
            var rafLoop = function (time) {
                if (!lenisInstance) return;
                lenisInstance.raf(time);
                requestAnimationFrame(rafLoop);
            };
            requestAnimationFrame(rafLoop);
        }

        document.addEventListener('click', function (ev) {
            if (!lenisInstance || ev.defaultPrevented) return;
            var a = ev.target && ev.target.closest ? ev.target.closest('a[href^="#"]') : null;
            if (!a) return;
            var hash = a.getAttribute('href');
            if (!hash || hash === '#') return;
            var target = document.querySelector(hash);
            if (!target) return;
            ev.preventDefault();
            lenisInstance.scrollTo(target, { offset: -84 });
        });

        syncLenisModalState();
    }

    function animateBatch(selector, yOffset, staggerStep) {
        if (!window.gsap || !window.ScrollTrigger) return;
        var nodes = document.querySelectorAll(selector);
        if (!nodes.length) return;
        window.ScrollTrigger.batch(nodes, {
            start: 'top 92%',
            once: true,
            onEnter: function (batch) {
                window.gsap.from(batch, {
                    opacity: 0,
                    y: yOffset || 22,
                    duration: 0.56,
                    stagger: staggerStep || 0.055,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity'
                });
            }
        });
    }

    function initGsap() {
        var gsap = window.gsap;
        if (!gsap) return;
        if (window.ScrollTrigger) {
            gsap.registerPlugin(window.ScrollTrigger);
        }

        var heroTargets = [];
        if (document.querySelector('.hero')) {
            heroTargets = ['.hero h1', '.hero .lead', '.hero .ctas', '.hero .spec-strip', '.cluster-panel'];
        } else if (document.querySelector('.store-hero')) {
            heroTargets = ['.store-hero-badge', '.store-hero h1', '.store-hero p', '.store-stats-row', '.specs-grid .spec-card'];
        } else if (document.getElementById('statusGrid')) {
            heroTargets = ['.summary-banner', '#statusGrid .node-card'];
        } else if (document.querySelector('.login-stage') || document.querySelector('.login-box')) {
            heroTargets = ['.login-showcase', '.login-box'];
        } else if (document.querySelector('.stats-grid')) {
            heroTargets = ['.page-header', '.stats-grid .stat-card'];
        } else if (document.querySelector('.doc-card')) {
            heroTargets = ['main h1', 'main .meta', '.doc-card'];
        }

        if (heroTargets.length) {
            var present = [];
            heroTargets.forEach(function (sel) {
                document.querySelectorAll(sel).forEach(function (el) {
                    present.push(el);
                });
            });
            if (present.length) {
                gsap.from(present, {
                    opacity: 0,
                    y: 20,
                    duration: 0.58,
                    stagger: 0.065,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity'
                });
            }
        }

        animateBatch('section .h2, section .sub', 16, 0.05);
        animateBatch('.service-card, .flow-step, .stack-item, .faq, .contact, .compare-card', 22, 0.055);
        animateBatch('.store-toolbar, .category-filter', 16, 0.05);
        animateBatch('.menu-grid .menu-card', 20, 0.05);
    }

    function springPressEffect() {
        var Motion = window.Motion;
        if (!Motion || typeof Motion.animate !== 'function') return;

        var interactiveSel = '.btn, .btn-beli, .btn-category, .btn-renew-quick, .btn-top, .menu-card, .btn-submit, .btn-cta, .buy, .zx-cmd-trigger';
        var activeEl = null;

        document.addEventListener('pointerdown', function (ev) {
            if (isMotionDisabled() || ev.button > 0) return;
            var el = ev.target && ev.target.closest ? ev.target.closest(interactiveSel) : null;
            if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
            activeEl = el;
            Motion.animate(el, { scale: 0.965 }, { duration: 0.12 });
        }, { passive: true });

        var release = function () {
            if (!activeEl) return;
            var el = activeEl;
            activeEl = null;
            Motion.animate(el, { scale: 1 }, { type: 'spring', stiffness: 520, damping: 28 });
        };

        document.addEventListener('pointerup', release, { passive: true });
        document.addEventListener('pointercancel', release, { passive: true });
        document.addEventListener('pointerout', function (ev) {
            if (!activeEl) return;
            if (ev.target === activeEl && (!ev.relatedTarget || !activeEl.contains(ev.relatedTarget))) {
                release();
            }
        }, { passive: true });
        window.addEventListener('blur', release, { passive: true });
    }

    function popModal(box) {
        if (!box || isMotionDisabled()) return;
        if (window.Motion && typeof window.Motion.animate === 'function') {
            window.Motion.animate(
                box,
                { opacity: [0, 1], scale: [0.94, 1], y: [14, 0] },
                { type: 'spring', stiffness: 420, damping: 30 }
            );
        } else if (window.gsap) {
            window.gsap.fromTo(
                box,
                { opacity: 0, scale: 0.95, y: 12 },
                { opacity: 1, scale: 1, y: 0, duration: 0.3, ease: 'power3.out', clearProps: 'transform,opacity' }
            );
        }
    }

    function observeModals() {
        var overlays = document.querySelectorAll('.pay-overlay, .system-modal-overlay, #promoIntro');
        if (!overlays.length || typeof MutationObserver !== 'function') return;

        modalObserver = new MutationObserver(function (mutations) {
            mutations.forEach(function (m) {
                var target = m.target;
                if (!target) return;
                if (target.classList.contains('pay-overlay') && target.classList.contains('show')) {
                    popModal(target.querySelector('.pay-box'));
                } else if (target.classList.contains('system-modal-overlay')) {
                    var st = window.getComputedStyle(target);
                    if (st.display !== 'none') {
                        popModal(target.querySelector('.system-modal-popup, .select-picker-popup'));
                    }
                }
            });
            syncLenisModalState();
        });

        overlays.forEach(function (ov) {
            modalObserver.observe(ov, { attributes: true, attributeFilter: ['class', 'style'] });
        });
    }

    // Toast Notification Global
    function showToast(message, type) {
        if (!message) return;
        var stack = document.getElementById('zxToastStack');
        if (!stack) {
            stack = document.createElement('div');
            stack.id = 'zxToastStack';
            stack.setAttribute('aria-live', 'polite');
            document.body.appendChild(stack);
        }
        var toast = document.createElement('div');
        var iconMap = {
            success: 'ri-checkbox-circle-line',
            error: 'ri-error-warning-line',
            warning: 'ri-alert-line',
            info: 'ri-information-line'
        };
        toast.className = 'zx-toast' + (type ? ' is-' + type : '');
        toast.innerHTML = '<i class="' + (iconMap[type] || iconMap.info) + '" aria-hidden="true"></i><span></span>';
        toast.querySelector('span').textContent = String(message);
        stack.appendChild(toast);

        if (!isMotionDisabled() && window.Motion && typeof window.Motion.animate === 'function') {
            window.Motion.animate(toast, { opacity: [0, 1], y: [14, 0], scale: [0.95, 1] }, { type: 'spring', stiffness: 460, damping: 28 });
        }

        setTimeout(function () {
            if (!isMotionDisabled() && window.Motion && typeof window.Motion.animate === 'function') {
                window.Motion.animate(toast, { opacity: 0, y: 10 }, { duration: 0.18 }).finished.then(function () {
                    toast.remove();
                }).catch(function () { toast.remove(); });
            } else {
                toast.remove();
            }
        }, 2800);
    }

    // Floating Kotak Masukan Icon
    function initKotakMasukanFab() {
        var p = (window.location.pathname || '/').toLowerCase();
        if (p === '/inbox' || p.indexOf('/inbox.') >= 0 || p.indexOf('promo-video') >= 0) return;
        if (document.getElementById('zxKotakMasukanFab')) return;
        var fab = document.createElement('a');
        fab.id = 'zxKotakMasukanFab';
        if (document.querySelector('.sidebar.zx-v10')) {
            fab.className = 'zx-fab-left';
        }
        fab.href = '/inbox';
        fab.setAttribute('aria-label', 'Buka Kotak Masukan');
        fab.setAttribute('title', 'Kotak Masukan & Saran Web');
        fab.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 11h-4.18c-.41 1.16-1.51 2-2.82 2s-2.41-.84-2.82-2H5V5h14v9zm-7-2l3.5-3.5h-2.5V6h-2v2.5H8.5L12 12z"/></svg><span>Kotak Masukan</span>';
        document.body.appendChild(fab);
    }

    // Floating Back-to-Top
    function initBackToTop() {
        if (!shouldUseLenis()) return;
        if (document.getElementById('zxBackToTop')) return;
        var btn = document.createElement('button');
        btn.id = 'zxBackToTop';
        btn.type = 'button';
        btn.setAttribute('aria-label', 'Kembali ke atas');
        btn.setAttribute('title', 'Kembali ke atas');
        btn.innerHTML = '<i class="ri-arrow-up-line" aria-hidden="true"></i>';
        document.body.appendChild(btn);

        var toggle = function () {
            var y = window.scrollY || document.documentElement.scrollTop || 0;
            btn.classList.toggle('is-visible', y > 420);
        };
        window.addEventListener('scroll', toggle, { passive: true });
        toggle();

        btn.addEventListener('click', function () {
            if (lenisInstance) lenisInstance.scrollTo(0);
            else window.scrollTo({ top: 0, behavior: isMotionDisabled() ? 'auto' : 'smooth' });
        });
    }

    // Command Palette (Ctrl+K / Cmd+K)
    function initCommandPalette() {
        var palette = document.createElement('div');
        palette.id = 'zxCmdPalette';
        palette.setAttribute('role', 'dialog');
        palette.setAttribute('aria-modal', 'true');
        palette.setAttribute('aria-label', 'Navigasi Cepat ZeroixDark');
        palette.setAttribute('data-lenis-prevent', '');
        palette.innerHTML = [
            '<div class="zx-cmd-box">',
            '  <div class="zx-cmd-head">',
            '    <i class="ri-terminal-box-line" aria-hidden="true"></i>',
            '    <input type="text" class="zx-cmd-input" id="zxCmdInput" placeholder="Cari halaman atau aksi cepat..." autocomplete="off" aria-label="Cari perintah">',
            '    <button type="button" class="zx-cmd-esc" id="zxCmdClose">ESC</button>',
            '  </div>',
            '  <div class="zx-cmd-list" id="zxCmdList" data-lenis-prevent></div>',
            '  <div class="zx-cmd-foot"><span>↑↓ Pilih · Enter Buka</span><span>Ctrl+K / ⌘K</span></div>',
            '</div>'
        ].join('');
        document.body.appendChild(palette);

        var input = document.getElementById('zxCmdInput');
        var listEl = document.getElementById('zxCmdList');
        var closeBtn = document.getElementById('zxCmdClose');
        var activeIdx = 0;

        function getActions() {
            var items = [
                { icon: 'ri-home-5-line', title: 'Beranda ZeroixDark', sub: 'Ringkasan layanan, telemetri, dan katalog', tag: 'Hal', run: function () { window.location.href = '/'; } },
                { icon: 'ri-shopping-bag-3-line', title: 'Toko Layanan & Panel', sub: 'Beli Panel Server Publik & Role', tag: 'Toko', run: function () { window.location.href = '/store'; } },
                { icon: 'ri-pulse-line', title: 'Status Node & Gateway', sub: 'Pantau RAM, CPU, Disk & slot port live', tag: 'Live', run: function () { window.location.href = '/status'; } },
                { icon: 'ri-inbox-2-line', title: 'Kotak Masukan & Saran', sub: 'Kirim saran web ke Owner & lihat aturan SP', tag: 'Publik', run: function () { window.location.href = '/inbox'; } },
                { icon: 'ri-shield-keyhole-line', title: 'Masuk Control Center', sub: 'Login ke panel manajemen server & reseller', tag: 'Auth', run: function () { window.location.href = '/login'; } },
                { icon: 'ri-slideshow-3-line', title: 'Halaman Video Promo', sub: 'Presentasi interaktif ZeroixDark', tag: 'Media', run: function () { window.location.href = '/promo-video'; } },
                { icon: 'ri-file-text-line', title: 'Syarat & Ketentuan', sub: 'Aturan layanan, masa aktif & refund', tag: 'Legal', run: function () { window.location.href = '/syarat-ketentuan'; } },
                { icon: 'ri-lock-2-line', title: 'Kebijakan Privasi', sub: 'Perlindungan data & enkripsi kredensial', tag: 'Legal', run: function () { window.location.href = '/privasi'; } }
            ];
            try {
                if (localStorage.getItem('fzb_token')) {
                    var admRole = String(localStorage.getItem('role') || localStorage.getItem('panel_role') || '').trim().toLowerCase();
                    items.unshift({ icon: 'ri-dashboard-3-line', title: 'Control Center Dashboard', sub: 'Ringkasan node & manajemen', tag: 'Admin', run: function () { window.location.href = '/dashboard.html'; } });
                    if (admRole === 'pemilik') {
                        items.splice(1, 0,
                            { icon: 'ri-vip-crown-line', title: 'Server Milik User #1', sub: 'Tambah, lihat & hapus server User #1 (Khusus Pemilik)', tag: 'Pemilik', run: function () { window.location.href = '/manage_ptero_servers.html?mode=public&tab=user1#sectionUser1Servers'; } },
                            { icon: 'ri-store-3-line', title: 'Kelola Produk & Voucher', sub: 'Etalase produk, harga role & kode promo', tag: 'Admin', run: function () { window.location.href = '/manage_products.html'; } }
                        );
                    }
                }
            } catch {}
            if (typeof window.bukaModalRiwayat === 'function') {
                items.unshift({ icon: 'ri-receipt-line', title: 'Buka Pesanan Saya', sub: 'Cek status QRIS atau ambil struk panel', tag: 'Aksi', run: function () { closePalette(); window.bukaModalRiwayat(); } });
            }
            if (typeof window.bukaModalPerpanjang === 'function') {
                items.unshift({ icon: 'ri-refresh-line', title: 'Perpanjang Masa Aktif Panel', sub: 'Tambah +30 hari via pembayaran QRIS', tag: 'Aksi', run: function () { closePalette(); window.bukaModalPerpanjang(); } });
            }
            if (typeof window.cekSemuaStatus === 'function') {
                items.unshift({ icon: 'ri-radar-line', title: 'Muat Ulang Status Node', sub: 'Segarkan telemetri seluruh server VPS', tag: 'Aksi', run: function () { closePalette(); window.cekSemuaStatus(); } });
            }
            if (typeof window.openPromoIntro === 'function') {
                items.splice(1, 0, { icon: 'ri-play-circle-line', title: 'Putar Ringkasan Promo', sub: 'Tampilkan slide presentasi interaktif', tag: 'Aksi', run: function () { closePalette(); window.openPromoIntro(); } });
            }
            if (typeof window.bukaModalPortal === 'function') {
                items.splice(1, 0,
                    { icon: 'ri-user-settings-line', title: 'Portal Pelanggan Mandiri', sub: 'Cek masa aktif, list server, & reset password akun', tag: 'Store', run: function () { closePalette(); window.bukaModalPortal(); } },
                    { icon: 'ri-arrow-up-double-line', title: 'Upgrade Spesifikasi Server', sub: 'Naikkan RAM, Disk & CPU panel via QRIS', tag: 'Store', run: function () { closePalette(); window.bukaModalUpgrade(); } },
                    { icon: 'ri-refresh-line', title: 'Perpanjang Masa Aktif Panel', sub: 'Tambah +30 hari & unsuspend otomatis', tag: 'Store', run: function () { closePalette(); window.bukaModalPerpanjang(); } }
                );
            }
            return items;
        }

        function renderList() {
            var q = (input.value || '').trim().toLowerCase();
            var filtered = getActions().filter(function (it) {
                return !q || (it.title + ' ' + it.sub + ' ' + it.tag).toLowerCase().indexOf(q) >= 0;
            });
            if (activeIdx >= filtered.length) activeIdx = 0;
            if (!filtered.length) {
                listEl.innerHTML = '<div class="zx-cmd-empty">Tidak ada menu yang cocok dengan pencarian Anda.</div>';
                return filtered;
            }
            listEl.innerHTML = '';
            filtered.forEach(function (it, idx) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'zx-cmd-item' + (idx === activeIdx ? ' is-active' : '');
                btn.innerHTML = '<span class="zx-cmd-left"><i class="' + it.icon + '" aria-hidden="true"></i><span><span class="zx-cmd-title"></span><span class="zx-cmd-sub"></span></span></span><span class="zx-cmd-tag"></span>';
                btn.querySelector('.zx-cmd-title').textContent = it.title;
                btn.querySelector('.zx-cmd-sub').textContent = it.sub;
                btn.querySelector('.zx-cmd-tag').textContent = it.tag;
                btn.addEventListener('click', function () { it.run(); });
                listEl.appendChild(btn);
            });
            return filtered;
        }

        function openPalette() {
            palette.classList.add('is-open');
            activeIdx = 0;
            input.value = '';
            renderList();
            syncLenisModalState();
            popModal(palette.querySelector('.zx-cmd-box'));
            setTimeout(function () { input.focus(); }, 20);
        }

        function closePalette() {
            palette.classList.remove('is-open');
            syncLenisModalState();
        }

        closeBtn.addEventListener('click', closePalette);
        palette.addEventListener('click', function (ev) {
            if (ev.target === palette) closePalette();
        });
        input.addEventListener('input', function () {
            activeIdx = 0;
            renderList();
        });
        input.addEventListener('keydown', function (ev) {
            var items = renderList();
            if (ev.key === 'ArrowDown') {
                ev.preventDefault();
                if (items.length) activeIdx = (activeIdx + 1) % items.length;
                renderList();
            } else if (ev.key === 'ArrowUp') {
                ev.preventDefault();
                if (items.length) activeIdx = (activeIdx - 1 + items.length) % items.length;
                renderList();
            } else if (ev.key === 'Enter') {
                ev.preventDefault();
                if (items[activeIdx]) items[activeIdx].run();
            } else if (ev.key === 'Escape') {
                closePalette();
            }
        });

        document.addEventListener('keydown', function (ev) {
            if ((ev.ctrlKey || ev.metaKey) && String(ev.key || '').toLowerCase() === 'k') {
                ev.preventDefault();
                if (palette.classList.contains('is-open')) closePalette();
                else openPalette();
            } else if (ev.key === 'Escape' && palette.classList.contains('is-open')) {
                closePalette();
            }
        });

        document.addEventListener('click', function (ev) {
            var trigger = ev.target && ev.target.closest ? ev.target.closest('[data-zx-cmd]') : null;
            if (trigger) {
                ev.preventDefault();
                openPalette();
            }
        });

        window.ZeroixMotion.openCommandPalette = openPalette;
    }

    window.ZeroixToast = showToast;

    window.ZeroixMotion = {
        reveal: function (selectorOrNodes) {
            if (isMotionDisabled()) return;
            var gsap = window.gsap;
            if (!gsap) return;
            var targets = typeof selectorOrNodes === 'string'
                ? document.querySelectorAll(selectorOrNodes)
                : selectorOrNodes;
            if (!targets || !targets.length) return;
            gsap.from(targets, {
                opacity: 0,
                y: 18,
                duration: 0.48,
                stagger: 0.045,
                ease: 'power3.out',
                clearProps: 'transform,opacity'
            });
            if (window.ScrollTrigger) {
                window.ScrollTrigger.refresh();
            }
        },
        pop: popModal,
        toast: showToast,
        refresh: function () {
            if (window.ScrollTrigger && !isMotionDisabled()) {
                window.ScrollTrigger.refresh();
            }
        },
        stopScroll: function () { if (lenisInstance) lenisInstance.stop(); },
        startScroll: function () { if (lenisInstance) lenisInstance.start(); }
    };

    function boot() {
        injectSharedStyles();
        initKotakMasukanFab();
        initBackToTop();
        initCommandPalette();

        if (isMotionDisabled()) return;
        initLenis();
        initGsap();
        springPressEffect();
        observeModals();

        if (document.body && typeof MutationObserver === 'function') {
            liteObserver = new MutationObserver(function () {
                if (isMotionDisabled()) {
                    destroyLenis();
                }
            });
            liteObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
