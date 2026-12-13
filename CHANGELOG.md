# Changelog

## v0.2.1

### Security Hardening
- **Strict Content Security Policy:** Replaced the disabled (`null`) CSP with a restrictive policy, including a hash-pinned inline boot script so remote scripts can never run in the webview.
- **Blocked dangerous yt-dlp flags:** Extra args containing `--exec`, `-o/--output`, `--config-location`, `--plugin-dirs`, `--batch-file`, `--write-*`, external-downloader flags, and similar are now rejected at fetch/download time (with a warning in Preferences → Flags) instead of being passed through unchecked.
- **Confined file opening & downloads:** "Open" now only works for files inside your download folder, pasted URLs are validated (http(s) only, no embedded credentials, no loopback/private-network addresses), and the unused per-request output-path surface was removed.
- **Least-privilege webview:** Dropped the unused `fs`/`opener`/`dialog` JS permissions and the shell/fs plugins; the frontend now only holds core IPC, the signed app updater, and restart.
- **Verified release sidecars:** The release pipeline SHA-256-verifies the bundled yt-dlp, ffmpeg, and deno binaries against their publishers' checksum files and fails the build on any mismatch.

### Accessibility & UI Fixes
- **Keyboard & screen-reader support:** Preferences is now a proper modal (focus trap, initial focus, focus restored on close), every control has a visible focus ring, radio groups support arrow keys, download outcomes are announced via live regions, and progress bars expose proper progressbar semantics.
- **Measured WCAG AA contrast:** Muted text, accents, and status colors retuned (dark muted text 3.47:1 → 5.63:1; white-on-accent buttons 3.74:1 → 5.15:1).
- **Reduced motion:** `prefers-reduced-motion` now disables pulsing/sliding/CRT overlay animations.

### Reliability Fixes
- **Cancellable fetches:** Removing a still-fetching row now stops its yt-dlp process instead of orphaning it for up to 90 seconds; duplicate fetches of the same URL are ignored, and the URL input is kept after a failed fetch so you can retry without re-pasting.
- **Clearer failure states:** A settings-load failure now shows an error in the footer instead of loading forever, a missing engine gets a `[ FIX IN PREFS ]` action, and the window can shrink to 480px with queue rows stacking on narrow widths.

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
