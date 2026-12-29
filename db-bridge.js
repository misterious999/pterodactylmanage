/* global GlobalConfig */
/* db-bridge.js (v7.2)
   Pengganti Firebase SDK. Semua akses data melewati Cloudflare Worker:
     - Auth : /auth/login, /auth/verify, /auth/logout, /auth/change-password
     - Data : /db/<node> (token sesi per role, baca anonim hanya untuk toko)
*/
(function () {
    'use strict';

    var TOKEN_KEY = 'fzb_token';
    var WORKER = (typeof GlobalConfig !== 'undefined' && GlobalConfig.getWorkerUrl) ? GlobalConfig.getWorkerUrl() : '';
    if (!WORKER) console.warn('[db-bridge] GlobalConfig.getWorkerUrl() tidak ditemukan.');

    function request(path, opts) {
        if (typeof GlobalConfig !== 'undefined' && GlobalConfig.workerFetch) {
            return GlobalConfig.workerFetch(path, opts);
        }
        return fetch(WORKER + path, opts);
    }

    function readToken() {
        try {
            return localStorage.getItem(TOKEN_KEY) || '';
        } catch {
            return '';
        }
    }
    function saveToken(token) {
        try {
            if (token) localStorage.setItem(TOKEN_KEY, token);
            else localStorage.removeItem(TOKEN_KEY);
        } catch {
            // Storage diblokir di mode privat
        }
    }
    function sessionInfo() {
        var t = readToken().split('.');
        if (t.length !== 3 || t[0] !== 'v1') return null;
        try {
            var s = JSON.parse(decodeURIComponent(escape(atob(t[1].replace(/-/g, '+').replace(/_/g, '/')))));
            return (s && s.e > Date.now()) ? s : null;
        } catch {
            return null;
        }
    }

    function api(path, opts, withAuth) {
        opts = opts || {};
        var headers = { 'Content-Type': 'application/json' };
        if (withAuth !== false) {
            var t = readToken();
            if (t) headers['Authorization'] = 'Bearer ' + t;
        }
        var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 20000) : null;
        return request(path, {
            method: opts.method || 'GET',
            headers: headers,
            body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
            signal: ctrl ? ctrl.signal : undefined
        }).then(function (res) {
            clearTimeout(timer);
            return res.text().then(function (text) {
                var data = null;
                try {
                    data = text ? JSON.parse(text) : null;
                } catch {
                    data = null;
                }
                if (!res.ok) {
                    var msg = (data && data.error) ? data.error : 'Koneksi ke server gagal (' + res.status + ')';
                    // 401 di /auth/login berarti kredensial salah, tampilkan pesan asli server.
                    if (res.status === 401 && path !== '/auth/login') {
                        saveToken(null);
                        msg = 'Sesi berakhir, silakan login kembali.';
                    }
                    var err = new Error(msg);
                    err.status = res.status;
                    throw err;
                }
                return data;
            });
        }, function (errFetch) {
            clearTimeout(timer);
            if (errFetch && errFetch.name === 'AbortError') throw new Error('Koneksi ke server lambat. Coba lagi.');
            throw errFetch;
        });
    }

    window.AuthBridge = {
        login: function (username, password) {
            return api('/auth/login', { method: 'POST', body: { username: username, password: password } }, false).then(function (r) {
                saveToken(r.token);
                try {
                    localStorage.setItem('zeroix_last_active', String(Date.now()));
                    sessionStorage.removeItem('zeroix_kick_reason');
                    localStorage.removeItem('zeroix_kick_reason');
                } catch {
                    // Abaikan kegagalan storage
                }
                return r.user;
            });
        },
        verify: function () {
            return api('/auth/verify').then(function (r) { return r.user; });
        },
        logout: function () {
            return api('/auth/logout', { method: 'POST' }).catch(function () { return null; }).then(function () {
                saveToken(null);
                try {
                    localStorage.removeItem('zeroix_last_active');
                    sessionStorage.removeItem('zeroix_kick_reason');
                    localStorage.removeItem('zeroix_kick_reason');
                } catch {
                    // Abaikan kegagalan storage
                }
            });
        },
        changePassword: function (current, next) {
            var body = { next: next };
            if (current) body.current = current;
            return api('/auth/change-password', { method: 'POST', body: body });
        },
        session: sessionInfo
    };

    function Snapshot(path, value) {
        this._path = path;
        this._value = value;
        var parts = path.split('/');
        this.key = parts[parts.length - 1] || null;
    }
    Snapshot.prototype.val = function () { return this._value; };
    Snapshot.prototype.exists = function () { return this._value !== null && this._value !== undefined; };
    Snapshot.prototype.numChildren = function () { return this._value ? Object.keys(this._value).length : 0; };
    Snapshot.prototype.child = function (k) {
        var v = (this._value && this._value[k] !== undefined) ? this._value[k] : null;
        return new Snapshot(this._path + '/' + k, v);
    };
    Snapshot.prototype.forEach = function (cb) {
        if (!this._value) return false;
        return Object.keys(this._value).some(function (k) {
            var s = new Snapshot(this._path + '/' + k, this._value[k]);
            return cb(s) === true;
        }, this);
    };
    Snapshot.prototype.exportVal = function () { return this._value; };

    function cloneOpts(o) {
        return { orderBy: o ? o.orderBy : null, limitToLast: o ? o.limitToLast : null };
    }

    var listeners = [];

    var Ref = function (path, opts) { this._init(path, opts); };
    Ref.prototype._init = function (path, opts) {
        this._path = String(path || '').replace(/^\/+|\/+$/g, '');
        this._opts = cloneOpts(opts);
    };
    Object.defineProperty(Ref.prototype, 'key', {
        get: function () {
            var parts = this._path.split('/');
            return parts[parts.length - 1] || null;
        }
    });
    Ref.prototype.child = function (k) { return new Ref(this._path + '/' + k, this._opts); };
    Ref.prototype.getKey = function () { return new Snapshot(this._path, null).key; };
    Ref.prototype.orderByChild = function (field) {
        var r = new Ref(this._path, this._opts);
        r._opts.orderBy = field;
        return r;
    };
    Ref.prototype.orderByKey = function () { return this; };
    Ref.prototype.limitToLast = function (n) {
        var r = new Ref(this._path, this._opts);
        r._opts.limitToLast = parseInt(n, 10);
        return r;
    };
    Ref.prototype.limitToFirst = function () { return this; };

    function relUrl(path, opts) {
        if (!opts || (!opts.orderBy && !opts.limitToLast)) return '/db/' + path;
        var s = '/db/' + path + '?';
        var parts = [];
        if (opts.orderBy) parts.push('orderBy=' + encodeURIComponent(opts.orderBy));
        if (opts.limitToLast) parts.push('limitToLast=' + opts.limitToLast);
        return s + parts.join('&');
    }

    function fetchValue(path, opts) {
        return api(relUrl(path, opts)).then(function (v) { return new Snapshot(path, v); });
    }

    Ref.prototype.once = function (eventType, cb) {
        void eventType;
        return fetchValue(this._path, this._opts).then(function (snap) {
            if (cb) cb(snap);
            return snap;
        });
    };
    Ref.prototype.on = function (eventType, cb, cancel) {
        void eventType;
        var self = this;
        var entry = {
            ref: self,
            timer: null,
            active: true,
            inFlight: false,
            hasEmitted: false,
            lastSerialized: null
        };
        function runPoll(isInitial) {
            if (!entry.active || entry.inFlight) return;
            entry.inFlight = true;
            fetchValue(self._path, self._opts).then(function (snap) {
                entry.inFlight = false;
                if (!entry.active) return;
                var val = snap.val();
                var serialized;
                try {
                    serialized = val === undefined ? 'null' : JSON.stringify(val);
                } catch {
                    serialized = null;
                }
                if (entry.hasEmitted && serialized !== null && serialized === entry.lastSerialized) {
                    return;
                }
                entry.hasEmitted = true;
                entry.lastSerialized = serialized;
                cb(snap);
            }).catch(function (e) {
                entry.inFlight = false;
                if (!entry.active) return;
                if (cancel) {
                    cancel(e);
                } else if (isInitial && !entry.hasEmitted) {
                    entry.hasEmitted = true;
                    entry.lastSerialized = 'null';
                    cb(new Snapshot(self._path, null));
                }
            });
        }
        // Polling tiap 6 detik supaya halaman manajemen tetap sinkron tanpa SDK;
        // callback hanya dipanggil saat data berubah dan error sementara tidak mengosongkan UI.
        entry.timer = setInterval(function () { runPoll(false); }, 6000);
        listeners.push(entry);
        runPoll(true);
        return cb;
    };
    Ref.prototype.off = function () {
        var self = this;
        listeners = listeners.filter(function (l) {
            if (!self._path || l.ref._path === self._path) {
                l.active = false;
                clearInterval(l.timer);
                return false;
            }
            return true;
        });
    };

    Ref.prototype.set = function (value) { return api('/db/' + this._path, { method: 'PUT', body: value }); };
    Ref.prototype.update = function (value) { return api('/db/' + this._path, { method: 'PATCH', body: value }); };
    Ref.prototype.remove = function () { return api('/db/' + this._path, { method: 'DELETE' }); };

    var PUSH_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
    function generateKey() {
        var now = Date.now();
        var out = [];
        for (var i = 7; i >= 0; i--) {
            out.push(PUSH_CHARS.charAt(now % 64));
            now = Math.floor(now / 64);
        }
        for (var j = 0; j < 4; j++) out.push(PUSH_CHARS.charAt(Math.floor(Math.random() * 64)));
        return out.join('');
    }

    function PushThenable(ref, promise) {
        this.key = ref._path.split('/').pop();
        this._ref = ref;
        this._promise = promise;
    }
    PushThenable.prototype.then = function (ok, fail) { return this._promise.then(ok, fail); };
    PushThenable.prototype.catch = function (f) { return this._promise.catch(f); };

    Ref.prototype.push = function (value) {
        var key = generateKey();
        var child = this.child(key);
        var self = this;
        function postPush(v) {
            return api('/db/' + self._path, { method: 'POST', body: v }).then(function (r) {
                var serverKey = (r && r.key) ? r.key : key;
                return self.child(serverKey);
            });
        }
        if (value !== undefined) return new PushThenable(child, postPush(value));
        child.set = function (v) { return postPush(v); };
        return child;
    };

    Ref.prototype.transaction = function (fn, done) {
        var self = this;
        return fetchValue(self._path, self._opts).then(function (snap) {
            var next = fn(snap.val());
            return api('/db/' + self._path, { method: 'PUT', body: next }).then(function () {
                if (done) done(null, true);
                return { committed: true, snapshot: new Snapshot(self._path, next) };
            }).catch(function (e) {
                if (done) done(e, false);
                return { committed: false, snapshot: null };
            });
        }).catch(function (e) {
            if (done) done(e, false);
            return { committed: false, snapshot: null };
        });
    };

    Ref.prototype.onDisconnect = function () {
        return {
            set: function () { return Promise.resolve(); },
            cancel: function () { return Promise.resolve(); }
        };
    };

    window.firebase = {
        apps: ['worker-bridge'],
        initializeApp: function () { return window.firebase; },
        database: function () {
            return {
                ref: function (p) { return new Ref(p); }
            };
        }
    };

    // Watchdog sesi 5 jam untuk auto-logout saat tab idle atau ditinggalkan
    (function () {
        var TIMEOUT_5H_MS = 5 * 60 * 60 * 1000;
        var THROTTLE_MS = 15 * 1000;
        var lastSaved = 0;
        var authKeys = [
            'fzb_token', 'panel_user_id', 'user_id', 'user_id_ptero',
            'panel_username', 'username', 'panel_role', 'role',
            'panel_password', 'ptero_user_id', 'zeroix_last_active'
        ];

        function hasSession() {
            try {
                return !!(localStorage.getItem('panel_user_id') || localStorage.getItem('user_id') || localStorage.getItem('fzb_token'));
            } catch {
                return false;
            }
        }

        function clearAuthSession() {
            for (var i = 0; i < authKeys.length; i++) {
                try {
                    localStorage.removeItem(authKeys[i]);
                } catch {
                    // Abaikan kegagalan hapus storage
                }
            }
        }

        function recordActivity(force) {
            if (!hasSession()) return;
            var now = Date.now();
            if (force || (now - lastSaved >= THROTTLE_MS)) {
                lastSaved = now;
                try {
                    localStorage.setItem('zeroix_last_active', String(now));
                } catch {
                    // Abaikan kegagalan storage
                }
            }
        }

        function checkSessionTimeout() {
            if (!hasSession()) return false;
            var raw = null;
            try {
                raw = localStorage.getItem('zeroix_last_active');
            } catch {
                raw = null;
            }
            var now = Date.now();
            if (!raw) {
                recordActivity(true);
                return false;
            }
            var last = parseInt(raw, 10);
            if (!isNaN(last) && (now - last) >= TIMEOUT_5H_MS) {
                clearAuthSession();
                try {
                    sessionStorage.setItem('zeroix_kick_reason', 'timeout_5h');
                    localStorage.setItem('zeroix_kick_reason', 'timeout_5h');
                } catch {
                    // Abaikan kegagalan tulis kick reason
                }

                var path = (window.location.pathname || '').toLowerCase();
                var isLogin = path.endsWith('/login.html') || path.endsWith('/login') || path === 'login.html';
                var isPublic = path.endsWith('/store.html') || path.endsWith('/store')
                    || path.endsWith('/index.html') || path === '/' || path === ''
                    || path.endsWith('/status') || path.endsWith('/status.html')
                    || path.endsWith('/syarat-ketentuan') || path.endsWith('/syarat-ketentuan.html')
                    || path.endsWith('/privasi') || path.endsWith('/privasi.html')
                    || path.endsWith('/promo-video') || path.endsWith('/promo-video.html')
                    || path.endsWith('/kotak_masukan') || path.endsWith('/kotak_masukan.html')
                    || path.endsWith('/404') || path.endsWith('/404.html');

                if (!isLogin && !isPublic) {
                    window.location.replace('login.html');
                } else if (isLogin && typeof window.checkZeroixKickReason === 'function') {
                    window.checkZeroixKickReason();
                }
                return true;
            }
            return false;
        }

        if (hasSession()) {
            if (!checkSessionTimeout()) recordActivity(false);
        }

        var userEvents = ['mousedown', 'keydown', 'touchstart', 'scroll', 'click'];
        for (var j = 0; j < userEvents.length; j++) {
            window.addEventListener(userEvents[j], function () { recordActivity(false); }, { passive: true });
        }

        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'hidden') {
                recordActivity(true);
            } else if (document.visibilityState === 'visible') {
                if (!checkSessionTimeout()) recordActivity(true);
            }
        });

        window.addEventListener('pagehide', function () { recordActivity(true); });
        window.addEventListener('beforeunload', function () { recordActivity(true); });

        window.addEventListener('pageshow', function () {
            if (!checkSessionTimeout()) recordActivity(false);
        });
        window.addEventListener('focus', function () {
            if (!checkSessionTimeout()) recordActivity(false);
        });

        setInterval(function () {
            checkSessionTimeout();
        }, 30000);

        window.ZeroixSessionGuard = {
            check: checkSessionTimeout,
            touch: function () { recordActivity(true); },
            timeoutMs: TIMEOUT_5H_MS
        };
    })();
})();
