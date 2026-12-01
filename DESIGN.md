# ZeroixDark Design Specification — Cyber Terminal Dark Green Glossy

## 1. Visual Direction & Theme Identity
- **Nama Tema**: Cyber Terminal — Dark Green Glossy
- **Karakteristik Utama**:
  - Estetika **modern cyber-terminal** berbasis permukaan kaca/obsidian hijau gelap mengilap (*dark green glossy*) dengan *specular top-bevel* tipis (`rgba(167, 243, 208, 0.22)`), garis tepi presisi emerald, dan bilah status bergaya terminal sistem.
  - Tetap bersih, ikonik, mudah dibaca, dan bebas dekorasi murahan (tanpa animasi ketik palsu, tanpa glow berlebihan di setiap baris, tanpa emoji Unicode).
  - **Konsistensi Total**: Seluruh halaman publik, autentikasi, toko, status infrastruktur, dashboard, dan panel manajemen admin memakai token desain serta komponen mobile yang seragam.

## 2. Measured Color Tokens (WCAG AA/AAA Verified)
| Token | Hex / Value | Fungsi | Rasio Kontras Terukur |
|---|---|---|---|
| `--bg` | `#030907` | Kanvas obsidian forest utama | `19.06:1` dg `#ecfdf5` |
| `--surface` | `#07140f` | Permukaan panel utama (glossy emerald obsidian) | `17.86:1` dg `#ecfdf5` |
| `--surface-2` | `#0c1f17` | Permukaan elevated, card hover, bar atas | `16.29:1` dg `#ecfdf5` |
| `--input-bg` | `#040d09` | Sumur input & kotak terminal data | `>= 18:1` dg `#ecfdf5` |
| `--line` | `#163d2d` | Hairline pembatas kartu & tabel | Struktural |
| `--line-strong` | `#2a7556` | Border input aktif, fokus & kontrol interaktif | `>= 3.0:1` ui boundary |
| `--ink` | `#ecfdf5` | Teks utama crisp mint-white | `17.86:1` di `--surface` |
| `--muted` | `#98c7b3` | Teks sekunder, label, subjudul | `10.00:1` di `--surface` |
| `--primary` / `--accent` | `#10b981` | Emerald utama tombol glossy & indikator aktif | `7.42:1` di `--surface` |
| `--primary-hi` | `#34d399` | Highlight teks aksen, prompt terminal, fokus | `9.79:1` di `--surface` |
| `--btn-ink` | `#02120b` | Teks kontras tinggi di atas tombol primary glossy | `7.57:1`–`9.99:1` |
| `--success` | `#4ade80` | Status online / aktif | `10.80:1` di `--surface` |
| `--warning` | `#fbbf24` | Status peringatan / maintenance | `11.27:1` di `--surface` |
| `--danger` | `#f87171` (`#dc2626` solid btn) | Status error / aksi destruktif | `6.80:1` / `4.83:1` |
| `--glossy-surface` | `linear-gradient(180deg, rgba(16, 185, 129, 0.09) 0%, rgba(7, 20, 15, 0.98) 42%, #05100b 100%)` | Permukaan panel dark green glossy | Tetap solid pada area teks |
| `--glossy-btn` | `linear-gradient(180deg, #34d399 0%, #10b981 52%, #059669 100%)` | Tombol CTA primer dark green glossy | `>= 7.5:1` dg `--btn-ink` (`#02120b`) untuk upper/mid, atau gunakan gradient `#34d399 -> #10b981` |

## 3. Typography & Terminal Hierarchy
- **UI & Display**: `Sora`, `system-ui`, `-apple-system`, `sans-serif`.
- **Telemetry & Terminal**: `JetBrains Mono`, monospace — dipakai untuk ID node, status prompt (`[SYS::READY]`), invoice, jam aktif, harga, kuota CPU/RAM, dan metrik `tabular-nums`.

## 4. Mobile Anti-Crowding & Touch Standards (`<= 768px`, `<= 540px`)
- **Minimum Touch Target**: Semua tombol aksi, ikon header, input, dan link navigasi minimal `44px x 44px` (`min-height: 44px`, tombol ikon minimal `44px x 44px`).
- **Minimum Spacing / Gap**:
  - Navbar / Header controls mobile: `gap >= 10px`. Dilarang menjejal 4+ tombol ikon tanpa label di satu baris sempit (`<= 420px`); gunakan menu drawer/burger terstruktur atau pengelompokan aksi yang lega.
  - Grup aksi tabel & kartu (`.action-group`, `.action-cell`, `.actions`): `gap >= 8px`, `flex-wrap: wrap`.
- **Safe Wrapping**: Zero horizontal scroll di viewport `360px` dan `390px` (`overflow-x: clip`, `min-width: 0` pada grid/flex children).
