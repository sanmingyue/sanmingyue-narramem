<div align="center">

# Narramem (叙忆)

**A Reversible Dual-Core Narrative & Memory Engine, SillyTavern-Style Preset Workbench, and Pseudo-IDE Card Studio for SillyTavern**

[简体中文文档](README.md) · [Card Authoring Guide (Pseudo-IDE & Local Skill)](docs/CARD_AUTHORING_GUIDE.en.md) · [Original Authorship Notice](NOTICE) · [License](LICENSE)

</div>

---

> ### Original Memory Architecture Attribution
> The **"Narramem (叙忆)" original narrative & memory architecture** — including concurrent background scribe landing, 60-turn exact state snapshots & rewind, evolving User Profile memory, long-session tidy/compaction with rollback, and dual-track mutually exclusive worldbooks — was originally designed and authored by **三明月 (sanmingyue)**.
>
> The plugin framework, UI, and tooling in this repository are released under the terms of [LICENSE](LICENSE) and [NOTICE](NOTICE). **All forks, redistributions, or derivative works incorporating the Narramem (叙忆) memory architecture MUST prominently retain attribution to 三明月 (sanmingyue)** and may not remove authorship notices, rebrand the memory architecture as another author's work, or commercialize it without explicit permission.

---

## What is Narramem?

**Narramem (叙忆)** is a self-contained dual-core plugin for **SillyTavern (v1.19+)** combining a Node Server Plugin, a lightweight SillyTavern launcher extension, and a dedicated Vue 3 workspace:

- **Keep Your Existing SillyTavern Ecosystem**: Reuse SillyTavern's native API profiles, tokenizers, character PNG library, and your own `OpenAI Settings` presets without migration pain.
- **A Dedicated Narrative & Memory Runtime**: Provides concurrent background memory, declarative single-tail variable status bars, isolated sandbox panels, and a plain-language Pseudo-IDE Card Studio.
- **100% Reversible & Non-Destructive**: Toggle takeover on/off with a single restart, switch back to classic SillyTavern anytime via `/classic` or `/?native=1`, and uninstall with byte-exact SHA-256 restoration of `src/server-main.js` while keeping all your saves and cards intact.

---

## Key Features

### 1. Original "Narramem (叙忆)" Memory Engine (by 三明月)
- **Non-Blocking Concurrent Scribe**: The primary writer streams clean prose while background memory workers update scene state, timelines, character dossiers, relationships, and variable trees.
- **60-Turn Exact Snapshots & Rewind**: Every turn captures full state snapshots for instant multi-version switching, exact turn rewind, and partial memory repair.
- **Long-Session Maintenance**: Includes an auto-evolving **User Profile** (with manual-edit lock), timeline archival compression, periodic tidy with one-click rollback, and automatic character dossier upgrades.

### 2. SillyTavern-Style Preset Workbench
- **Full Third-Party Preset Compatibility**: Reads your native SillyTavern `OpenAI Settings/*.json` directly, preserves your writing style, and automatically detects and mutes legacy prompts that conflict with Narramem.
- **Non-Destructive Per-Entry Toggles**: Turn individual prompt entries ON/OFF and tune sampling parameters in a familiar SillyTavern layout; all overrides are stored in `preset-overrides.json` without ever touching your original ST JSON files.
- **Built-in Agent Preset — 100% Replaceable**: Ships with a clean, desensitized built-in **Narramem Agent Preset** out of the box, which can be swapped for any of your own presets at any time.
- **Prompt Preview Inspector**: Inspect the exact assembled message stack and estimated token budget before sending a turn.

### 3. Structured Variable Trees & Single-Tail Status Bar
- **Declarative `变量.md` Schema**: Define numbers, progress bars, enums, lists, records, and character rosters in a concise readable format managed automatically by Narramem's background scribe and snapshot system.
- **Single-Tail Mounting**: Status bars mount **only at the bottom of the latest turn** to keep long sessions lightweight and responsive, collapsing neatly on mobile viewports.
- **Hardened Sandbox Panels**: Build interactive maps, inventories, gacha, dual-track audio, or mini-games via `状态栏.html / css / js` and the sandboxed `window.Narramem` / `window.酒馆` bridge (`<iframe sandbox="allow-scripts">` without `allow-same-origin`).

