# 叙忆（Narramem）完整写卡教程：插件内伪 IDE 与本地 IDE 双路线

[English Guide](CARD_AUTHORING_GUIDE.en.md) · [返回主页](../README.md)

> **核心理念**：在叙忆里写卡，你**不需要懂 YAML、不需要写正则、不需要写 MVU/EJS**。无论是在酒馆内的「伪 IDE 角色卡工坊」，还是导出 Skill 到你习惯的本地 AI IDE，你只需要用**大白话**说出创意，AI 会按规范自动建文件、写状态栏、跑体检并修到 0 错。

---

## 路线一：直接在酒馆内使用「伪 IDE 角色卡工坊」（推荐绝大多数玩家）

### 1. 打开工坊的三种方式
- **从零新建**：点击左侧栏底部的 **`角色卡工坊`**，进入独立整页伪 IDE。你可以直接点左栏的 **`暂不选卡 · 先聊想法再建卡`**，像聊天一样先聊脑洞，方向聊定后 AI 会自己替你建卡！
- **边玩边改**：在「角色卡」页点任意卡的 **`工坊编辑`**，或在对话右上角直接切进工坊，实时修改设定、人物或变量，改完点右上角 **`立即开玩`** 当场生效。
- **旧酒馆 PNG 老卡一键升级**：
  - 在「角色卡」页直接看到 **`酒馆原卡`**（无需翻硬盘找文件！），点 **`送进工坊转叙忆卡`**；
  - 或在工坊左栏点 **`导入 PNG`** 上传外部 PNG。原卡会自动保护在 `_原卡.json`，你只需在右栏说一句大白话（如「帮我把这张老卡转成叙忆卡，保留状态栏」），AI 就会按条查原卡并完整重写。

### 2. 两种写卡引擎怎么选？

| 模式 | 适用场景 | 特点 |
|---|---|---|
| **Agent 模式（默认推荐）** | 主流支持工具调用的模型（Claude / GPT / DeepSeek / 官方 Google Gemini 3 等） | 内置轻量真 Coding Agent，零外部 CLI 依赖！自动先读《写卡必读》，连续调工具建卡、写世界观/角色/变量/开场白、跑全卡体检自修到 0 错，并自动同步进酒馆原卡库。 |
| **按次模式（兼容伪 Agent）** | 不支持 Function Calling 的中转渠道，或想**套用自己酒馆预设壳**的玩家 | 纯文本书名号协议，防截断、带写前哈希锁；支持下拉选择你在 SillyTavern 里装好的**任意预设**作为外层写卡壳。 |

### 3. 实用小技巧
- **写前确认开关**：勾选右栏底部的 **`写前确认`** 后，AI 写完不会直接落盘，而是在中栏顶部弹出暂存条，你可以逐文件看**红绿 Diff 对比**，满意再点 **`确认保存`**。
- **选中哪段改哪段**：在中栏打开任意文件，用鼠标选中某几行，右栏会自动挂出 `正在查看：xxx.md` 和 `已选中 N 字`，直接说「把这段改得更克制一点」即可精准局部改写。
- **一键撤回与版本历史**：每轮 AI 修改都会自动留快照，不满意点顶栏 **`撤回上轮`** 一键还原；每个文件还自带最近 30 份历史版本。
- **同步到酒馆卡库 & 导出无损 PNG**：保存后会自动写入原生 SillyTavern 的 `data/<user>/characters/叙忆_<卡名>.png` 并挂上金色 **`叙忆`** 标签；点 **`导出 PNG`** 发给群友，对方放进酒馆装上叙忆即可 100% 无损还原全部多文件与状态栏！

---

## 路线二：导出内置 Skill，在本地 IDE 写卡（适合深度创作者）

叙忆默认内置了一套完整的开源写卡 Skill（[SKILL.md](../skill/narramem-card-authoring/SKILL.md)），你可以直接导出到自己顺手的本地 AI IDE（**Antigravity / Claude Code / Cursor / Codex**）中写卡。

### 1. 一键导出 Skill
- 方式 A：在叙忆页面打开 **`角色卡`** 页，点右上角 **`导出写卡 Skill`**；
- 方式 B：在 **`角色卡工坊 → 写卡必读`** 顶栏点 **`导出本地 IDE 写卡 Skill`**；
- 方式 C：直接从本仓库复制 `skill/narramem-card-authoring/SKILL.md`。

### 2. 放入你的本地 IDE 配置目录
根据你使用的工具，把 `SKILL.md` 放进对应路径即可生效：
- **Antigravity**：`~/.gemini/config/skills/narramem-card-authoring/SKILL.md`（或工作区 `.agent/skills/narramem-card-authoring/SKILL.md`）
- **Claude Code**：`~/.claude/skills/narramem-card-authoring/SKILL.md`（或项目 `.claude/skills/narramem-card-authoring/SKILL.md`）
- **Cursor**：放入 `.cursor/rules/narramem-card-authoring.mdc` 或项目的 Skill 目录
- **Codex**：放入工作区 `AGENTS.md` 引用路径或 `~/.codex/skills/narramem-card-authoring/SKILL.md`

### 3. 本地写完怎么进酒馆玩？
1. 直接让本地 IDE 把卡写进你的 SillyTavern 用户目录：`SillyTavern/data/default-user/narramem/worlds/<你的卡名>/`（无需重启酒馆，刷新页面立刻出现在「角色卡」列表！）；
2. 在叙忆里打开该卡进入工坊，点一次 **`全卡体检`** 确认 0 硬错误；
3. 点 **`同步到酒馆`**（在原版酒馆卡库里生成带金色 `叙忆` 标签的 PNG）或点 **`导出 PNG`** 分享给他人。

---

## 附：一张高质量叙忆卡的最小骨架

```text
worlds/云亭茶录/
├── _卡片信息.json      # 简介与标签
├── 这个世界.md         # type: 世界, always: true（精炼世界观）
├── 温言.md             # type: 角色（四层生境人设，按需装载）
├── 变量.md             # type: 变量, 位置: 正文尾, 手机: 收起（需要数值时才建）
└── 开场白_雨夜品茶.md  # type: 开场白（正文 + ## 开局 初始场景与变量）
```

> **记住三条黄金原则**：
> 1. 全卡提到玩家统一写 `{{user}}`，绝不写死姓名；
> 2. 纯剧情卡不要强行塞 `变量.md`，需要数值时才声明；
> 3. 严禁把旧酒馆的 `<UpdateVariable>`、EJS `<% %>` 或 `TavernHelper` 抄进叙忆卡。
