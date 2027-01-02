/* global GlobalConfig */
/* exported PteroAPI, renderCountdownExpired */
// api-services.js - Kelas Pusat Manajemen Pterodactyl API
class PteroAPI {
    constructor(mode) {
        this.mode = 'public';
        this.domain = GlobalConfig.getPteroDomain(this.mode);
        this.workerUrl = GlobalConfig.getWorkerUrl().replace(/[/?]+$/, '');
    }

    /**
     * Ekstrak pesan detail mentah dari respons error JSON Pterodactyl / Worker.
     */
    static extractDetail(rawText) {
        const str = String(rawText || '').trim();
        if (!str) return '';
        const cleaned = str.replace(/^Error\s+\d+\s*:\s*/i, '').trim();
        try {
            const parsed = JSON.parse(cleaned);
            if (Array.isArray(parsed?.errors) && parsed.errors.length) {
                return parsed.errors.map(e => e?.detail || e?.code || '').filter(Boolean).join('; ');
            }
            if (parsed?.error) return String(parsed.error);
            if (parsed?.message) return String(parsed.message);
        } catch {
            // Abaikan teks non-JSON dan kembalikan string apa adanya.
        }
        return cleaned;
    }

    /**
     * Terjemahkan error teknis Pterodactyl/Worker ke bahasa awam yang jelas beserta solusinya.
     */
    static formatError(errOrText, statusCode = 0) {
        const raw = errOrText && typeof errOrText === 'object' && 'message' in errOrText
            ? (errOrText.rawMessage || errOrText.message || '')
            : String(errOrText || '');
        const status = Number(statusCode || (errOrText && errOrText.status) || (String(raw).match(/Error\s+(\d{3})/i)?.[1]) || 0);
        const detail = PteroAPI.extractDetail(raw);
        const low = `${detail} ${raw}`.toLowerCase();

        if (/username.*(already been taken|sudah dipakai|sudah digunakan|sudah ada)|has already been taken.*username|identitas pengguna telah digunakan/.test(low)) {
            return 'Username sudah digunakan oleh akun lain.\n\nSolusi: Ganti ke username yang belum dipakai (misalnya tambahkan angka atau kata unik di belakangnya, contoh: budi01).';
        }
        if (/email.*(already been taken|sudah dipakai|sudah digunakan|sudah terdaftar)/.test(low)) {
            return 'Email tersebut sudah terdaftar pada akun lain.\n\nSolusi: Gunakan alamat email lain yang belum pernah dipakai di panel ini.';
        }
        if (/traffic padat|seluruh port|slot port|semua port|semua slot|server.*penuh|node.*penuh|kapasitas.*penuh|tidak ada node|allocation.*(already.*(assigned|taken)|invalid|not found|available)|no suitable allocation|available allocation|viable node|not have enough (memory|disk)|disk space|out of memory/.test(low) || status === 507) {
            return 'Server (Node) saat ini sedang penuh: semua slot atau kapasitas memori sudah terpakai sehingga server baru belum bisa dibuat.\n\nYang bisa Anda lakukan:\n• Coba pilih panel tipe lain di menu (misalnya Private, Public, atau Public V2) yang masih tersedia.\n• Atau hubungi Admin untuk menambah kapasitas atau port di node.';
        }
        if (/password.*(at least|minimal|between|characters|too short)/.test(low)) {
            return 'Password terlalu pendek. Gunakan minimal 8 karakter (kombinasi huruf dan angka lebih aman).';
        }
        if (/username.*(may only contain|alpha_dash|format|between|at least|karakter)/.test(low)) {
            return 'Format username belum sesuai. Gunakan huruf kecil dan angka tanpa spasi (minimal 3 karakter, boleh pakai titik, strip -, atau underscore _).';
        }
        if (/email.*(valid email|must be a valid)/.test(low)) {
            return 'Format email tidak valid. Pastikan penulisannya benar, misalnya nama@gmail.com.';
        }
        if (/memory|disk|cpu|egg|nest|docker_image|startup/.test(low) && (status === 422 || status === 400)) {
            return 'Pengaturan spesifikasi (RAM/Disk/CPU) atau tipe bot (Egg) belum cocok dengan node panel. Silakan pilih ulang opsi di form atau hubungi Admin.';
        }
        if (status === 401 || /sesi berakhir|unauthorized|invalid token/.test(low)) {
            return 'Sesi login Anda sudah habis. Silakan muat ulang halaman lalu login ulang.';
        }
        if (status === 403 || /forbidden|akses ditolak|otorisasi/.test(low)) {
            return 'Akses ditolak. Akun Anda tidak memiliki izin untuk aksi ini atau panel tujuan tidak sesuai.';
        }
        if (status === 404) {
            return 'Data akun atau server tidak ditemukan di panel (mungkin sudah dihapus). Coba muat ulang halaman.';
        }
        if (status === 429 || /too many requests|rate limit/.test(low)) {
            return 'Terlalu banyak percobaan dalam waktu singkat. Tunggu sekitar 30 detik lalu coba lagi.';
        }
        if (status >= 500 || /timeout|timed out|failed to fetch|networkerror/.test(low)) {
            return 'Server panel sedang sibuk atau koneksi terganggu sementara. Tunggu beberapa saat lalu coba lagi, atau hubungi Admin jika terus gagal.';
        }
        return detail ? `Gagal memproses permintaan: ${detail}` : 'Terjadi kesalahan saat memproses permintaan. Silakan coba lagi.';
    }

