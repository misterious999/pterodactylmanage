/*
 * ZeroixDark Motion Orchestrator (GSAP + ScrollTrigger + Lenis + Motion)
 * Mengelola smooth scroll, koreografi scroll-reveal, dan micro-interaction spring
 * secara terpadu dengan guard lite-mode dan prefers-reduced-motion.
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

    function injectLenisStyles() {
        if (document.getElementById('zxLenisStyle')) return;
        var style = document.createElement('style');
        style.id = 'zxLenisStyle';
        style.textContent = [
            'html.lenis, html.lenis body { height: auto; }',
            '.lenis.lenis-smooth { scroll-behavior: auto !important; }',
            '.lenis.lenis-smooth [data-lenis-prevent] { overscroll-behavior: contain; }',
            '.lenis.lenis-stopped { overflow: hidden; }'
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
        injectLenisStyles();

        lenisInstance = new window.Lenis({
            duration: 1.05,
            easing: function (t) { return Math.min(1, 1.001 - Math.pow(2, -10 * t)); },
            smoothWheel: true,
            touchMultiplier: 1.35
        });

        var preventSelectors = '.pay-overlay, .pay-box, .nav-links, .store-nav-drawer, .system-modal-overlay, #promoIntro';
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

        // Tangani smooth scroll untuk anchor internal (#layanan, #produk, dll.)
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
                    duration: 0.58,
                    stagger: staggerStep || 0.06,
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

        // 1. Koreografi elemen above-the-fold per halaman
        var heroTargets = [];
        if (document.querySelector('.hero')) {
            heroTargets = ['.hero h1', '.hero .lead', '.hero .ctas', '.hero .spec-strip', '.cluster-panel'];
        } else if (document.querySelector('.store-hero')) {
            heroTargets = ['.store-hero-badge', '.store-hero h1', '.store-hero p', '.store-stats-row', '.specs-grid .spec-card'];
        } else if (document.getElementById('statusGrid')) {
            heroTargets = ['.summary-banner', '#statusGrid .node-card'];
        } else if (document.querySelector('.login-box')) {
            heroTargets = ['.login-box'];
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
                    duration: 0.6,
                    stagger: 0.07,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity'
                });
            }
        }

        // 2. Scroll-triggered reveals untuk section & kartu berikutnya
        animateBatch('section .h2, section .sub', 16, 0.05);
        animateBatch('.service-card, .flow-step, .stack-item, .faq, .contact', 22, 0.06);
        animateBatch('.store-toolbar, .category-filter', 16, 0.05);
        animateBatch('.menu-grid .menu-card', 20, 0.05);
    }

    function springPressEffect() {
        var Motion = window.Motion;
        if (!Motion || typeof Motion.animate !== 'function') return;

        var interactiveSel = '.btn, .btn-beli, .btn-category, .btn-renew-quick, .btn-top, .menu-card, .btn-submit, .btn-cta, .buy';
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

    // Public API agar render dinamis (katalog/node) dapat memicu stagger GSAP & refresh ScrollTrigger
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
        refresh: function () {
            if (window.ScrollTrigger && !isMotionDisabled()) {
                window.ScrollTrigger.refresh();
            }
        },
        stopScroll: function () { if (lenisInstance) lenisInstance.stop(); },
        startScroll: function () { if (lenisInstance) lenisInstance.start(); }
    };

    function boot() {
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
