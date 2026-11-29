# Firebase Static Website — v7.2 (Pasca-Insiden "HACK BY RANDALUXEVA")

**9 Oktober-lewat + 21 Oktober 2026 = situs `zeroixdarkmarket.web.id` di-deface dan
SEMUA password user terbaca orang.** Penyebabnya: rules database lama memakai
`.read: true, .write: true`, jadi siapa pun bisa membaca/menulis seluruh database.
Aplikasi ini sudah dirombak: **database dikunci total dan semua akses data melewati
Cloudflare Worker.**

---

## 1. Penjelasan arsitektur baru (v7.2)

```
Browser (login.html, index.html, dst.)
    │  fetch + Bearer token sesi (HMAC)
    ▼
Cloudflare Worker  zeroix-gatekeeper
    │  ?auth=FIREBASE_SECRET  (menembus rules)
    ▼
Firebase Realtime Database   ── rules: ".read": false, ".write": false
```

- Password **tidak pernah disimpan plaintext lagi**: PBKDF2-SHA256 (100.000 iterasi — batas maksimal PBKDF2 di Cloudflare Workers, salt acak per-akun,
  salt acak) → format `pbkdf2$<iter>$<salt>$<hash>`. Password lama (plaintext) otomatis
  di-upgrade ke hash saat login pertama setelah Worker baru aktif.
- Password tidak lagi disimpan di browser (tidak ada lagi `localStorage panel_password`).
- Token sesi: `v1.<payload>.<hmac>` bertanda tangan `AUTH_SECRET`, masa berlaku 24 jam,
  role/token dipakai untuk aturan tulis per-node (lihat bagian 4).
- Login gagal lebih dari 10x per IP dalam 10 menit → diblokir (429).

### File yang menyusun sistem

| File | Peran |
|---|---|
| `workers.js` | Deploy ke Cloudflare Worker (di-replace penuh) |
| `db-bridge.js` | Pengganti Firebase SDK di semua halaman (baru) |
| `login.html` | Login lewat `/auth/login` (tanpa baca tabel users) |
| `config.js` | `getWorkerUrl()` dipakai `db-bridge.js` sebagai pusat data |

---

## 2. Yang WAJIB kamu lakukan di console (urutan!)

### Langkah 0 — Kunci database SEKARANG
Firebase Console → **Realtime Database → Rules** → paste:

```json
{
  "rules": {
    ".read": false,
    ".write": false
  }
}
```

Situs lama (sebelum upgrade kode) memang macet — itu memang disengaja supaya
hacker tidak bisa menulis lagi.

### Langkah 1 — Ambil Database Secret
Firebase Console → Project Settings → **Service accounts** → tab **Database secrets**
→ tampilkan secret. Simpan aman.

### Langkah 2 — Pastikan env Cloudflare
Cloudflare Dashboard → Workers & Pages → `zeroix-gatekeeper` → Settings →
**Variables and Secrets**:

| Nama | Isi |
|---|---|
| `FIREBASE_SECRET` | Database secret dari langkah 1 |
| `AUTH_SECRET` | String acak panjang (mis. 40+ karakter), demi token sesi |
| `PRVT_API`, `PUB_API`, `PUB_V2_API`, `JAGOBAYAR_LIVE_KEY`, `JAGOBAYAR_SANDBOX_KEY`, `JAGOBAYAR_MODE` | Key panel Pterodactyl & JagoBayar API (`live` / `sandbox`) |

Jika `AUTH_SECRET` tidak diisi, fallback ke `FIREBASE_SECRET` (boleh, tapi lebih baik dipisah).

### Langkah 3 — Deploy `workers.js`
Ganti isi Worker lama dengan file `workers.js` dari repo ini → Deploy.
**Jangan sampai env/secret hilang** saat mereplace.

### Langkah 4 — Upload file statis
Push semua file (termasuk `db-bridge.js` baru) ke deploy statis (Vercel / host domain).
File HTML lama TIDAK BOLEH campur dengan worker lama versi lama.

### Langkah 5 — Bersihkan database (lihat `PANDUAN_PEMBERSIHAN.md`)
Hapus akun `barmods` (jika bukan milikmu), ~10 uid sampah, dan reset password
seluruh user.

---

## 3. Aturan mari "siapa boleh apa" (server-side, di Worker)

