# Narramem (叙忆) Complete Card Authoring Guide: Built-in Pseudo-IDE & Local IDE Workflows

[简体中文教程](CARD_AUTHORING_GUIDE.md) · [Back to README](../README.en.md)

> **Core Philosophy**: You do **not** need to memorize YAML syntax, write regexes, or wrestle with MVU/EJS scripts. Whether you use Narramem's built-in **Pseudo-IDE Card Studio** inside SillyTavern or export the built-in Skill to your favorite local AI IDE, you simply describe what you want in plain language—the agent reads the rules, creates/edits files, runs the auditor, and fixes errors to 0.

---

## Workflow 1: Built-in Pseudo-IDE Card Studio (Recommended for Most Players)

### 1. Three Ways to Start
- **Create from Scratch**: Click **角色卡工坊 (Card Studio)** in the bottom-left rail to enter the full-page Pseudo-IDE. You can pick **"Brainstorm first without selecting a card"** and chat freely—once your idea is ready, the Agent creates the card automatically.
- **Edit Existing Cards**: Click **工坊编辑 (Edit in Studio)** on any card in the **Cards** library, tweak characters/world/variables in plain language, and click **立即开玩 (Play Now)** to test immediately.
- **Upgrade Legacy SillyTavern PNG Cards**:
  - Browse your native SillyTavern PNGs right inside Narramem's **Cards** tab (no folder hunting needed!) and click **送进工坊转叙忆卡 (Send to Studio)**;
  - Or click **导入 PNG (Import PNG)** in the Studio sidebar. Original card data is preserved safely in `_原卡.json`, and you simply ask the AI in plain language to convert it into a native Narramem card with a single-tail status bar.

### 2. Choosing Between the Two Built-in Engines

| Mode | Best For | Highlights |
|---|---|---|
| **Agent Mode (Default)** | Models supporting native tool calling (Claude, GPT, DeepSeek, official Google Gemini 3, etc.) | Zero external CLI needed. Built-in sandboxed Coding Agent reads the built-in guide, creates files, edits sections, self-heals audit errors to 0, and syncs to your ST library automatically. |
| **Step-by-Step Pseudo-Agent Mode** | Proxies/models without Function Calling, or authors who want to wrap turns with **their own ST preset shell** | Structured text protocol with truncation protection & SHA-256 read-before-write locks, plus a dropdown to select any preset from your SillyTavern `OpenAI Settings`. |

### 3. Power Features
- **Confirm-Before-Write**: Toggle **写前确认** to stage all AI edits as red-green Diffs before saving to disk.
- **Live Context & Selection**: Whatever file you are viewing (and any text snippet you highlight) in the center editor is automatically attached to your chat message.
- **1-Click Undo & 30-Version History**: Every AI turn records an exact undo checkpoint, and every file keeps up to 30 archived revisions.
- **Two-Way ST Library Sync & Lossless PNG Export**: Saving automatically packages a standard ST V2+V3 PNG into `data/<user>/characters/叙忆_<CardName>.png` with a gold **`叙忆`** tag in SillyTavern. Share the exported PNG with anyone—when dropped into another Narramem-enabled SillyTavern, all multi-file worldbooks and status bars restore 100% losslessly.

---

## Workflow 2: Export the Built-in Skill for Your Local IDE (Power Authors)

Narramem ships with a complete built-in authoring Skill ([SKILL.md](../skill/narramem-card-authoring/SKILL.md)) that you can export and drop into **Antigravity, Claude Code, Cursor, or Codex**.

### 1. Export `SKILL.md` in One Click
- From the **Cards** library header: click **导出写卡 Skill**;
- Or from **Card Studio → 写卡必读**: click **导出本地 IDE 写卡 Skill**;
- Or copy `skill/narramem-card-authoring/SKILL.md` directly from this repository.

### 2. Install into Your Local IDE
- **Antigravity**: `~/.gemini/config/skills/narramem-card-authoring/SKILL.md` (or `.agent/skills/narramem-card-authoring/SKILL.md`)
- **Claude Code**: `~/.claude/skills/narramem-card-authoring/SKILL.md` (or `.claude/skills/narramem-card-authoring/SKILL.md`)
- **Cursor**: `.cursor/rules/narramem-card-authoring.mdc` (or workspace skills folder)
- **Codex**: reference in `AGENTS.md` or place under `~/.codex/skills/narramem-card-authoring/SKILL.md`

### 3. Play & Share Locally Authored Cards
1. Author directly inside `SillyTavern/data/default-user/narramem/worlds/<CardName>/` — refresh Narramem and the card appears immediately without restarting SillyTavern.
2. Open the card in **Card Studio** and run **全卡体检 (Full Audit)** to verify `0` hard errors.
3. Click **同步到酒馆 (Sync to ST Library)** or **导出 PNG (Export Lossless PNG)** to publish or share.