### 4. Pseudo-IDE Card Studio (Dual-Mode Agent + Plain-Language Authoring)
- **Local-IDE Experience Inside SillyTavern**: Left card & file tree | Center visual form, source editor, red-green Diff, live status-bar preview & full-card auditor | Right plain-language chat with real-time collapsible tool-call traces.
- **Two Authoring Engines**:
  - **Agent Mode (Built-in Coding Agent)**: Zero external CLI setup required. Uses your configured API channel with native multi-round tool calling (compatible with OpenAI, Claude, DeepSeek, and official Google Gemini 3 `thought_signature` passthrough) to read built-in guides, create cards, edit files, and self-heal audit errors to 0.
  - **Step-by-Step Pseudo-Agent Mode**: Zero function-calling dependency via a structured text protocol with truncation protection, read-before-write SHA-256 locks, and an optional **ST Preset Shell selector** so you can wrap writing turns with any of your own presets.
- **Confirm-Before-Write Toggle**: Choose between direct write with 1-click turn undo, or staged red-green Diff review before saving.

### 5. Lossless Two-Way SillyTavern Character Library Sync
- **Native ST Library Visibility + Gold `叙忆` Tag**: Saving a Narramem card automatically packages a standard ST V2+V3 PNG (with cover art and lossless `extensions.narramem` bundle) into `data/<user>/characters/叙忆_<CardName>.png` and registers a gold **`叙忆`** tag in ST's `settings.json`.
- **Lossless PNG Sharing & 1-Click Legacy Conversion**: Exported PNGs restore 100% losslessly when dropped into any Narramem-enabled SillyTavern. Narramem's **Cards** view also reads your native ST character library directly—click any legacy ST card (including MVU / EJS / status-bar regex cards) to unpack it straight into the Pseudo-IDE for conversion without altering the original PNG.
- **Large-Library Search, Pagination & Parent-Child Active Saves**: A dedicated MRU ledger (`play-activity.json`) keeps your most recently played cards on top (playing Card 1 then Card 2 floats Card 2 above Card 1) with existing saves listed right underneath each active card (pin, rename, confirmed delete). The Cards view supports instant search, multi-facet filters, favorites, grid/compact density, and clean page-number pagination (`12/24/48` per page + lazy-loaded covers) built for hundreds of cards.
- **1-Click Local IDE Skill Export**: Export the built-in `SKILL.md` directly from the UI to author cards in Antigravity, Claude Code, Cursor, or Codex—see the [Card Authoring Guide](docs/CARD_AUTHORING_GUIDE.en.md).

### 6. Clean Visual Craft & Responsive Multi-Device Support
- **Zero-Emoji UI**: Bespoke SVG icon set, 4 themes (Ink / Warm / Paper / Auto), and adjustable typography.
- **True-Center Prose Layout**: Balanced 3-column layout verified across 2K (`2560×1440`) and 1080p (`1920×1080`), in-page read-only Worldbook viewer inside the Play Room drawer, and full mobile adaptation (`390×844`) with auto-closing drawers and safe-area support.

---

## Quick Installation & Uninstallation

> Requirements: Node.js 20+, pnpm 9+, SillyTavern v1.19+

### 1. Build
```bash
git clone https://github.com/sanmingyue/sanmingyue-narramem.git
cd sanmingyue-narramem
pnpm install
pnpm build:all
```

### 2. Install into SillyTavern
```bash
# Install plugin only (keep classic ST homepage; open Narramem via /api/plugins/narramem/app/ or topbar button)
node scripts/install.mjs --st-dir "/path/to/SillyTavern"

# Install and enable reversible root takeover (defaults to Narramem; /classic and /?native=1 always stay accessible)
node scripts/install.mjs --st-dir "/path/to/SillyTavern" --enable-takeover
```
**Restart SillyTavern** after installation.

### 3. Disable Takeover or Clean Uninstall
```bash
# Disable takeover only (byte-exact restore of src/server-main.js; keeps plugin & user data)
node scripts/restore.mjs --st-dir "/path/to/SillyTavern"

# Full uninstall with byte-exact SHA-256 restore (preserves all your saves and character cards by default)
node scripts/uninstall.mjs --st-dir "/path/to/SillyTavern"
```

---

## Local Tests & Safety Guard

```bash
# Run all 14 suites / 51 automated tests (variables, worldbooks, preset hijacking, concurrent scribe, dual-mode studio & lossless ST PNG sync)
pnpm test

# Run repository guard scan (verifies zero secret leaks, zero private data leaks, zero layer violations)
pnpm guard
```

---

## License & Attribution

- See [LICENSE](LICENSE) and [NOTICE](NOTICE) in the repository root.
- **Original Memory Architecture ("Narramem / 叙忆") Copyright © 2026 三明月 (sanmingyue).** Mandatory attribution applies to all derivative uses.