    /**
     * Tentukan judul popup yang ramah pengguna awam sesuai jenis error.
     */
    static getErrorTitle(errOrText) {
        const txt = String((errOrText && errOrText.message) || errOrText || '').toLowerCase();
        if (/username sudah digunakan|username.*already been taken/.test(txt)) return 'Username Sudah Digunakan';
        if (/email.*(sudah terdaftar|sudah digunakan|already been taken)/.test(txt)) return 'Email Sudah Terdaftar';
        if (/penuh|slot|alokasi|port|viable node|memory|disk|tidak ada node/.test(txt)) return 'Server (Node) Sedang Penuh';
        if (/format|terlalu pendek|tidak valid|belum lengkap/.test(txt)) return 'Data Belum Sesuai';
        if (/sesi login|akses ditolak/.test(txt)) return 'Sesi / Izin Bermasalah';
        if (/terlalu banyak/.test(txt)) return 'Tunggu Sebentar';
        return 'Gagal Membuat Server';
    }

    // Engine pengirim request ke Worker Gatekeeper dengan timeout agar halaman tidak menggantung.
    async _request(endpoint, method = 'GET', body = null, timeoutMs = 15000) {
        const targetUrl = `https://${this.domain}${endpoint}`;
        const fetchPath = `?url=${encodeURIComponent(targetUrl)}`;

        const options = {
            method: method,
            headers: {
                'X-Panel-Mode': this.mode
            }
        };

        // Sesi login wajib dibawa: Worker menolak proxy panel tanpa token agar Origin tidak dipalsukan.
        let sessionToken = '';
        try {
            sessionToken = localStorage.getItem('fzb_token') || '';
        } catch {
            sessionToken = '';
        }
        if (sessionToken) options.headers['Authorization'] = 'Bearer ' + sessionToken;

        if (body) {
            options.headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
        }

        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;

        try {
            const response = await GlobalConfig.workerFetch(fetchPath, {
                ...options,
                signal: ctrl ? ctrl.signal : undefined
            });
            const text = await response.text();

            if (!response.ok) {
                const friendly = PteroAPI.formatError(text, response.status);
                const err = new Error(friendly);
                err.status = response.status;
                err.rawMessage = text;
                throw err;
            }

            return text ? JSON.parse(text) : null;
        } catch (error) {
            console.error(`[PteroAPI] Gagal eksekusi ${method} ${endpoint}:`, error);
            if (error && error.name === 'AbortError') {
                const detik = timeoutMs >= 1000 ? Math.round(timeoutMs / 1000) : (timeoutMs / 1000);
                throw new Error(`Waktu tunggu habis (${detik} detik): server panel terlalu lama merespons. Coba sebentar lagi.`);
            }
            throw error;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    // Manajemen user panel
    async getUsers(page = 1) {
        return this._request(`/api/application/users?page=${page}`);
    }

    async getUser(userId, include = 'servers') {
        const suffix = include ? `?include=${encodeURIComponent(include)}` : '';
        return this._request(`/api/application/users/${userId}${suffix}`);
    }

    async createUser(payload) {
        return this._request('/api/application/users', 'POST', payload);
    }

    async deleteUser(userId) {
        return this._request(`/api/application/users/${userId}`, 'DELETE');
    }

    // Manajemen server panel
    async getServers(page = 1, timeoutMs = 15000) {
        return this._request(`/api/application/servers?page=${page}`, 'GET', null, timeoutMs);
    }

    async getServer(serverId, include = 'node,allocations,egg,nest,user') {
        const suffix = include ? `?include=${encodeURIComponent(include)}` : '';
        return this._request(`/api/application/servers/${serverId}${suffix}`);
    }

    async createServer(payload) {
        return this._request('/api/application/servers', 'POST', payload, 30000);
    }

    async deleteServer(serverId) {
        return this._request(`/api/application/servers/${serverId}/force`, 'DELETE');
    }

    async suspendServer(serverId) {
        return this._request(`/api/application/servers/${serverId}/suspend`, 'POST');
    }

    async unsuspendServer(serverId) {
        return this._request(`/api/application/servers/${serverId}/unsuspend`, 'POST');
    }

    // Radar alokasi dan node
    async getNodes() {
        return this._request('/api/application/nodes');
    }

    async getNodeAllocations(nodeId, page = 1) {
        return this._request(`/api/application/nodes/${nodeId}/allocations?page=${page}`);
    }

    async getEggVariables(nestId, eggId) {
        return this._request(`/api/application/nests/${nestId}/eggs/${eggId}?include=variables`);
    }

    /**
     * Resolve nestId, eggId, docker_image, startup, dan environment secara dinamis dari panel
     * berdasarkan ID egg (dan optional nestId) yang dipilih dari hasil scan atau default preset.
     */
    async resolveEggDeployConfig(requestedEggId, fallbackNestId = 5) {
        const reqId = parseInt(requestedEggId, 10) || 15;
        const reqNest = parseInt(fallbackNestId, 10);
        const rawHint = String(requestedEggId || '').toLowerCase();
        const isRustHint = reqId === 14 || rawHint.includes('rust');
        const isPythonHint = !isRustHint && (reqId === 18 || reqId === 20 || rawHint.includes('python'));
        const fallback = isRustHint
            ? {
                nestId: (Number.isFinite(reqNest) && reqNest !== 5) ? reqNest : 4,
                eggId: reqId || 14,
                dockerImage: 'ghcr.io/pterodactyl/games:rust',
                startup: './RustDedicated -batchmode +server.port {{SERVER_PORT}} +server.identity "rust" +rcon.port {{RCON_PORT}} +rcon.web true +server.hostname "{{HOSTNAME}}" +server.level "{{LEVEL}}" +server.description "{{DESCRIPTION}}" +server.url "{{SERVER_URL}}" +server.headerimage "{{SERVER_IMG}}" +server.maxplayers {{MAX_PLAYERS}} +rcon.password "{{RCON_PASS}}" +server.saveinterval {{SAVEINTERVAL}} {{ADDITIONAL_ARGS}}',
                environment: {
                    HOSTNAME: 'A Rust Server',
                    LEVEL: 'Procedural Map',
                    DESCRIPTION: 'Powered by Pterodactyl',
                    SERVER_URL: '',
                    SERVER_IMG: '',
                    SERVER_LOGO: '',
                    WORLD_SIZE: '3000',
                    WORLD_SEED: '',
                    MAX_PLAYERS: '40',
                    RCON_PORT: '28016',
                    RCON_PASS: 'CHANGEME',
                    SAVEINTERVAL: '60',
                    APP_PORT: '28017',
                    ADDITIONAL_ARGS: '',
                },
            }
            : isPythonHint
                ? {
                    nestId: 6,
                    eggId: 18,
                    dockerImage: 'ghcr.io/ptero-eggs/yolks:python_3.13',
                    startup: 'if [[ -d .git ]] && [[ "{{AUTO_UPDATE}}" == "1" ]]; then git pull; fi; if [[ ! -z "{{PY_PACKAGES}}" ]]; then pip install -U --prefix .local {{PY_PACKAGES}}; fi; if [[ -f /home/container/${REQUIREMENTS_FILE} ]]; then pip install -U --prefix .local -r ${REQUIREMENTS_FILE}; fi; /usr/local/bin/python /home/container/{{PY_FILE}}',
                    environment: { USER_UPLOAD: '0', AUTO_UPDATE: '0', PY_FILE: 'app.py', REQUIREMENTS_FILE: 'requirements.txt', PY_PACKAGES: '' },
                }
                : {
                    nestId: Number.isFinite(reqNest) ? reqNest : 5,
                    eggId: reqId || 15,
                    dockerImage: 'ghcr.io/parkervcp/yolks:nodejs_20',
                    startup: 'if [[ -d .git ]] && [[ {{AUTO_UPDATE}} == "1" ]]; then git pull; fi; if [[ ! -z ${NODE_PACKAGES} ]]; then /usr/local/bin/npm install ${NODE_PACKAGES}; fi; if [[ ! -z ${UNNODE_PACKAGES} ]]; then /usr/local/bin/npm uninstall ${UNNODE_PACKAGES}; fi; if [ -f /home/container/package.json ]; then /usr/local/bin/npm install; fi;  if [[ ! -z ${CUSTOM_ENVIRONMENT_VARIABLES} ]]; then      vars=$(echo ${CUSTOM_ENVIRONMENT_VARIABLES} | tr ";" "\\n");      for line in $vars;     do export $line;     done fi;  /usr/local/bin/${CMD_RUN};',
                    environment: { INST: 'npm', USER_UPLOAD: '0', AUTO_UPDATE: '0', CMD_RUN: 'npm start' },
                };

        let resolvedNestId = fallback.nestId;
        let resolvedEggId = fallback.eggId;
        let matchedCandidate = null;

        try {
            const nestsRes = await this.getNests();
            const nests = (nestsRes && nestsRes.data) ? nestsRes.data : [];
            const candidates = [];
            for (const n of nests) {
                const nId = parseInt(n.attributes?.id, 10);
                const nName = String(n.attributes?.name || '');
                const eggs = n.relationships?.eggs?.data || [];
                for (const e of eggs) {
                    const eId = parseInt(e.attributes?.id, 10);
                    const eName = String(e.attributes?.name || '');
                    candidates.push({ nestId: nId, nestName: nName, eggId: eId, eggName: eName });
                }
            }

            let match = (Number.isFinite(reqNest) && candidates.find(c => c.eggId === reqId && c.nestId === reqNest))
                || candidates.find(c => c.eggId === reqId);

            if (!match && isRustHint) {
                match = candidates.find(c => (c.eggId === 14 || c.eggId === reqId) && /\brust\b/i.test(`${c.eggName} ${c.nestName}`))
                    || candidates.find(c => /\brust\b/i.test(c.eggName))
                    || candidates.find(c => /\brust\b/i.test(c.nestName))
                    || candidates.find(c => c.eggId === 14 || c.eggId === reqId);
            } else if (!match && isPythonHint) {
                match = candidates.find(c => (c.eggId === 18 || c.eggId === reqId) && /python|phyton/i.test(`${c.eggName} ${c.nestName}`))
                    || candidates.find(c => /python|phyton/i.test(c.eggName))
                    || candidates.find(c => /python|phyton/i.test(c.nestName))
                    || candidates.find(c => c.eggId === 18 || c.eggId === reqId);
            } else if (!match) {
                match = candidates.find(c => /node|bot|js|wa|tele/i.test(c.eggName))
                    || candidates[0];
            }
            if (match) {
                resolvedNestId = match.nestId;
                resolvedEggId = match.eggId;
                matchedCandidate = match;
            }
        } catch (e) {
            console.warn('[PteroAPI] Gagal memuat daftar nests, memakai fallback egg:', e?.message || e);
        }

        try {
            const eggRes = await this.getEggVariables(resolvedNestId, resolvedEggId);
            const eggAttr = eggRes?.attributes || {};
            const variables = eggAttr.relationships?.variables?.data || [];
            const eggMetaText = `${matchedCandidate?.eggName || ''} ${matchedCandidate?.nestName || ''} ${eggAttr.name || ''}`;
            const resolvedIsRust = isRustHint || resolvedEggId === 14 || (matchedCandidate ? /\brust\b/i.test(eggMetaText) : false);
            const resolvedIsPython = !resolvedIsRust && (matchedCandidate ? /python|phyton/i.test(eggMetaText) : isPythonHint);
            const resolvedIsNode = !resolvedIsRust && !resolvedIsPython && (matchedCandidate
                ? /node|bot|js|wa|tele/i.test(eggMetaText)
                : (reqId === 15));

            const preset = {};
            if (resolvedIsPython) {
                Object.assign(preset, {
                    PY_FILE: 'app.py',
                    REQUIREMENTS_FILE: 'requirements.txt',
                    PY_PACKAGES: '',
                    USER_UPLOAD: '0',
                    AUTO_UPDATE: '0',
                });
            } else if (resolvedIsNode) {
                Object.assign(preset, {
                    MAIN_FILE: 'index.js',
                    CMD_RUN: 'npm start',
                    INST: 'npm',
                    USER_UPLOAD: '0',
                    AUTO_UPDATE: '0',
                });
            }

            const environment = {};
            for (const v of variables) {
                const a = v.attributes || {};
                const key = a.env_variable;
                if (!key) continue;
                if (Object.prototype.hasOwnProperty.call(preset, key)) {
                    environment[key] = preset[key];
                } else if (a.default_value !== undefined && a.default_value !== null && a.default_value !== '') {
                    environment[key] = String(a.default_value);
                } else if (String(a.rules || '').includes('required')) {
                    environment[key] = 'default';
                }
            }

            const dockerImagesObj = eggAttr.docker_images || {};
            const dockerValues = Object.values(dockerImagesObj).filter(Boolean);
            let dockerImage = eggAttr.docker_image || dockerValues[0] || fallback.dockerImage;
            if (resolvedIsNode && dockerValues.includes('ghcr.io/parkervcp/yolks:nodejs_20')) {
                dockerImage = 'ghcr.io/parkervcp/yolks:nodejs_20';
            }

            return {
                nestId: resolvedNestId,
                eggId: resolvedEggId,
                dockerImage,
                startup: eggAttr.startup || fallback.startup,
                environment: Object.keys(environment).length ? environment : fallback.environment,
            };
        } catch (e) {
            console.warn('[PteroAPI] Gagal memuat detail egg, memakai fallback konfigurasi:', e?.message || e);
            return fallback;
        }
    }

    // Ganti game (menukar egg server tanpa hardcode ID karena ID berbeda antar panel)
    async getNests() {
        const first = await this._request('/api/application/nests?include=eggs&per_page=100');
        const totalPages = Number(first?.meta?.pagination?.total_pages || 1);
        if (totalPages <= 1 || !Array.isArray(first?.data)) {
            return first;
        }
        const merged = [...first.data];
        for (let page = 2; page <= totalPages; page++) {
            const next = await this._request(`/api/application/nests?include=eggs&per_page=100&page=${page}`);
            if (Array.isArray(next?.data)) {
                merged.push(...next.data);
            }
        }
        return { ...first, data: merged };
    }

    /**
     * Memindai seluruh Nest dan Egg dari panel Pterodactyl dalam bentuk daftar datar terurut.
     * Menjaga opsi bawaan jika endpoint nest tidak tersedia.
     */
    async scanAllEggs(forceRefresh = false) {
        if (!forceRefresh && Array.isArray(this._scannedEggsCache) && this._scannedEggsCache.length) {
            return this._scannedEggsCache.map(item => ({ ...item }));
        }

        const fallbackEggs = [
            { nestId: 5, nestName: 'NodeJS', eggId: 15, eggName: 'NodeJS (Bot / Server)', dockerImage: '', label: '[NodeJS] NodeJS (Bot / Server)', isFallback: true },
            { nestId: 6, nestName: 'Python', eggId: 18, eggName: 'Python (Bot / Server)', dockerImage: '', label: '[Python] Python (Bot / Server)', isFallback: true },
            { nestId: 4, nestName: 'Rust', eggId: 14, eggName: 'Rust', dockerImage: '', label: '[Rust] Rust', isFallback: true },
        ];

        try {
            const nestsRes = await this.getNests();
            const nests = Array.isArray(nestsRes?.data) ? nestsRes.data : [];
            const scanned = [];
            const seen = new Set();

            for (const n of nests) {
                const nAttr = n?.attributes || {};
                const nestId = parseInt(nAttr.id, 10);
                const nestName = String(nAttr.name || `Nest #${nestId}`).trim();
                const eggs = Array.isArray(n?.relationships?.eggs?.data) ? n.relationships.eggs.data : [];

                for (const e of eggs) {
                    const eAttr = e?.attributes || {};
                    const eggId = parseInt(eAttr.id, 10);
                    if (!Number.isFinite(nestId) || !Number.isFinite(eggId)) continue;
                    const key = `${nestId}:${eggId}`;
                    if (seen.has(key)) continue;
                    seen.add(key);

                    const eggName = String(eAttr.name || `Egg #${eggId}`).trim();
                    scanned.push({
                        nestId,
                        nestName,
                        eggId,
                        eggName,
                        dockerImage: String(eAttr.docker_image || ''),
                        label: `[${nestName}] ${eggName}`,
                        isFallback: false,
                    });
                }
            }

            if (!scanned.length) return fallbackEggs;

            scanned.sort((a, b) => {
                const nestCmp = a.nestName.localeCompare(b.nestName, 'id', { sensitivity: 'base' });
                if (nestCmp !== 0) return nestCmp;
                return a.eggName.localeCompare(b.eggName, 'id', { sensitivity: 'base' });
            });

            this._scannedEggsCache = scanned;
            return scanned.map(item => ({ ...item }));
        } catch (e) {
            console.warn('[PteroAPI] Gagal scan daftar egg panel, memakai daftar bawaan:', e?.message || e);
            return fallbackEggs;
        }
    }

    /**
     * Mengisi elemen <select> pilihan Egg dengan hasil scan panel dan menyinkronkan custom select UI.
     */
    async populateEggSelect({
        selectId,
        nestInputId = null,
        statusElId = null,
        preferredEggId = 15,
        preferredNestId = null,
        forceRefresh = false,
        onSync = null,
    } = {}) {
        if (typeof document === 'undefined') return [];
        const selectEl = document.getElementById(selectId);
        if (!selectEl) return [];

        const labelEl = document.getElementById('label_' + selectId);
        const nestEl = nestInputId ? document.getElementById(nestInputId) : null;
        const statusEl = statusElId ? document.getElementById(statusElId) : null;

        const prevSelectedOpt = selectEl.selectedIndex >= 0 ? selectEl.options[selectEl.selectedIndex] : null;
        const prevEggId = selectEl.value ? parseInt(selectEl.value, 10) : parseInt(preferredEggId, 10);
        const prevNestId = prevSelectedOpt?.dataset?.nestId
            ? parseInt(prevSelectedOpt.dataset.nestId, 10)
            : (nestEl?.value ? parseInt(nestEl.value, 10) : parseInt(preferredNestId, 10));

        if (labelEl) labelEl.textContent = 'Memindai Egg Panel...';
        if (statusEl) {
            statusEl.textContent = 'Memindai semua nest & egg dari panel...';
            statusEl.dataset.state = 'loading';
        }

        const eggs = await this.scanAllEggs(forceRefresh);

        if (nestEl && !selectEl.dataset.nestSyncBound) {
            selectEl.dataset.nestSyncBound = '1';
            selectEl.addEventListener('change', () => {
                const activeOpt = selectEl.selectedIndex >= 0 ? selectEl.options[selectEl.selectedIndex] : null;
                if (activeOpt?.dataset?.nestId) {
                    nestEl.value = activeOpt.dataset.nestId;
                }
            });
        }

        selectEl.innerHTML = '';
        for (const item of eggs) {
            const opt = document.createElement('option');
            opt.value = String(item.eggId);
            opt.dataset.nestId = String(item.nestId);
            opt.dataset.nestName = item.nestName;
            opt.dataset.eggName = item.eggName;
            opt.textContent = item.label;
            selectEl.appendChild(opt);
        }

        const findIdx = (eId, nId) => {
            if (Number.isFinite(eId) && Number.isFinite(nId)) {
                const exact = eggs.findIndex(e => e.eggId === eId && e.nestId === nId);
                if (exact >= 0) return exact;
            }
            if (Number.isFinite(eId)) {
                const byEgg = eggs.findIndex(e => e.eggId === eId);
                if (byEgg >= 0) return byEgg;
            }
            return -1;
        };

        let targetIdx = findIdx(prevEggId, prevNestId);
        if (targetIdx < 0) targetIdx = findIdx(parseInt(preferredEggId, 10), parseInt(preferredNestId, 10));
        if (targetIdx < 0) targetIdx = eggs.findIndex(e => /node/i.test(`${e.eggName} ${e.nestName}`));
        if (targetIdx < 0) targetIdx = 0;

        if (selectEl.options.length > 0) {
            selectEl.selectedIndex = targetIdx;
            const chosen = selectEl.options[targetIdx];
            if (nestEl && chosen?.dataset?.nestId) {
                nestEl.value = chosen.dataset.nestId;
            }
        }

        if (typeof onSync === 'function') {
            onSync(selectId);
        } else if (labelEl && selectEl.options[selectEl.selectedIndex]) {
            labelEl.textContent = selectEl.options[selectEl.selectedIndex].text;
        }

        if (statusEl) {
            const isFallback = eggs.every(e => e.isFallback);
            if (isFallback) {
                statusEl.textContent = `Panel tidak merespons scan; menampilkan ${eggs.length} egg bawaan.`;
                statusEl.dataset.state = 'fallback';
            } else {
                const nestTotal = new Set(eggs.map(e => e.nestId)).size;
                statusEl.textContent = `${eggs.length} egg terdeteksi dari ${nestTotal} kategori panel.`;
                statusEl.dataset.state = 'ready';
            }
        }

        return eggs;
    }

    // PATCH startup resmi Pterodactyl v1 (PUT ditolak 405).
    async updateServerStartup(serverId, payload) {
        return this._request(`/api/application/servers/${serverId}/startup`, 'PATCH', payload, 30000);
    }

    async reinstallServer(serverId) {
        return this._request(`/api/application/servers/${serverId}/reinstall`, 'POST', {}, 30000);
    }

    static async triggerSweeper() {
        if (typeof GlobalConfig !== 'undefined' && GlobalConfig.workerFetch) {
            return GlobalConfig.workerFetch('/api/sweep', { method: 'POST' }).then(r => r.json());
        }
        return Promise.reject(new Error('GlobalConfig tidak tersedia'));
    }
}

// Countdown masa aktif (Aktif -> SUSPEND masa tenggang -> MENUNGGU DIHAPUS via Worker Cron)
function renderCountdownExpired(el, expiredAt) {
    const now = Date.now();

    // Record lama tertentu menyimpan nilai invalid (contoh 8.64e+24 hasil string+number).
    const MIN_TS = Date.UTC(2020, 0, 1);
    const MAX_TS = Date.UTC(2100, 0, 1);
    if (!Number.isFinite(expiredAt) || expiredAt < MIN_TS || expiredAt > MAX_TS) {
        el.innerText = 'DATA EXPIRED RUSAK';
        el.title = 'Nilai expiredAt di database bukan tanggal yang valid. Perbaiki lewat tombol konfigurasi (+) dan masukkan ulang durasi hari.';
        el.style.color = '#fbbf24';
        el.style.background = 'rgba(245, 158, 11, 0.14)';
        el.style.borderColor = '#fbbf24';
        return;
    }

    const deleteAt = expiredAt + GlobalConfig.getGraceDays() * 24 * 60 * 60 * 1000;
    const fmt = (ms) => {
        const d = Math.floor(ms / 86400000);
        const h = Math.floor((ms % 86400000) / 3600000);
        const m = Math.floor((ms % 3600000) / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        return `${d}h ${h}j ${m}m ${s}d`;
    };
    const paint = (color, bg) => {
        el.style.color = color;
        el.style.background = bg;
        el.style.borderColor = color;
    };

    if (now < expiredAt) {
        el.innerText = fmt(expiredAt - now);
        paint('', '');
    } else if (now < deleteAt) {
        el.innerText = `SUSPEND · hapus ${fmt(deleteAt - now)}`;
        el.title = 'Expired. Server di-suspend, dihapus permanen jika tidak diperpanjang.';
        paint('#fbbf24', 'rgba(245, 158, 11, 0.14)');
    } else {
        el.innerText = 'MENUNGGU DIHAPUS';
        paint('#f87171', 'rgba(239, 68, 68, 0.16)');
    }
}
