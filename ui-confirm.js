// Popup konfirmasi dan notifikasi terstruktur pengganti dialog bawaan browser.
(function () {
    const CSS = `
        #uiOverlay { position: fixed; inset: 0; z-index: 1000000; display: none; align-items: center; justify-content: center; padding: 20px; box-sizing: border-box; background: rgba(8, 13, 24, 0.86); font-family: 'Sora', system-ui, sans-serif; }
        #uiOverlay.show { display: flex; }
        #uiBox { position: relative; width: 100%; max-width: 380px; box-sizing: border-box; padding: 24px 22px 20px; text-align: center; background: #0f172a; border: 1px solid #22304a; border-top-width: 3px; border-radius: 14px; box-shadow: 0 24px 48px rgba(0, 0, 0, 0.55); color: #eef2f9; }
        #uiBox .ui-icon { width: 44px; height: 44px; margin: 0 auto 12px; display: flex; align-items: center; justify-content: center; border-radius: 10px; background: #162036; border: 1px solid #22304a; }
        #uiBox .ui-icon svg { width: 22px; height: 22px; fill: currentColor; }
        #uiBox h3 { margin: 0 0 8px; font-size: 16px; font-weight: 700; letter-spacing: 0.2px; }
        #uiBox p { margin: 0 0 20px; font-size: 13.5px; line-height: 1.6; color: #9fb0ca; white-space: pre-line; word-break: break-word; }
        #uiBox .ui-actions { display: flex; gap: 10px; }
        #uiBox button { flex: 1; margin: 0; min-height: 44px; padding: 10px 14px; border: 1px solid transparent; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer; transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease; font-family: inherit; }
        #uiBox button:focus-visible { outline: 2px solid #2dd4bf; outline-offset: 2px; }
        #uiBox .ui-ok.danger { background: #dc2626; color: #ffffff; }
        #uiBox .ui-ok.danger:hover { background: #b91c1c; }
        #uiBox .ui-ok.normal { background: #2dd4bf; color: #051314; }
        #uiBox .ui-ok.normal:hover { background: #5eead4; }
        #uiBox .ui-cancel { background: #162036; color: #eef2f9; border-color: #22304a; }
        #uiBox .ui-cancel:hover { border-color: #2dd4bf; color: #2dd4bf; }
    `;

    const IKON = {
        bahaya: { warna: '#f87171', svg: '<path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/>' },
        error:  { warna: '#f87171', svg: '<path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/>' },
        success:{ warna: '#4ade80', svg: '<path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/>' },
        info:   { warna: '#2dd4bf', svg: '<path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/>' }
    };

    let overlay = null;

    function pastikanDOM() {
        if (overlay) return overlay;
        const style = document.createElement('style');
        style.id = 'uiConfirmStyle';
        style.textContent = CSS;
        document.head.appendChild(style);

        overlay = document.createElement('div');
        overlay.id = 'uiOverlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'uiJudul');
        overlay.innerHTML = '<div id="uiBox"><div class="ui-icon" aria-hidden="true"><svg viewBox="0 0 24 24"></svg></div><h3 id="uiJudul"></h3><p id="uiPesan"></p><div class="ui-actions"></div></div>';
        document.body.appendChild(overlay);
        return overlay;
    }

    function tampil({ judul, pesan, tipe, tombol }) {
        const el = pastikanDOM();
        const ikon = IKON[tipe] || IKON.info;
        const box = el.querySelector('#uiBox');
        box.style.borderTopColor = ikon.warna;
        const wrap = box.querySelector('.ui-icon');
        wrap.style.color = ikon.warna;
        wrap.querySelector('svg').innerHTML = ikon.svg;
        el.querySelector('#uiJudul').textContent = judul || '';
        el.querySelector('#uiJudul').style.color = ikon.warna;
        el.querySelector('#uiPesan').textContent = pesan || '';

        const aksi = el.querySelector('.ui-actions');
        aksi.innerHTML = '';

        return new Promise((resolve) => {
            const selesai = (hasil) => {
                el.classList.remove('show');
                document.removeEventListener('keydown', onKey);
                el.removeEventListener('click', onKlikLuar);
                resolve(hasil);
            };
            const onKey = (e) => { if (e.key === 'Escape') selesai(false); };
            const onKlikLuar = (e) => { if (e.target === el) selesai(false); };

            if (tombol.batal) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'ui-cancel';
                b.textContent = tombol.batal;
                b.onclick = () => selesai(false);
                aksi.appendChild(b);
            }
            const ok = document.createElement('button');
            ok.type = 'button';
            ok.className = `ui-ok ${tombol.bahaya ? 'danger' : 'normal'}`;
            ok.textContent = tombol.label;
            ok.onclick = () => selesai(true);
            aksi.appendChild(ok);

            document.addEventListener('keydown', onKey);
            el.addEventListener('click', onKlikLuar);
            el.classList.add('show');
            setTimeout(() => ok.focus(), 50);
        });
    }

    window.konfirmasi = function ({ judul = 'Konfirmasi', pesan = '', label = 'Lanjutkan', batal = 'Batal', bahaya = true } = {}) {
        return tampil({ judul, pesan, tipe: bahaya ? 'bahaya' : 'info', tombol: { label, batal, bahaya } });
    };

    window.beritahu = function ({ judul = 'Info', pesan = '', tipe = 'info' } = {}) {
        return tampil({ judul, pesan, tipe, tombol: { label: 'OK', batal: '', bahaya: tipe === 'error' } });
    };
})();
