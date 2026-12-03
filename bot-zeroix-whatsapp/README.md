# Bot WhatsApp ZeroixDark (Serba Tombol · Pterodactyl Ready)

Bot WhatsApp ringan memakai `@whiskeysockets/baileys` (`github:RahmadTenpoles/baileys`) untuk mengelola **Opsi 4 (Mode Instant Auto-Unlock)**, pantau transaksi QRIS, kirim akses panel/web ke pembeli lewat 1 tombol, cek node Pterodactyl live, atur komisi referral, serta menerima webhook pengingat expired (`WA_GATEWAY_URL`).

## Fitur Utama (Serba Tombol)
- **Dashboard Owner (`menu`)**:
  - Toggle **Instant Auto-Unlock (Opsi 4)** (`Nyala / Mati`) langsung ke Firebase `store_settings/instantUnlock`.
  - Daftar **15 Order Terbaru** dalam menu pilih (`single_select`) lengkap dengan tombol **Cek Lunas JagoBayar**, **Deploy / Terapkan Sekarang**, **Kirim Akses ke Pembeli**, dan **Salin Data Akun**.
  - **Telemetri Node Live** (`Private`, `Public DE`, `Public V2`).
  - **Atur Komisi Referral (%)** cepat via tombol preset `0%`, `5%`, `10%`, `15%`.
- **Auto-Responder Pelanggan**:
  - Ketika pembeli mengirim pesan apa saja atau menyalin `*BUKTI TRANSAKSI*` / `INV-...` ke chat bot, bot otomatis mengecek status pembayaran QRIS. Jika lunas dan mode **Instant Auto-Unlock** aktif (atau nomor WA cocok), bot langsung membalas dengan tombol **Buka Halaman Login** + **Salin Data Akun**. Jika manual, bot langsung mengirim alert ke WhatsApp Owner dengan 1 tombol **Kirim Akses ke Pembeli**.
- **Webhook Pengingat Expired (`POST /webhook/reminder`)**:
  - Siap menerima payload dari Cloudflare Worker `WA_GATEWAY_URL` untuk mengirim pesan pengingat H-3 / H-1 / masa tenggang dilengkapi tombol URL **Perpanjang 1-Klik Sekarang**.

## Cara Pasang di Panel Pterodactyl (Node.js Egg)
1. Upload isi folder `bot-zeroix-whatsapp/` ke container server Pterodactyl kamu (atau `git pull` repo ini dan set working/startup ke `bot-zeroix-whatsapp`).
2. Pastikan menggunakan **Node.js 18 / 20+** (Pterodactyl Egg Node.js).
3. Atur **Startup Command**:
   ```bash
   npm start
   ```
   *(Bot punya `src/ensureDeps.js` yang otomatis memeriksa seluruh modul utama & transitif Baileys lalu menjalankan `npm install --omit=dev --no-audit --no-fund --no-bin-links` serta ekstraksi streaming runtime Baileys bila ada modul yang kurang, tanpa perlu `git` CLI dan tanpa menimpa `.env` kamu.)*
4. Isi Environment Variables (bisa langsung di file `.env` atau tab **Startup** Pterodactyl):
   - `WA_PAIRING_NUMBER` = Nomor WhatsApp yang dipakai jadi bot (awalan `62`, mis. `62851xxx`).
   - `WA_PAIRING_CODE` = Kode pairing 8 karakter huruf besar/angka (default `ZEROIXWA`).
   - `WA_OWNER_NUMBERS` = Nomor WhatsApp Owner (pisahkan koma jika >1, awalan `62`).
   - `FIREBASE_SECRET` = Database Secret Firebase (sama dengan yang dipasang di Cloudflare Worker).
   - `WA_GATEWAY_TOKEN` = Opsional token Bearer jika menghubungkan `WA_GATEWAY_URL` Cloudflare Worker ke endpoint `http://<IP_BOT>:<PORT>/webhook/reminder`.
5. Jalankan server, lalu lihat **Pairing Code 8-digit** di Console Pterodactyl dan masukkan di WhatsApp → **Perangkat Tertaut** → **Tautkan dengan Nomor Telepon**.
