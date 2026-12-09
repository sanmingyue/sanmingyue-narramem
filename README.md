<div align="center">

# 叙忆 · Narramem

**为 SillyTavern 打造的可逆双核「叙事与记忆」引擎、酒馆式预设工作台与伪 IDE 写卡空间**

[English Documentation](README.en.md) · [完整写卡教程（伪 IDE & 本地 Skill）](docs/CARD_AUTHORING_GUIDE.md) · [原创署名声明 (NOTICE)](NOTICE) · [许可协议 (LICENSE)](LICENSE)

</div>

---

> ### 原创记忆架构署名声明
> **「叙忆（Narramem）」原创叙事与记忆架构**（含单人并发叙忆落盘、60 轮精确快照回退、用户画像演进、长局整理回滚与双轨互斥世界书设计）由 **三明月（sanmingyue）** 原创设计与定义。
>
> 本项目的插件外壳、界面与工具链遵循仓库根目录 [LICENSE](LICENSE) 与 [NOTICE](NOTICE) 开源发布；**任何二次分发、衍生作品或引用「叙忆（Narramem）」记忆架构的实现，均须在显著位置保留原作者「三明月（sanmingyue）」的署名**，未经作者明确许可不得去除署名、更名占为己有或用于未授权商业化包装。

---

## 这是什么？

**叙忆（Narramem）** 是一款深度集成于 **SillyTavern（v1.19+）** 的自包含双核插件（Server Plugin + 极薄前端启动器 + 独立 Vue 3 界面）：

- **保留酒馆玩家最爱的资产与习惯**：继续使用 SillyTavern 原生渠道配置、分词器、原生角色卡库与你自己的酒馆预设（OpenAI Settings JSON）。
- **底层引擎全面升级**：启用后可一键接管 `/` 主入口，用全新的并发叙忆、结构化变量单尾状态栏、安全沙箱面板与伪 IDE 写卡空间替代老旧脚本泥潭。
- **100% 单针可逆、随时无痕还原**：启用或停用只需重启 SillyTavern，随时可通过 `/classic` 或 `/?native=1` 切回原版界面，卸载脚本可逐字节校验并还原 `src/server-main.js`（SHA-256 精确一致）且完整保留你的全部存档与角色卡。

---

## 核心特性

### 1. 「叙忆」原创记忆引擎（作者：三明月）
- **后台并发记账，绝不拖慢正文**：主写手专注流式输出文笔，后台叙忆按规则异步更新场景、时间线、角色当前状态、关系与变量树。
- **60 轮精确快照与一键退回**：每轮自动留存完整状态快照，支持楼层多版本切换、`退回此楼` 精确回滚与局部补算。
- **长局记忆维护**：内置**用户画像**（自动演进并支持手动锁改）、时间线归档压缩、定期整理与一键回滚，以及出场角色自动人设演进。

### 2. 尊重玩家预设的酒馆式「预设」工作台
- **完全兼容玩家自带预设**：直接读取你 SillyTavern 的 `OpenAI Settings/*.json`，无损接管提示词槽位，自动探测并预静音与叙忆冲突的旧指令。
- **非破坏式逐条开关**：像酒馆原生预设页一样逐条开启/关闭任意提示词条目、微调采样参数，所有覆盖保存在独立 `preset-overrides.json`，**绝不改写原 ST 预设文件**。
- **内置脱敏 Agent 预设，可 100% 替换**：内置「叙忆 · Agent 预设（三明月原著）」开箱即用，也可一键切换为你自己的任意预设。
- **提示词预览镜**：发消息前随时查看实际拼装后的完整消息结构与估算 Token 数。

### 3. 结构化变量树与「单尾状态栏」
- **写人类看得懂的 `变量.md`**：无需写一行正则、MVU `<UpdateVariable>` 或 EJS，即可定义数字、进度条、选项、列表、记录与人物花名册。
- **状态栏只挂载在最后一楼末尾**：彻底告别旧酒馆满屏重复状态栏导致的卡顿与白屏；手机端默认智能收起不遮挡正文。
- **纯血安全沙箱面板**：支持通过 `状态栏.html / css / js` 与 `window.酒馆` 纯血能力桥开发地图、背包、抽卡、双轨音效与互动小游戏（严格 `<iframe sandbox="allow-scripts">` 隔离，无 `allow-same-origin`）。

### 4. 伪 IDE 写卡空间（真/伪双模 Agent + 零门槛大白话）
- **像本地 IDE 一样写卡**：左栏作品与文件树 ｜ 中栏可视化表单 / 源码 / 红绿 Diff / 单尾状态栏实时预览 / 全卡体检 ｜ 右栏大白话对话窗与实时工具轨迹。
- **双引擎自由切换**：
  - **Agent 模式（内置轻量真 Coding Agent）**：零外部 CLI 依赖，复用你配好的 API 渠道（兼容 OpenAI / Claude / DeepSeek 及官方 Google Gemini 3 `thought_signature`），自动读《写卡必读》、建卡、写文件、跑体检自修至 0 错。
  - **按次模式（兼容伪 Agent）**：无需模型支持 Function Calling，采用纯文本书名号协议 + 截断保护 + 写前哈希锁，且支持**下拉套用你自己的酒馆预设壳**。
