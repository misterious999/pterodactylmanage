# DESIGN.md - ZeroixDark

Dial: ENERGY 2 / RHYTHM 2 / MOTION 1

## Product & Visual Identity
ZeroixDark is a Pterodactyl panel storefront, reseller control center, and live infrastructure telemetry monitor (`zeroixdarkmarket.web.id`).
The visual system follows **Infra Dark Minimalis & Presisi**: dark slate workstation surfaces framed by crisp hairline borders and tabular monospace telemetry, built for buyers and server operators checking node capacity before ordering.

## Palette & Contrast (WCAG AA Verified)
- Canvas background (`--bg`): `#080d18`
- Primary surface (`--surface`): `#0f172a`
- Elevated surface (`--surface-2`): `#162036`
- Structural border (`--line`): `#22304a` (hover `#365173`)
- Primary text (`--ink`): `#eef2f9` (`15.79:1` on `#0f172a`)
- Muted / secondary text (`--muted`): `#9fb0ca` (`7.57:1` on `#0f172a`, `6.70:1` on `#162036`)
- Single deliberate accent (`--accent`): `#2dd4bf` (`9.40:1` on `#0f172a`, dark label `#051314` on `--accent` at `10.52:1`)
- Semantic status (always paired with text labels): `--success: #22c55e`, `--warning: #f59e0b`, `--danger: #ef4444`

## Purpose-Gate Decisions (R-01 to R-31)
- **Color & Gradients (R-01, R-29)**: Solid dark slate surfaces and a single teal accent (`#2dd4bf`) for primary CTAs and live operational emphasis; zero rainbow gradients, floating aurora orbs, or neon glows.
- **Background (R-07)**: Clean flat canvas (`#080d18`) without decorative blueprint grids or dot-matrix wallpapers so telemetry numbers and pricing stay readable.
- **Typography (R-06)**: `Sora` (400/500/600/700) for clear Indonesian UI copy and headings; `JetBrains Mono` strictly for metrics, ports, Rupiah pricing, RAM/CPU/Disk counters, and node hostnames (`font-variant-numeric: tabular-nums`).
- **Glassmorphism, Radius, Shadow & Glow (R-10, R-11, R-12, R-13)**: Solid surface hierarchy with `1px solid var(--line)` separation; `backdrop-filter` omitted from cards and buttons (used on sticky top bar / modal backdrop at most); structured radii (`6px` tags, `8px` controls, `12px` cards, `14px` modals) with no pill-shaped cards; shadows restricted to modal elevation only.
- **Motion (R-19)**: Motion dial `1`: fast hover/focus state transitions (`150ms`), zero continuous loops, zero pulsing dots, zero decorative particle storms, full `prefers-reduced-motion: reduce` support.
- **Copywriting & Honesty (R-02, R-04, R-15, R-16, R-17, R-36, R-38)**: Zero em dashes (`—`), zero literal Unicode emojis, zero generic marketing claims or unverified uptime percentages; telemetry counters read directly from live `/status/nodes` and `/db/store_stats`.
- **Accessibility & Mobile (R-03, R-25, R-32, R-39, R-40)**: Global `:focus-visible` `2px solid #2dd4bf` outline, `>= 44px` interactive controls on touch screens, native `<button>`/`<a href>` semantics, explicit `<label>` bindings, semantic landmarks (`header`, `nav`, `main`, `footer`), and Konoha generator attribution (`Build by konoha`).
