# Narramem (叙忆)

A reversible dual-core plugin for SillyTavern (v1.19+) combining a dedicated UI, concurrent memory runtime, declarative variable status bars, a preset workbench, and a Pseudo-IDE card studio.

[简体中文](README.md) · [Install Guide](docs/INSTALL_GUIDE.md) · [User Guide (ZH)](docs/USER_GUIDE.md) · [Card Authoring Guide](docs/CARD_AUTHORING_GUIDE.en.md) · [LICENSE](LICENSE) · [NOTICE](NOTICE)

> **Attribution**: The Narramem (叙忆) memory architecture was designed by **三明月 (sanmingyue)**. The plugin framework and UI are open-source; please retain attribution per [LICENSE](LICENSE) and [NOTICE](NOTICE) when referencing or building upon the memory architecture.

---

## Overview

Narramem brings a standalone narrative-and-memory engine into SillyTavern as a self-contained Server Plugin + thin launcher extension + Vue 3 interface:

- **Reuse Your SillyTavern Setup**: Works alongside your existing SillyTavern API profiles, tokenizers, character PNG library, and `OpenAI Settings` presets.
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
- **Preset Workbench**
  - Reads `OpenAI Settings/*.json` directly with per-entry ON/OFF toggles, sampling adjustments, and a prompt assembly preview modal.
  - Ships with a default built-in Agent preset that can be replaced with any preset of your choice.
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

## Quick Install

> Requirements: Node.js 20+, pnpm 9+, SillyTavern v1.19+
>
> **Note on SillyTavern's built-in "Install Extension" Git URL dialog**: SillyTavern only installs frontend extensions from that dialog and does not install backend Server Plugins (`plugins/`). While pasting this repo URL there safely loads the frontend launcher, please run the installer below to deploy the backend Server Plugin, then **restart SillyTavern**.

```bash
git clone https://github.com/sanmingyue/sanmingyue-narramem.git
cd sanmingyue-narramem
pnpm install
pnpm build:all

# Install and enable Narramem as default entry (pass --no-takeover to keep classic homepage)
node scripts/install.mjs --st-dir "/path/to/SillyTavern"
```

**Restart SillyTavern immediately after installation.** Classic SillyTavern remains accessible anytime via `/classic` or `/?native=1`.

### Disable Takeover or Uninstall
```bash
# Disable root takeover only (keeps plugin and user data)
node scripts/restore.mjs --st-dir "/path/to/SillyTavern"

# Full uninstall with byte-exact restore (preserves data/<user>/narramem/)
node scripts/uninstall.mjs --st-dir "/path/to/SillyTavern"
```

---

## Local Tests

```bash
pnpm test
pnpm guard
```

---

## License

See [LICENSE](LICENSE) and [NOTICE](NOTICE).
