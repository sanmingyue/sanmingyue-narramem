# 叙忆（Narramem）正则美化与脚本扩展开发指南

[返回主页](../README.md) · [模块使用教程](USER_GUIDE.md) · [写卡教程](CARD_AUTHORING_GUIDE.md)

本指南面向 **玩家、预设作者与角色卡作者**，说明叙忆如何：
1. 在保持底层记忆引擎纯净的前提下，**完整恢复原版 SillyTavern 预设的破限 / Prefill / NoAss 出站结构**；
2. 无损继承并开放 **SillyTavern 全套正则能力（美化 + 清洗）**，严格做到 **仅最新一楼沙箱渲染、历史楼清爽零卡顿、代码块不裸露且支持一键查看/复制源码**；
3. 提供独立的 **叙忆脚本扩展中心（1+1 架构）**，让预设作者和玩家无需寄生原版酒馆 DOM，即可编写自定义 NoAss、破限包装、最新一楼互动按钮与发送前预处理脚本。

---

## 一、预设出站结构与防破坏机制

进入 **「预设 → 预设条目」** 右栏的 **「出站消息打包与工具」**，你可以按单个预设独立配置（保存在 `preset-overrides.json`，绝不改动原版酒馆预设文件）：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| **出站消息打包（Post-Processing）** | `自动（跟随原预设）` | 自动读取预设 JSON 中的 `squash_system_messages` 与 `custom_prompt_post_processing`；也可手动指定：`不合并`、`合并同角色 (merge)`、`半严格交替 (semi)`、`严格交替 (strict)`、`单条 user (single)`、**`NoAss（剥离 assistant 轮次）`**。 |
| **挂载叙忆回想工具（Function Calling）** | 内置 Agent 预设默认开；**玩家 ST 预设默认关** | 许多社区预设在尾部依赖 `assistant` Prefill 破限，而部分模型/反代渠道在同时传入 `tools` 时会拒绝尾部 `assistant` 预填充。因此选用任意玩家 ST 预设时默认关闭 `tools`，需要时可手动勾选。 |

> **与原版预设的关系**：叙忆只保证核心槽位顺序（`<世界观>` 常驻静态前缀 → 近期对话 → `<本局>` 动态记忆紧贴本轮输入），绝不强行塞入原预设没有的预填充，也不会破坏原预设自带的破限、思考链或输出标签结构。

---

## 二、SillyTavern 全兼容正则（美化 + 清洗）

进入 **「预设 → 正则美化」**，叙忆自动按与 SillyTavern 一致的顺序汇总 4 层正则：

1. **酒馆全局正则**：只读同步 `data/<user>/settings.json → extension_settings.regex`；
2. **叙忆自建正则**：保存在 `regex-scripts.json`，支持新建、编辑、直接粘贴导入标准 ST 正则 JSON 与导出分享；
3. **当前预设正则**：只读同步当前所选预设 JSON 内的 `extensions.regex_scripts`；
4. **当前角色卡局部正则**：读取卡目录内的 `正则.json`。

任意来源的正则均可在叙忆中**无损开关**（开关状态单独写入 `regex-overrides.json`，绝不写坏原版酒馆配置文件），且页内内置 **0 消耗实时测试盒**。

### 严格双轨渲染策略（核心约定）
- **最新一楼（Display 渲染轨）**：
  - 完整执行启用的显示美化正则（支持 `findRegex`、`/pattern/flags`、`replaceString`、`{{match}}`、`$1`..、`trimStrings`、`placement`、`minDepth/maxDepth`、`substituteRegex`、`markdownOnly`、`promptOnly`）。
  - 凡正则输出或 AI 正文包含 HTML / CSS / `<script>`，或被 ```` ```html ... ``` ```` / ```` ```svg ... ``` ```` 代码围栏包裹的可渲染片段，均自动拆开围栏并在**隔离沙箱 iframe** 内渲染，绝不把大段代码裸露在聊天正文里。
  - 最新一楼顶条同时提供 **「显示代码」**（可切换查看「正则渲染后源码 / AI 原始输出」并一键 **「复制代码」**）与 **「切换纯文本」**，既能看完整美化效果，也方便写卡与调正则时直接复制源码。
- **历史楼层与后台叙忆（Prompt 清洗轨）**：
  - 只要不是最新一楼，永远自动回退为干净、轻量的纯文本阅读视图（剥离 `<thinking>`、`<details>`、装饰性 ```` ```html ... ``` ```` 代码块、`<options>`、`<theater>` 等），**100 楼长局依然丝滑零卡顿**。
  - 喂给下轮历史上下文和后台叙忆引擎之前，会自动剥离思考链与美化壳并执行 `promptOnly` 清洗正则，绝不污染叙忆记忆库。

---

## 三、叙忆脚本扩展中心（4 个标准钩子）

进入 **「预设 → 脚本扩展」**，你可以创建、编辑、启停、JSON 导入导出叙忆脚本（保存在 `user-scripts.json`）。

