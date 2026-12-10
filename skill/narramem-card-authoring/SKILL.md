---
name: narramem-card-authoring
description: 叙忆（Narramem）世界书、结构化变量单尾状态栏、纯血沙箱前端卡以及旧 SillyTavern PNG（MVU/EJS/正则/酒馆助手脚本）迁移转化写卡指南。适用于 Antigravity / Claude Code / Cursor / Codex 本地 IDE 直接写卡。
---

# 叙忆（Narramem）写卡与老卡转化 Skill

本 Skill 默认内置在叙忆插件中，也支持在「角色卡」页或「角色卡工坊 → 写卡必读」中一键导出为 `SKILL.md`，放入你自己的本地 AI IDE（**Antigravity / Claude Code / Cursor / Codex**）的 skills 目录后，即可直接在本地用大白话对话写卡，写完直接放进 SillyTavern 的 `data/<user>/narramem/worlds/<卡名>/` 目录即可秒玩。

---

## 一、标准世界书目录结构

每张卡是一个独立文件夹：`worlds/<卡名>/`

- `_卡片信息.json`：卡片元信息（`简介`、`标签`、`"世界书": "程序挑"`、可选 `正文样式`）
- `这个世界.md`（`type: 世界`，`always: true`）：核心世界观常驻前缀（保持精炼，利于 Prefix Cache）
- `<角色名>.md`（`type: 角色`）：四层生境静态人设 + 可选下半 `## 开局`（`【角色·名】`）
- `身份_<身份名>.md`（`type: 角色`，`name: {{user}}`，`playable: true`）：玩家可选身份（**严禁写 `## 开局`**）
- `变量.md`（`type: 变量`）：结构化变量树、`## 怎么变` 叙忆更新契约与可选 Frontmatter `面板:`（**纯剧情卡不需要强行写变量！**）
- `开场白_<场景>.md`（`type: 开场白`）：开场正文（支持 `{{user}}`）+ 下半 `## 开局`（`【场景】`、`【时间线】`、`【角色·名】`、`【变量】`）
- 按需条目（`type: 条目`）：
  - **关键词轨**：`tags: [关键词1, 关键词2]`
  - **条件轨**：`当: [花名册.林晚.好感 >= 60]`（**一旦写了 `当:` 将忽略 `tags`，双轨严格互斥**）

---

## 二、结构化变量树与单尾状态栏（`变量.md` 规范语法）

> 叙忆的状态栏默认**仅挂载在最新一楼末尾**（`位置: 正文尾`），手机端默认智能收起（`手机: 收起`），保持长局阅读轻量流畅。

```markdown
---
type: 变量
位置: 正文尾
手机: 收起
---

## 局势
银两: 数字 0~99999 默认 50 单位 两
声望: 数字 0~100 默认 10 样式 条 颜色 琥珀
时辰: 选 子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥 默认 戌
行囊: 列表 默认 [旧油伞, 干粮]

## 花名册
花名册: 册
  好感: 数字 -100~100 默认 25 样式 条 颜色 绿
  态度: 选 戒备|平和|亲近|信任 默认 戒备

## 怎么变
银两: 消费、交易或获赏时按实际数额增减
声望: 完成事件或卷入风波时 +2~+10
花名册.*.好感: 对方因 {{user}} 的言行产生明显触动时增减 1~5
花名册.*.态度: 随好感档位与关键事件自然演进
```

- 严禁让主写手在正文输出 `<UpdateVariable>`；后台并发叙忆（Scribe）自动按 `## 怎么变` 记账并纳入 60 轮快照回退。

---

## 三、自定义美化状态栏与大前端卡（可选）

若默认单尾状态栏已够用，无需写任何 HTML/JS。需要自定义交互界面（地图、背包、抽卡、小游戏等）时，在 `变量.md` 的 Frontmatter 中声明：

```yaml
面板:
  - 名=状态栏 位置=正文尾 界面=状态栏.html 样式=状态栏.css 脚本=状态栏.js
```