| Node | Baca | Tulis |
|---|---|---|
| `store_products`, `store_settings`, `store_stats` | publik/anonim | `pemilik` (stats anonim masih bisa ±1/step untuk counter views/likes) |
| `users/{uid sendiri}` | token pemilik akun | data diri: `isOnline, lastActive, lastLoginAt, updatedAt, usernameLower, profilePic` (password → hanya via `/auth/change-password`) |
| `users/*` lainnya (buat, edit, hapus) | token | `pemilik`; partner `partner_public(v2)` hanya boleh **membuat** akun baru (bukan role `pemilik`) |
| `pengumuman_global` | token / anonim | **hanya `pemilik`** ← pintu deface tadi |
| `activity_logs` | token | push: semua user; hapus: `pemilik` |
| `notifikasi` | token | hapus per-item: semua user; **osongkan semua**: `pemilik` |
| `ptero_users_expired`, `ptero_servers_expired`, `ptero_sweeper_state` | token | semua role kecuali `demo` |
| node tidak dikenal | token | ditolak |

Role `demo` hanya boleh update `isOnline/lastActive/lastLoginAt` miliknya. Password plaintext yang
masuk ke `/db` selalu di-hash oleh Worker (hash PBKDF2) sebelum disimpan.

**Presensi online:** `isOnline` bukan lagi penanda siapa yang sedang online karena
akses database tidak ada koneksi persisten (onDisconnect tak berlaku). Setiap halaman
terbuka menulis denyut `lastActive` tiap ±1 menit; pembaca (dashboard & Kelola Akses
Web) menganggap online hanya jika `isOnline === true` dan `lastActive` masih < 3 menit.
Log out mematikan `isOnline` via Worker `/auth/logout`; tab yang ditutup langsung
otomatis termasuk offline setelah 3 menit.

**Auto-logout:** token sesi membawa `iat` (waktu terbit). Baris user bisa menyimpan
`passwordChangedAt`. Kapan pun password user berubah — dari dirinya sendiri lewat
menu ganti sandi, atau di-reset oleh admin/pemilik lewat halaman kelola — Worker mematikan
semua token yang terbit **sebelum** momen itu. Efeknya: perangkat lain (atau selah yang
mencuri token) langsung ditendang ke halaman login, meski token-nya baru 5 menit usianya.
Halaman guard membaca baris user secara live tiap polling, jadi perubahan itu kena dalam
±6 detik. Ganti role user juga berlaku setara (role mismatch = sesi mati).

---

## 4. Endpoint Worker baru

| Endpoint | Fungsi |
|---|---|
| `POST /auth/login` | verifikasi username+password → token sesi |
| `GET /auth/verify` | cek token sesi + data user live (tanpa password) |
| `POST /auth/logout` | offline + catat log |
| `POST /auth/change-password` | `{current?, next}` → hash baru **+ mencabut semua sesi user tsb (auto-logout semua perangkat)** |
| `GET/PUT/PATCH/POST/DELETE /db/<path>` | proxy database (token, aturan per role) |
| `/pay/*` | pembayaran QRIS toko (tidak berubah) |
| `/` proxy panel Pterodactyl | tidak berubah |

---

## 5. Setup akun baru & lisensi (tidak berubah secara konsep)

- `pemilik` bebas expired; aplikasi lain wajib punya `expiredAt` > sekarang.
- `manage_expired.html` tetap hanya untuk `pemilik`.
- Akun baru dibuat melalui `manage_panel_users.html` atau otomatis dari pembayaran toko
  (-author/admin via Worker, masa aktif 30 hari).

---

## 6. Test cepat selesai install

1. Password admin-mu login normal? → pastikan.
2. Buka Firebase Console → Realtime Database → pastikan rules `.read: false`.
3. Buka `https://<worker>/auth/verify` tanpa token → harus 401.
4. Klik "Uji Broadcast" dari dashboard → pesan muncul seperti biasa.
5. Buat user demo dari `manage_panel_users.html` → login demo → coba ganti broadcast → harus ditolak.

---

## 7. Catatan keamanan sisa yang perlu kamu putuskan (jadwal guideline)

1. **IMGBB key** di `manage_products.html` masih plaintext di front-end → dapat dirotate kapan saja & set akun; pindahkan ke Worker kalau ingin sempurna.
2. Rate limit login berjalan per-replica Cloudflare — bukan klik jahat se-juta, tapi cukup memperlambat pelaku. Pertimbangkan Cloudflare WAF rule bila serangan besar.
3. Berikan limit iterasi PBKDF2 & TTL token via konstanta di `workers.js` bila mau diubah.

