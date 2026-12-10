# 叙忆 · Narramem

为 SillyTavern（v1.18+ / v1.19+）移植的双核插件，整合了独立界面、并发记忆、声明式变量状态栏、预设开关页与伪 IDE 写卡工具。

[English](README.en.md) · [安装教程](docs/INSTALL_GUIDE.md) · [模块使用教程](docs/USER_GUIDE.md) · [写卡教程](docs/CARD_AUTHORING_GUIDE.md) · [正则与脚本扩展指南](docs/SCRIPT_AND_REGEX_GUIDE.md) · [LICENSE](LICENSE) · [NOTICE](NOTICE)

> **署名说明**：本项目的「叙忆（Narramem）」记忆架构由 **三明月（sanmingyue）** 原创设计，插件与界面开源，引用或二次开发记忆结构请按 [LICENSE](LICENSE) 与 [NOTICE](NOTICE) 保留署名。

---

## 简介

这是一套从个人独立酒馆完整移植到 SillyTavern 的合集扩展（Server Plugin + 轻量前端启动器 + 独立 Vue 3 页面）：

- **多渠道 API、14 槽位分流与多 Key 轮询并发**
  - 直接复用 SillyTavern 当前连接与全部 Connection Profiles（含原生 Claude / OpenAI 兼容端点），并可额外添加多条自定义接口出处与多把 API Key 自动轮询分流。
  - 支持将 **正文写手**、**叙忆后台**、**插画导演**、**外观设计师**、**整理/压缩/用户画像**、**写卡工坊** 等 14 个槽位分别绑定到不同 API 与模型，支持一键批量套用、一键测速与后台并发上限（1~8）调节。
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
- **预设工作台、全量正则与脚本扩展中心**
  - 直接读取 SillyTavern 的 `OpenAI Settings/*.json`，支持逐条开关条目、调整采样参数、控制出站消息打包（含 `NoAss` / `merge` / `semi` / `strict` / `single`）、自由开关回想工具（玩家预设默认关闭以保护尾部 Prefill 破限），并提供 0 消耗提示词拼装预览。
  - 无损继承 SillyTavern 全局正则、当前预设正则与卡内正则，**严格仅在最新一楼启用隔离沙箱渲染**（自动拆开 ```` ```html ```` 等代码围栏直接出图，同时提供「显示代码 / 一键复制」），历史楼层自动回退清爽纯文本零卡顿。
  - 提供独立 4 钩子脚本扩展中心（`outbound-messages` 服务端沙箱打包器 / `render-latest` 最新楼沙箱增强 / `pre-send` / `post-display`），方便预设作者无痛迁移自定义 NoAss 与交互逻辑，详见 [正则与脚本扩展指南](docs/SCRIPT_AND_REGEX_GUIDE.md)。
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

## 快速安装（免编译，自动获取最新版）

> 环境要求：Node.js 20+、Git、SillyTavern v1.18+ / v1.19+（无需 `pnpm` 与本地编译；Windows / macOS / Linux / 安卓 Termux 通用，详细步骤见 [安装教程](docs/INSTALL_GUIDE.md)）
>
> **为什么不能只在酒馆「安装扩展」弹窗里填链接？**
> SillyTavern 的内置扩展安装器只能安装纯前端脚本，无法自动安装后端 `Server Plugin`（`plugins/` 目录）与修改 `config.yaml`。如果先把仓库地址贴进酒馆弹窗，也能正常装上前端启动器，但仍需运行下面 2 行命令装好后端并**重启酒馆**生效。

在你的 **SillyTavern 根目录** 打开终端，依次执行：

```bash
# 1. 拉取预构建成品分支（GitHub Actions 随主分支自动更新，拉下来即最新版）
git clone -b dist-plugin --depth 1 https://github.com/sanmingyue/sanmingyue-narramem.git plugins/narramem

# 2. 初始化并启用叙忆入口（如不想接管默认首页，末尾加 --no-takeover）
node plugins/narramem/install.mjs
```

**安装完成后请重启 SillyTavern**，重启后打开酒馆即直接进入叙忆（原版随时可点左下角「原版酒馆」或访问 `/classic` 切回）。

### 后续更新（无需卸载重装）
- **叙忆内一键更新**：有新版本时，左下角「设置」会提示 **「有更新」**，进入 **「设置 → 版本与在线更新」** 点 **「一键更新」** 后重启酒馆即可，不覆盖任何存档与卡。
- **酒馆启动自动拉取**：在 SillyTavern 的 `config.yaml` 开启 `enableServerPluginsAutoUpdate: true` 后，每次启动酒馆会自动同步最新成品。

### 关闭接管或卸载
```bash
# 仅关闭首页接管（还原 src/server-main.js，保留插件与数据）
node plugins/narramem/restore.mjs

# 完整卸载插件并还原原文件（默认保留 data/<user>/narramem/ 下的存档与卡）
node plugins/narramem/uninstall.mjs
```

---

## 开发者源码构建与测试

```bash
pnpm install
pnpm build:all
pnpm test   # 运行全部本地自动化测试（16 套 / 54 条）
pnpm guard  # 运行密钥、隐私与模块边界检查
```

---

## 许可协议

详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
