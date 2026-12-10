# Narramem (叙忆)

A reversible dual-core plugin for SillyTavern (v1.18+ / v1.19+) combining a dedicated UI, concurrent memory runtime, declarative variable status bars, a preset workbench, and a Pseudo-IDE card studio.

[简体中文](README.md) · [Install Guide](docs/INSTALL_GUIDE.md) · [User Guide (ZH)](docs/USER_GUIDE.md) · [Card Authoring Guide](docs/CARD_AUTHORING_GUIDE.en.md) · [Script & Regex Guide (ZH)](docs/SCRIPT_AND_REGEX_GUIDE.md) · [LICENSE](LICENSE) · [NOTICE](NOTICE)

> **Attribution**: The Narramem (叙忆) memory architecture was designed by **三明月 (sanmingyue)**. The plugin framework and UI are open-source; please retain attribution per [LICENSE](LICENSE) and [NOTICE](NOTICE) when referencing or building upon the memory architecture.

---

## Overview

Narramem brings a standalone narrative-and-memory engine into SillyTavern as a self-contained Server Plugin + thin launcher extension + Vue 3 interface:

- **Multi-Channel API Routing, 14 Independent Slots & Multi-Key Concurrency**: Reuse SillyTavern's active connection and all Connection Profiles (including native Anthropic Messages API and OpenAI-compatible endpoints), add unlimited custom endpoints with automatic multi-key round-robin rotation, assign different APIs/models independently to `writer`, `state` (background memory), `illus` (illustration director), `design`, `tidy`/`compact`/`dream`, and `write_card`, and tune background scribe concurrency (1–8).
- **Reversible Toggle**: Optionally takes over `/` as the default UI while keeping `/classic` and `/?native=1` always accessible. Uninstalling restores `src/server-main.js` byte-for-byte (verified by SHA-256) and preserves all user saves and cards.
- **Presets vs. Memory Layer Boundary**:
  - **Main chat presets** are completely up to you—use any of your own SillyTavern presets and toggle individual entries non-destructively (saved separately in `preset-overrides.json`).
  - **Background Narramem memory workers** always use Narramem's built-in structured prompt wrapper to keep memory parsing, variable updates, and long-session maintenance reliable regardless of foreground preset changes.

---

## Features

- **Concurrent Memory & Snapshots**
  - Separates prose streaming from background memory updates (scene, timeline, character state, relationships, and variables).
  - Keeps 60-turn exact state snapshots for multi-version switching, turn rewind, and partial repair.
  - Includes an editable User Profile memory, timeline archival compression, and periodic tidy with rollback.
- **Preset Workbench, Full ST Regex & Script Hub**
  - Reads `OpenAI Settings/*.json` directly with per-entry ON/OFF toggles, sampling overrides, outbound message post-processing (`auto` / `none` / `merge` / `semi` / `strict` / `single` / `noass`), per-preset tool toggle (default OFF for player ST presets to preserve trailing assistant prefills), and a 0-token prompt preview modal.
  - Inherits SillyTavern global, preset, and card-local regex scripts non-destructively; renders rich HTML/CSS/SVG/script blocks (including unwrapped fenced ```` ```html ```` blocks) strictly on the **latest turn only** inside an isolated sandbox iframe with a one-click **Show Code / Copy Code** viewer, while keeping older turns fast clean prose.
  - Ships a clean 4-hook Script Hub (`outbound-messages` isolated Node VM packer, `render-latest`, `pre-send`, `post-display`) so preset authors can build custom NoAss/wrapping or interactive enhancements without DOM parasitism.
- **Declarative Variables & Status Bars**
  - Define numbers, progress bars, enums, lists, records, and character rosters in `变量.md`.
  - Mounts status bars only at the bottom of the latest turn (auto-collapsed on mobile); supports optional custom HTML/CSS/JS panels via the isolated `window.Narramem` / `window.酒馆` sandbox bridge.
- **Pseudo-IDE Card Studio & Skill Export**
  - Three-column workspace (file tree / editor & Diff preview / plain-language chat) with optional confirm-before-write Diff staging and per-turn undo.
  - **Agent Mode**: Built-in tool-calling loop (no external CLI required) that reads guides, edits files, and runs the auditor.
  - **Pseudo-Agent Mode**: Plain-text command protocol with an optional dropdown to wrap turns using your own ST preset shell.
  - Export `SKILL.md` in one click to author cards in Antigravity, Claude Code, Cursor, or Codex.
- **Native ST Library Sync & Multi-Card Management**
  - Syncs Narramem cards as standard V2+V3 PNGs into `data/<user>/characters/` with a gold `叙忆` tag and embedded lossless bundle.
  - Includes instant search, filters, favorites, grid/compact views, page-number pagination, and MRU-ordered active cards with their existing saves listed underneath.

---

## Quick Install (Zero-Build, Always Latest)

> Requirements: Node.js 20+, Git, SillyTavern v1.18+ / v1.19+ (no `pnpm` or local compiling needed; works on Windows / macOS / Linux / Android Termux)
>
> **Note on SillyTavern's built-in "Install Extension" Git URL dialog**: SillyTavern only installs frontend extensions from that dialog and does not install backend Server Plugins (`plugins/`). While pasting this repo URL there safely loads the frontend launcher, please run the 2 commands below inside your SillyTavern root directory, then **restart SillyTavern**.

```bash
# 1. Clone the auto-built dist-plugin branch (always up to date via GitHub Actions)
git clone -b dist-plugin --depth 1 https://github.com/sanmingyue/sanmingyue-narramem.git plugins/narramem

# 2. Initialize and enable Narramem as default entry (pass --no-takeover to keep classic homepage)
node plugins/narramem/install.mjs
```

**Restart SillyTavern immediately after installation.** Classic SillyTavern remains accessible anytime via `/classic` or `/?native=1`.

### Updating (No Reinstall Needed)
- **In-App 1-Click Update**: Open **Settings → Version & Online Update** inside Narramem and click **Update**, then restart SillyTavern. Your saves, cards, and presets are never touched.
- **SillyTavern Auto-Update**: Enable `enableServerPluginsAutoUpdate: true` in SillyTavern's `config.yaml` so SillyTavern automatically pulls updates on startup.

### Disable Takeover or Uninstall
```bash
# Disable root takeover only (keeps plugin and user data)
node plugins/narramem/restore.mjs

# Full uninstall with byte-exact restore (preserves data/<user>/narramem/)
node plugins/narramem/uninstall.mjs
```

---

## Development Build & Tests

```bash
pnpm install
pnpm build:all
pnpm test
pnpm guard
```

---

## License

See [LICENSE](LICENSE) and [NOTICE](NOTICE).