---

## 8. Dashboard berhenti di "⏳" / "Err" — `workers.dev` diblokir ISP

**Gejala:** halaman utama terbuka, tapi statistik node tetap "⏳" lama/berubah
"Err", broadcast dan login ikut gagal. Worker sendiri sehat.

**Penyebab (25 Okt 2026):** DNS ISP (XL/Axis) mengarahkan
`zeroix-gatekeeper.benak211.workers.dev` ke `blockpage.xlaxiata.id`, jadi request
dari HP tidak pernah sampai ke Cloudflare. Ini bukan bug hitung/scan di kode.
Cek dari HP:

```bash
getent hosts zeroix-gatekeeper.benak211.workers.dev
# kalau muncul blockpage.xlaxiata.id -> DNS ISP memblokir
```

Bisa juga cek lewat <https://dnschecker.org> (cari hostname Worker di atas).

**Solusi permanen (SUDAH DIIMPLEMENTASIKAN DI KODE — tinggal 1 langkah console):**

Kode sekarang memakai **Custom Domain sebagai URL utama**, dengan domain
`workers.dev` lama tetap dipertahankan sebagai **cadangan otomatis**.
`config.js`:

```js
WORKER_URL_PRIMARY:  'https://api.zeroixdarkmarket.web.id',   // bebas blokir ISP
WORKER_URL_FALLBACK: 'https://zeroix-gatekeeper.benak211.workers.dev', // cadangan
```

Semua halaman mengirim request lewat `GlobalConfig.workerFetch(path, opts)`,
yang aturannya:

- **Gagal di level jaringan saja** (DNS diblokir / TLS gagal / offline → `TypeError`)
  yang dicoba ulang ke domain cadangan, lalu diingat untuk request berikutnya.
- **Respons HTTP apa pun (401/403/500) TIDAK diulang.** Itu jawaban asli server;
  mengulangnya bisa membuat tagihan QRIS di `/pay/*` **dobel**.

Jadi selama custom domain belum dipasang, situs tetap berperilaku persis
seperti sebelumnya (jalan di Wi-Fi/VPN). Begitu custom domain aktif, otomatis
dipakai dan tidak lagi tergantung Wi-Fi/VPN/Private DNS.

**Langkah yang harus kamu lakukan (sekali saja):**

1. Cloudflare Dashboard → **Workers & Pages** → `zeroix-gatekeeper` →
   **Settings** → **Domains & Routes** → **Add** → **Custom domain**.
2. Isi `api.zeroixdarkmarket.web.id` → **Add domain** → tunggu status **Active**
   (SSL otomatis, biasanya 1–3 menit).
3. Upload file yang berubah ke Vercel: `config.js`, `db-bridge.js`,
   `api-services.js`, dan semua `.html` (versi cache `?v=` sudah dinaikkan
   `config.js?v=75`, `db-bridge.js?v=74` — supaya pengunjendapat file baru).

Catatan: `zeroixdarkmarket.web.id` sudah berada di nameserver Cloudflare
(`liberty` + `jim`), jadi tidak perlu pindah hosting. Pastikan zone itu ada di
**akun Cloudflare yang sama** dengan Worker-nya.

**Verifikasi selesai:**

```bash
# Harus menunjukkan IP Cloudflare (104.x / 172.67.x), BUKAN blockpage:
getent hosts api.zeroixdarkmarket.web.id
```

Lalu buka situs dari data seluler: daftar produk, login, dan dashboard harus
muncul tanpa perlu ganti Private DNS/VPN.

**Darurat (kalau custom domain belum sempat dipasang):** aktifkan Private DNS
Android ke `one.one.one.one` (atau `dns.google`), atau pakai Wi-Fi/VPN, lalu
reload. Override cepat tanpa deploy lewat console browser di domain situs:

```js
localStorage.setItem('zeroix_worker_url', 'https://api.zeroixdarkmarket.web.id')
// hapus override:
localStorage.removeItem('zeroix_worker_url')
```

Tidak perlu mengubah `ALLOWED_ORIGINS` di Worker: yang dicek tetap origin
situs (`https://zeroixdarkmarket.web.id`), bukan domain API-nya.