> 若检测到当前选中的原版 ST 预设内打包了旧酒馆助手（`tavern_helper`）脚本，页面顶部会透明列出其名称，但**不会直接运行依赖原版酒馆 DOM 的旧脚本**。预设作者可参考下方 4 个标准钩子直接迁移。

### 1. `outbound-messages` — 出站消息打包器（服务端安全沙箱）

- **执行时机**：提示词组装完成之后、发送给模型 API 之前；**在「提示词预览」中同样 0 消耗实时生效**，所见即所得。
- **沙箱边界**：运行在 Node `node:vm` 隔离上下文中，无文件系统、网络或 `process` 访问权限，单脚本超时上限 200ms；抛错或返回值不合法时自动回退上一版 `messages`，不影响正常发稿。
- **函数签名**：

```js
/**
 * @param {object} ctx
 * @param {Array<{role: 'system'|'user'|'assistant', content: string}>} ctx.messages
 * @param {string} ctx.model       // 当前模型名（预览时为空串）
 * @param {string} ctx.presetName  // 当前预设名
 * @param {string} ctx.user        // 玩家角色名
 * @param {string} ctx.char        // 主角色/世界名
 * @param {number} ctx.tier        // 当前档位
 * @param {object} ctx.vars        // 当前存档变量快照（只读拷贝）
 * @param {object} ctx.sampling    // 当前采样参数（只读拷贝）
 * @returns {Array<{role, content}> | { messages: Array<{role, content}>, stop?: string[] }}
 */
function transform(ctx) {
  // 示例：自定义 NoAss / ChatSquash，把所有对话压成单条 user
  const sys = [];
  const body = [];
  for (const m of ctx.messages) {
    if (!m.content || !m.content.trim()) continue;
    if (m.role === 'system' && body.length === 0) {
      sys.push(m.content.trim());
    } else if (m.role === 'assistant') {
      body.push(`[${ctx.char}]\n${m.content.trim()}`);
    } else if (m.role === 'user') {
      body.push(`[${ctx.user}]\n${m.content.trim()}`);
    } else {
      body.push(m.content.trim());
    }
  }
  const out = [];
  if (sys.length) out.push({ role: 'system', content: sys.join('\n\n') });
  out.push({ role: 'user', content: body.join('\n\n---\n\n') });
  return out;
}
```

也可以返回 `{ messages, stop: ['</content>'] }` 一并注入停止词，或在末尾追加自定义的破限 / 输出格式包裹段。

### 2. `render-latest` — 最新一楼沙箱增强（前端 iframe 沙箱）

- **执行时机**：最新一楼渲染完成（`DOMContentLoaded`）后，在隔离 iframe 内运行。
- **可用安全桥**：
  - `window.Narramem`（同时提供中文别名 `window.酒馆`）：
    - `send(text)` — 发送一条玩家消息并触发下一轮生成
    - `setInput(text)` — 把文本填入底部输入框但不发送
    - `toast(msg)` — 弹出顶部轻提示
    - `rawText` / `turn` / `user` / `char` — 读取当前楼原稿、楼号与角色名
  - 兼容常见 ST 美化选项脚本的最小子集：`window.triggerSlash('/send ...' | '/setinput ...' | '/echo ...')`、`window.getCurrentMessageId()`、`window.getChatMessages()`。
- **主题 CSS 变量**：沙箱自动同步叙忆 4 套主题变量（`--nm-fg`、`--nm-fg-strong`、`--nm-fg-muted`、`--nm-accent`、`--nm-border`、`--nm-soft`、`--nm-quote`）及 ST 兼容变量（`--SmartThemeBodyColor`、`--SmartThemeQuoteColor` 等）。

### 3. `pre-send` — 发送前输入预处理

- **执行时机**：玩家点发送后、发往后端之前。
- **函数签名**：`function transform(text, ctx) { return nextText; }`（`ctx = { user, char, saveId }`）。

### 4. `post-display` — 最新一楼文本后处理

- **执行时机**：最新一楼显示正则链执行完毕后、进入沙箱渲染之前。
- **函数签名**：`function transform(text, ctx) { return nextText; }`（`ctx = { user, char }`）。

---

## 四、给预设作者与 AI IDE 的迁移建议

如果你正在使用 Antigravity / Claude Code / Cursor / Codex 等 AI IDE 为自己的预设做叙忆适配：
1. **不要直接移植依赖 `jQuery` / SillyTavern DOM 的旧脚本**；
2. 凡涉及「改写最终发给模型的 `messages`（如自定义 NoAss、ChatSquash、去/加 Prefill、按模型切换尾部包裹、动态加 `stop` 词）」，统一写成一个 `hook: "outbound-messages"` 脚本，用「提示词预览」0 消耗核对结构；
3. 凡涉及「把 `<thinking>` / `<theater>` / 剧情选项美化展示」，继续沿用标准 ST 正则（放到预设 `extensions.regex_scripts` 或导入到叙忆自建正则），如需点击发送交互则调用 `window.Narramem.send(...)` 或 `window.triggerSlash('/send ...')`；
4. 导出为标准 JSON 即可一键分享给玩家导入到 **「预设 → 脚本扩展」**。