沙箱运行于 `<iframe sandbox="allow-scripts">`（无 `allow-same-origin`），全部交互通过 `window.酒馆`（别名 `window.Narramem`）纯血桥完成：
- **变量读写**：`酒馆.变量.{读, 快照, 改, 加, 增, 删, 订阅}`
- **8MB 持久分面板存储**：`酒馆.存.{读, 写}`
- **双轨音频**：`酒馆.声音.{放, 停, 设列表, 设置}`
- **快捷按钮与提示**：`酒馆.按钮.{挂, 删, 听}`、`酒馆.提示(文字)`
- **只读叙事上下文**：`酒馆.正文.读(n)`、`酒馆.场景.读()`、`酒馆.角色.读(名?)`、`酒馆.时间线.读(n)`
- **驱动剧情 / 旁路轻 AI / NAI 生图**：`酒馆.发一轮(文字)`、`酒馆.问(词)`、`酒馆.生图({...})`

---

## 四、旧 SillyTavern 老卡（MVU / EJS / 正则 / 酒馆助手）转化对照

| 旧酒馆写法 | 叙忆原生写法 |
|---|---|
| `description` / `personality` | `<角色名>.md`（`type: 角色`） |
| `constant: true` 世界书条目 | `这个世界.md` 或 `type: 世界`（保持精炼） |
| 关键词世界书条目 | `type: 条目` + `tags: [...]` |
| `first_mes` / `alternate_greetings` | `开场白_01.md` 等 + `## 开局` |
| `{{User}}` / `<user>` | 统一改成小写 `{{user}}`（绝不写死玩家姓名） |
| `[initvar]` / `stat_data` / `<UpdateVariable>` | `变量.md` + 开场白 `## 开局` 下的 `【变量】`，删掉全部 `<UpdateVariable>` 输出规则 |
| `<%_ if (...) { _%>` EJS 判段 | 拆为独立 `type: 条目` + Frontmatter `当:` 条件 |
| 隐藏/美化正则 | `_卡片信息.json` 的 `正文样式`；HTML 状态栏改为 `变量.md` 或纯血 `面板:` |
| `window.TavernHelper` / `Mvu` / `jQuery` | 全部改用 `window.酒馆` 纯血桥 |

---

## 五、交付前必过自检清单

- [ ] 所有文件提到玩家一律用 `{{user}}`；身份卡（`playable: true`）不含 `## 开局`
- [ ] 每个非变量文件最多只有 1 个 `## 开局`，且 Frontmatter `---` 完整闭合
- [ ] 开场白不替 `{{user}}` 写心理活动、动作或台词
- [ ] 无死条目（非 `世界`/`变量`/`开场白`/`playable` 条目必须有 `always: true`、`tags` 或 `当:` 至少其一）
- [ ] 零 MVU `<UpdateVariable>`、零 EJS `<% %>`、零 `TavernHelper` / `jQuery` 残留
- [ ] 放入 `data/<user>/narramem/worlds/<卡名>/` 后，在叙忆「角色卡工坊」点一次「全卡体检」确认 **0 硬错**，并可点「同步到酒馆」或「导出 PNG」无损分享！

---

## 附：叙忆脚本扩展与正则规范（给需要定制 NoAss / 美化的预设或卡作者）

叙忆提供独立的 **正则美化 + 4 钩子脚本扩展中心**（详见仓库 `docs/SCRIPT_AND_REGEX_GUIDE.md`）：
- **角色卡局部正则**：可在卡目录放置 `正则.json`（标准 ST `RegexScript[]` 数组），最新一楼自动在隔离沙箱内渲染 HTML/CSS/SVG/JS（含自动拆开 ```` ```html ... ``` ```` 代码围栏），历史楼层自动回退纯净文本，**绝不要要求用正则去更新变量**（变量一律走 `变量.md` 与叙忆后台）。
- **全局脚本 4 钩子**（`预设 → 脚本扩展`，保存在 `user-scripts.json`）：
  1. `outbound-messages`：服务端 `node:vm` 隔离沙箱（200ms 超时、无 fs/网络权限），定义 `function transform(ctx)` 接收 `{ messages, model, presetName, user, char, tier, vars, sampling }`，返回重写后的 `messages` 或 `{ messages, stop }`（适合自定义 NoAss、ChatSquash、破限包装）；在「提示词预览」中 0 消耗实时生效。
  2. `render-latest`：最新一楼 iframe 沙箱，可调用 `window.Narramem.send / setInput / toast / rawText / turn / user / char` 及 `window.triggerSlash('/send ...')`。
  3. `pre-send` / `post-display`：定义 `function transform(text, ctx)` 做纯文本预处理/后处理。
