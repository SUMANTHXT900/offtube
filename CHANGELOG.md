# Changelog

## v0.2.0

### UI & Experience Overhaul
- **Industrial Brutalist & Tactical Telemetry UI:** Rebuilt the interface with sharp 90-degree blueprint grids, strict structural dividers, macro/micro typographic contrast, and subtle paper-grain / dark CRT scanline textures.
- **Adaptive Light, Dark & Auto Themes:** Added Swiss Industrial Print (Light) and Tactical Telemetry (Dark) modes with an `AUTO | LIGHT | DARK` switcher and configurable Auto rules (`Device & Time`, `Device`, or `07:00–19:00` schedule) plus zero-flash boot.
- **URL Paste Visibility Fix:** Pasting links into `01 // INGEST` (or pressing `Ctrl+V` anywhere) now displays the pasted URL inside the input box while fetching formats instead of clearing immediately.
- **Collapsible Format Matrix & Bulk Controls:** Added `[ VIDEO | AUDIO ]` switching, an on-demand format selector + raw telemetry table, `[ DOWNLOAD ALL ]`, and `[ PURGE FINISHED ]`.

### Build & CI Optimization
- Added path-aware CI (`.github/workflows/ci.yml`) that skips docs-only commits and isolates frontend vs. Rust checks.
- Optimized release builds with `lto = "thin"`, NSIS-only packaging, parallel sidecar downloads, and Windows Defender build exclusions.

## v0.1.0
- Initial Offtube release with adaptive parallel fragment probing, resume support, silent `yt-dlp` updates, and in-app self-updater.
