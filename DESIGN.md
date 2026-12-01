# ZeroixDark Design Specification — Midnight Slate Blue (Clean & Fresh)

## 1. Visual Direction & Theme Identity
- **Nama Tema**: Midnight Slate Blue — Clean & Fresh
- **Karakteristik Utama**:
  - Estetika **dark blue modern** yang ringkas, bersih, dan segar berbasis kanvas midnight slate (`#060b16`), permukaan panel navy-slate (`#0c1526`), highlight tepi atas ultra-halus (`rgba(186, 230, 253, 0.14)`), dan aksen sky-azure (`#38bdf8` / `#0ea5e9`).
  - Tetap bersih, ikonik, mudah dibaca, dan bebas dekorasi murahan (tanpa animasi ketik palsu, tanpa glow berlebihan di setiap baris, tanpa emoji Unicode).
  - **Konsistensi Total**: Seluruh halaman publik, autentikasi, toko, status infrastruktur, dashboard, dan panel manajemen admin memakai token desain serta komponen mobile yang seragam.

## 2. Measured Color Tokens (WCAG AA/AAA Verified)
| Token | Hex / Value | Fungsi | Rasio Kontras Terukur |
|---|---|---|---|
| `--bg` | `#060b16` | Kanvas midnight navy utama | `18.2:1` dg `#f1f5f9` |
| `--surface` | `#0c1526` | Permukaan panel utama (clean slate navy) | `16.5:1` dg `#f1f5f9` |
| `--surface-2` | `#132038` | Permukaan elevated, card hover, bar atas | `14.1:1` dg `#f1f5f9` |
| `--input-bg` | `#08101e` | Sumur input & kotak data terstruktur | `>= 17:1` dg `#f1f5f9` |
| `--line` | `#1d2f4d` | Hairline pembatas kartu & tabel | Struktural |
| `--line-strong` | `#2d4a78` | Border input aktif, fokus & kontrol interaktif | `>= 3.0:1` ui boundary |
| `--ink` | `#f1f5f9` | Teks utama crisp ice-slate | `16.5:1` di `--surface` |
| `--muted` | `#94a3b8` | Teks sekunder, label, subjudul | `7.3:1` di `--surface` |
| `--primary` / `--accent` | `#38bdf8` | Sky-azure highlight teks aksen, ikon, fokus | `9.0:1` di `--surface` |
| `--primary-solid` | `#0ea5e9` | Base tombol aksi primer & indikator aktif | `6.7:1` dg `#031525` |
| `--btn-ink` | `#031525` | Teks kontras tinggi di atas tombol primary | `6.7:1`–`9.2:1` |
| `--success` | `#4ade80` | Status online / aktif | `10.5:1` di `--surface` |
| `--warning` | `#fbbf24` | Status peringatan / maintenance | `11.0:1` di `--surface` |
| `--danger` | `#f87171` (`#dc2626` solid btn) | Status error / aksi destruktif | `6.7:1` / `4.83:1` |
| `--glossy-surface` | `linear-gradient(180deg, rgba(56, 189, 248, 0.05) 0%, #0c1526 38%, #0a1220 100%)` | Permukaan panel dark blue clean | Tetap solid pada area teks |
| `--glossy-btn` | `linear-gradient(180deg, #38bdf8 0%, #0ea5e9 100%)` | Tombol CTA primer dark blue clean | `6.7:1`–`9.2:1` dg `--btn-ink` (`#031525`) |

## 3. Typography & Terminal Hierarchy
- **UI & Display**: `Sora`, `system-ui`, `-apple-system`, `sans-serif`.
- **Telemetry & Terminal**: `JetBrains Mono`, monospace — dipakai untuk ID node, status prompt (`[SYS::READY]`), invoice, jam aktif, harga, kuota CPU/RAM, dan metrik `tabular-nums`.

## 4. Mobile Anti-Crowding & Touch Standards (`<= 768px`, `<= 540px`)
- **Minimum Touch Target**: Semua tombol aksi, ikon header, input, dan link navigasi minimal `44px x 44px` (`min-height: 44px`, tombol ikon minimal `44px x 44px`).
- **Minimum Spacing / Gap**:
  - Navbar / Header controls mobile: `gap >= 10px`. Dilarang menjejal 4+ tombol ikon tanpa label di satu baris sempit (`<= 420px`); gunakan menu drawer/burger terstruktur atau pengelompokan aksi yang lega.
  - Grup aksi tabel & kartu (`.action-group`, `.action-cell`, `.actions`): `gap >= 8px`, `flex-wrap: wrap`.
- **Safe Wrapping**: Zero horizontal scroll di viewport `360px` dan `390px` (`overflow-x: clip`, `min-width: 0` pada grid/flex children).