- **写前确认开关**：可选择直写自动快照（一键撤回上轮），或勾选「写前确认」先看红绿 Diff 再落盘。

### 5. 与原生 SillyTavern 角色卡库双向无损互通
- **同步进原版卡库 + 金色「叙忆」标签**：新建或保存叙忆卡时，自动无损打包为带封面的标准 ST V2+V3 PNG 写入 `data/<user>/characters/叙忆_<卡名>.png`，并在 ST `settings.json` 注册金色 **`叙忆`** 标签——切回原版酒馆也能一眼认出。
- **无损 PNG 分享与一键老卡转化**：导出 PNG 内嵌完整 `extensions.narramem` 多文件包，群友拖进 ST 卡库即可 100% 无损展开开玩；叙忆「角色卡」页同时直连原生 ST 卡库，传统老卡（含 MVU / EJS / 状态栏正则）点一下即可送进伪 IDE 转化，原 PNG 纹丝不动。
- **多卡搜索分页与「正在玩的卡 → 下挂已有存档」**：内置精准 MRU 游玩账本（`play-activity.json`），玩了卡 1 再玩卡 2 自动按最近游玩顺序置顶，父子级直接展开每张卡已有的全部存档（支持置顶、重命名、二次确认删除）；角色卡页支持即时搜索、多维筛选、收藏、卡片/紧凑双视图与页码分页（`12/24/48` 每页 + 封面懒加载），轻松管理数百张卡。
- **内置写卡 Skill 一键导出**：支持在角色卡页或工坊一键导出 `SKILL.md` 放入本地 IDE（Antigravity / Claude Code / Cursor / Codex），详见 [完整写卡教程](docs/CARD_AUTHORING_GUIDE.md)。

### 6. 典藏视觉与全端适配
- **全站零 Emoji**：定制纯 SVG 线稿图标体系 + 墨夜 / 暖咖 / 纸白 / 跟随系统 4 套主题 + 精细字号/行高/栏宽调节。
- **正文绝对居中**：桌面端 2K（`2560×1440`）与 1080p（`1920×1080`）对称三栏布局，游玩页内嵌「世界书」只读快查弹窗，无需离开对话；手机端（`390×844`）自动收起抽屉、底栏自适应与安全区防遮挡。

---

## 快速安装与卸载

> 环境要求：Node.js 20+、pnpm 9+、SillyTavern v1.19+

### 1. 构建项目
```bash
git clone https://github.com/sanmingyue/sanmingyue-narramem.git
cd sanmingyue-narramem
pnpm install
pnpm build:all
```

### 2. 一键安装到 SillyTavern
```bash
# 仅安装插件（保留原版首页，通过 /api/plugins/narramem/app/ 或酒馆顶栏入口进入）
node scripts/install.mjs --st-dir "/path/to/SillyTavern"

# 安装并启用单针可逆底层接管（打开 SillyTavern 默认进入叙忆，保留 /classic 与 /?native=1 原版入口）
node scripts/install.mjs --st-dir "/path/to/SillyTavern" --enable-takeover
```
安装完成后**重启 SillyTavern** 即可使用。

### 3. 停用接管或完整无痕卸载
```bash
# 仅关闭底层接管（100% 字节级还原 src/server-main.js，保留插件与数据）
node scripts/restore.mjs --st-dir "/path/to/SillyTavern"

# 完整卸载插件并逐字节还原 SillyTavern（默认完整保留你的存档与角色卡！）
node scripts/uninstall.mjs --st-dir "/path/to/SillyTavern"
```

---

## 本地测试与质量校验

```bash
# 运行全部 14 套 / 51 条自动化测试（含变量、世界书、预设接管、并发叙忆、真/伪双模写卡与无损 PNG 同步）
pnpm test

# 运行安全守门扫描（检查零密钥泄露、零隐私泄露、零跨层违规）
pnpm guard
```

---

## 目录结构

```text
sanmingyue-narramem/
├── packages/
│   ├── shared/         # 通用事件总线、分段互斥锁与错误定义
│   ├── vars-core/      # 变量.md 解析器、条件引擎与正文信号清洗
│   ├── world-core/     # 双轨互斥世界书加载器与 ST PNG 解析器
│   ├── prompt-core/    # ST 预设槽位接管器、内置 Agent 预设与冲突防护
│   └── scribe-core/    # 「叙忆」原创并发叙忆核心（作者：三明月）
├── server-plugin/      # SillyTavern 自包含后端插件（网关、运行时、伪 IDE 引擎与卡库同步）
├── web-ui/             # Vue 3 + Tailwind v4 典藏前端
├── st-launcher/        # 极薄 SillyTavern 原版顶栏/扩展启动器
├── scripts/            # install.mjs / restore.mjs / uninstall.mjs / guard-check.mjs
└── tests/              # 全链路集成与回归测试
```

---

## 开源协议与版权

- 详见根目录 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
- **「叙忆（Narramem）」原创记忆架构版权归属三明月（sanmingyue）**，引用或二次开发须严格遵守署名与使用声明。
