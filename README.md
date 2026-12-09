# 叙忆 · Narramem

为 SillyTavern（v1.19+）移植的双核插件，整合了独立界面、并发记忆、声明式变量状态栏、预设开关页与伪 IDE 写卡工具。

[English](README.en.md) · [安装教程](docs/INSTALL_GUIDE.md) · [模块使用教程](docs/USER_GUIDE.md) · [写卡教程](docs/CARD_AUTHORING_GUIDE.md) · [LICENSE](LICENSE) · [NOTICE](NOTICE)

> **署名说明**：本项目的「叙忆（Narramem）」记忆架构由 **三明月（sanmingyue）** 原创设计，插件与界面开源，引用或二次开发记忆结构请按 [LICENSE](LICENSE) 与 [NOTICE](NOTICE) 保留署名。

---

## 简介

这是一套从个人独立酒馆完整移植到 SillyTavern 的合集扩展（Server Plugin + 轻量前端启动器 + 独立 Vue 3 页面）：

- **复用原有酒馆资产**：继续使用你在 SillyTavern 配好的 API 渠道、分词器、原生角色卡库和自己的预设文件。
- **双核可逆切换**：安装后可选择接管默认首页，随时可通过 `/classic` 或 `/?native=1` 切回原版界面；卸载脚本可按 SHA-256 逐字节还原原文件，并保留你的存档与世界书。
- **预设与叙忆边界说明**：
  - **前台聊天预设**完全开放，你可以直接用自己装在酒馆里的任意预设，并在「预设」页逐条开关条目（单独保存覆盖，不改动原 JSON 文件）；
  - **后台叙忆层**（记忆记账、变量更新、整理等）会固定使用内置的叙忆专用提示与封装结构，以保证后台解析和落盘稳定，不随前台预设改动。

---

## 主要功能

- **并发叙忆与快照回退**
  - 正文流式输出与后台记忆更新分离，自动记录场景、时间线、角色状态、关系和变量。
  - 每轮保存完整快照（最多 60 轮），支持多版本切换、`退回此楼` 回滚和局部补算。
  - 支持用户画像（可手动修改锁定）、时间线压缩归档、定期整理与一键回滚。
- **预设工作台**
  - 直接读取 SillyTavern 的 `OpenAI Settings/*.json`，支持逐条开关条目、调整采样参数、查看提示词拼装预览。
  - 内置一份默认 Agent 预设，可随时替换为你自己的任意预设。
- **变量与状态栏**
  - 通过 `变量.md` 声明数字、进度条、选项、列表、记录和人物花名册，由后台叙忆按规则更新。
  - 状态栏默认只挂在最新一楼末尾，手机端默认收起；也支持通过 `状态栏.html/css/js` 和 `window.酒馆` 沙箱接口做自定义面板。
- **伪 IDE 写卡工坊 & 本地 Skill 导出**
  - 三栏布局（文件树 / 编辑与 Diff 预览 / 大白话对话窗），支持「写前确认」Diff 审查和按轮撤回。
  - **Agent 模式**：内置写卡工具循环（不依赖外部 CLI），直接读教程、建文件、改文件并跑体检。
  - **按次模式**：纯文本指令协议，支持在下拉框里套用你自己的酒馆预设壳。
  - 支持一键导出 `SKILL.md`，放到 Antigravity / Claude Code / Cursor / Codex 等本地 IDE 里写卡。
- **原生卡库互通与多卡管理**
  - 保存的叙忆卡会自动打包为标准 ST V2+V3 PNG 写入 `data/<user>/characters/`，并加上金色「叙忆」标签，在原版酒馆也能看到；导出的 PNG 分享给他人放进酒馆可无损还原。
  - 角色卡页支持搜索、筛选、收藏、画廊/紧凑视图与页码分页；按最近游玩顺序展示「正在玩的卡 → 下挂已有存档」，方便管理多周目和多卡。

---

## 快速安装

> 环境要求：Node.js 20+、pnpm 9+、SillyTavern v1.19+（完整步骤见 [安装教程](docs/INSTALL_GUIDE.md)）
>
> **为什么不能只在酒馆「安装扩展」弹窗里填链接？**
> SillyTavern 的内置扩展安装器只能安装纯前端脚本，无法自动安装后端 `Server Plugin`（`plugins/` 目录）与修改 `config.yaml`。如果先把仓库地址贴进酒馆弹窗，也能正常装上前端启动器，但仍需运行下面命令装好后端并**强制重启酒馆**生效。

```bash
git clone https://github.com/sanmingyue/sanmingyue-narramem.git
cd sanmingyue-narramem
pnpm install
pnpm build:all

# 一键安装（默认直接启用叙忆入口；如不想接管默认首页可加 --no-takeover）
node scripts/install.mjs --st-dir "/path/to/SillyTavern"
```

**安装完成后请立即重启 SillyTavern**，重启后打开酒馆即直接进入叙忆（原版随时可点左下角「原版酒馆」或访问 `/classic` 切回）。

### 关闭接管或卸载
```bash
# 仅关闭首页接管（还原 src/server-main.js，保留插件与数据）
node scripts/restore.mjs --st-dir "/path/to/SillyTavern"

# 完整卸载插件并还原原文件（默认保留 data/<user>/narramem/ 下的存档与卡）
node scripts/uninstall.mjs --st-dir "/path/to/SillyTavern"
```

---

## 测试与检查

```bash
pnpm test   # 运行全部本地自动化测试（15 套 / 52 条）
pnpm guard  # 运行密钥、隐私与模块边界检查
```

---

## 许可协议

详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
