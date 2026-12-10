import type {
  ExtractedSampling,
  InspectedPresetEntry,
  NarramemFeedSlots,
  PresetConflict,
  PromptMessage,
  PromptPostProcessingMode,
  PromptRole,
  PromptSegmentInfo,
  PromptSegmentSource,
  StPresetAssembleOptions,
  StPresetAssembleResult,
  StPresetJson,
  StPresetPromptEntry,
} from './types.js';

const STATIC_WORLD_MARKERS = new Set([
  'worldInfoBefore',
  'charDescription',
  'charPersonality',
  'scenario',
]);

const CONFLICT_PATTERNS: Array<{
  category: PresetConflict['category'];
  re: RegExp;
  reason: string;
}> = [
  {
    category: 'mvu',
    re: /<UpdateVariable>|\bstat_data\b|\b_\.set\s*\(|\b_\.assign\s*\(/i,
    reason: '包含旧 MVU 变量更新指令，会与叙忆结构化变量系统冲突',
  },
  {
    category: 'ejs',
    re: /<%[\s\S]*?%>/,
    reason: '包含旧 EJS 模板脚本标签，纯血运行时不执行 EJS',
  },
  {
    category: 'legacy-status',
    re: /<StatusBlock\b|<StatusPlaceHolderImpl|输出(?:HTML|CSS|YAML)?状态栏|每次回复(?:末尾|开头)?(?:必须|务必)?(?:附带|输出|附上).{0,16}(?:状态栏|面板|属性栏)/i,
    reason: '强制模型在正文内输出旧式状态栏，会污染正文并与叙忆单尾状态栏重复',
  },
  {
    category: 'manual-summary',
    re: /大总结放置处|手动粘贴总结|大总结占位/,
    reason: '包含传统酒馆手动总结占位，叙忆已由后台自动维护时间线与记忆',
  },
  {
    category: 'legacy-memory',
    re: /<details>\s*<summary>[^<]{0,20}(?:总结|记忆|状态|变量)|请(?:在末尾|每轮)输出(?:本轮)?(?:小总结|记忆表格|事件总结)/i,
    reason: '包含旧式前台小总结/记忆表要求，叙忆已由后台独立誊录者负责记账',
  },
  {
    category: 'format-override',
    re: /必须以\s*JSON\s*格式输出全部回复|仅输出合法\s*JSON\s*对象/i,
    reason: '强行要求整篇回复输出 JSON，会破坏叙忆沉浸式正文与时空栏排版',
  },
];

function normalizeRole(raw?: string): PromptRole {
  const r = String(raw || 'system').toLowerCase();
  if (r === 'user') return 'user';
  if (r === 'assistant' || r === 'model') return 'assistant';
  return 'system';
}

function estimateTokens(text: string): number {
  const s = String(text || '');
  if (!s) return 0;
  // 粗略双语估算：中文 ~1.4 字/token，ASCII ~4 字符/token
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x2e7f) cjk++;
  }
  const ascii = s.length - cjk;
  return Math.max(1, Math.ceil(cjk / 1.4 + ascii / 4));
}

function makePreview(text: string, maxLen = 140): string {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen)}…` : oneLine;
}

/**
 * 阶段一：预设级静态宏预处理（纯内存只读，绝不修改磁盘原 JSON）。
 * - 剥离 `{{// ...}}` 注释，避免注释里的死指令干扰模型或触发误报；
 * - 按顺序计算预设内部 `{{setvar::k::v}}` / `{{setglobalvar::k::v}}` / `{{addvar::k::v}}` / `{{incvar::k}}` / `{{decvar::k}}` / `{{getvar::k}}`；
 * - 展开 `{{trim}}`。
 */
export function preprocessPresetEntryText(text: string, vars: Record<string, string>): string {
  let out = String(text || '');
  // 1. 剥离 ST 注释宏 {{// ...}}（支持多行）
  out = out.replace(/\{\{\s*\/\/[\s\S]*?\}\}/g, '');

  // 2. 顺序计算变量宏（setvar / setglobalvar / addvar / incvar / decvar / getvar）
  const varMacroRe =
    /\{\{\s*(setvar|setglobalvar|addvar|addglobalvar|incvar|incglobalvar|decvar|decglobalvar|getvar|getglobalvar)::([^}]+?)\}\}/gi;
  out = out.replace(varMacroRe, (_full, rawOp: string, rawArgs: string) => {
    const op = rawOp.toLowerCase();
    const parts = rawArgs.split('::');
    const key = (parts[0] || '').trim();
    const val = parts.slice(1).join('::').trim();
    if (!key) return '';

    if (op === 'setvar' || op === 'setglobalvar') {
      vars[key] = val;
      return '';
    }
    if (op === 'addvar' || op === 'addglobalvar') {
      const curNum = Number(vars[key] ?? 0);
      const addNum = Number(val);
      if (!Number.isNaN(curNum) && !Number.isNaN(addNum)) {
        vars[key] = String(curNum + addNum);
      } else {
        vars[key] = `${vars[key] ?? ''}${val}`;
      }
      return '';
    }
    if (op === 'incvar' || op === 'incglobalvar') {
      const curNum = Number(vars[key] ?? 0);
      vars[key] = String((Number.isNaN(curNum) ? 0 : curNum) + 1);
      return '';
    }
    if (op === 'decvar' || op === 'decglobalvar') {
      const curNum = Number(vars[key] ?? 0);
      vars[key] = String((Number.isNaN(curNum) ? 0 : curNum) - 1);
      return '';
    }
    // getvar / getglobalvar
    return vars[key] ?? '';
  });

  // 3. {{trim}} 吃掉两侧多余空白/换行
  out = out.replace(/[ \t\r\n]*\{\{\s*trim\s*\}\}[ \t\r\n]*/gi, '');
  return out;
}

/**
 * 阶段二：运行时动态宏展开（每轮随存档、角色、时间、随机值动态计算）。
 * - 展开 `{{user}}`、`{{char}}`、`{{lastUserMessage}}`、`{{time}}`、`{{date}}`、`{{weekday}}`、`{{newline}}`、`{{space}}`、`{{random::a::b}}`、`{{roll:NdM}}`；
 * - 安全清理已知无害但叙忆不适用的悬空 ST 宏（如 `{{original}}`、`{{idle_duration}}`、`{{input}}`），防乱码发给模型。
 */
export function expandBasicMacros(
  text: string,
  macros: { user: string; char: string; lastUserMessage?: string; now?: Date },
): string {
  const now = macros.now || new Date();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const timeStr = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const weekdayStr = weekdays[now.getDay()] || '';

  let out = String(text || '')
    .replace(/\{\{\s*user\s*\}\}/gi, macros.user || '玩家')
    .replace(/\{\{\s*char\s*\}\}/gi, macros.char || '角色')
    .replace(/\{\{\s*lastUserMessage\s*\}\}/gi, macros.lastUserMessage || '')
    .replace(/\{\{\s*newline\s*\}\}/gi, '\n')
    .replace(/\{\{\s*space\s*\}\}/gi, ' ')
    .replace(/\{\{\s*date\s*\}\}/gi, dateStr)
    .replace(/\{\{\s*time\s*\}\}/gi, timeStr)
    .replace(/\{\{\s*weekday\s*\}\}/gi, weekdayStr);

  // {{random::a::b::c}} 或 {{random:a,b,c}}
  out = out.replace(/\{\{\s*random(?:::|:)([^}]+?)\}\}/gi, (_m, body: string) => {
    const items = (body.includes('::') ? body.split('::') : body.split(','))
      .map((x) => x.trim())
      .filter(Boolean);
    if (items.length === 0) return '';
    return items[Math.floor(Math.random() * items.length)] || items[0]!;
  });

  // {{roll:1d20}} / {{roll::2d6+3}}
  out = out.replace(/\{\{\s*roll(?:::|:)\s*(\d*)d(\d+)([+-]\d+)?\s*\}\}/gi, (_m, nStr: string, dStr: string, modStr?: string) => {
    const count = Math.min(20, Math.max(1, Number(nStr || 1)));
    const sides = Math.min(1000, Math.max(2, Number(dStr || 6)));
    const mod = modStr ? Number(modStr) : 0;
    let total = mod;
    for (let i = 0; i < count; i++) {
      total += Math.floor(Math.random() * sides) + 1;
    }
    return String(total);
  });

  // 清理悬空但无需保留的 ST 内部占位宏，避免发给模型出现 {{original}} 等乱码
  out = out.replace(
    /\{\{\s*(?:original|idle_duration|input|lastMessage|lastCharMessage|group|model|persona|scenario|description|personality|mesExamples|charPrompt|charInstruction)\s*\}\}/gi,
    '',
  );

  return out;
}

/**
 * 从任意标准 SillyTavern OpenAI Settings 预设 JSON 提取采样参数（只读，不修改原对象）。
 */
export function extractSamplingFromStPreset(preset: StPresetJson): ExtractedSampling {
  const out: ExtractedSampling = {};
  if (typeof preset.temperature === 'number' && !Number.isNaN(preset.temperature)) {
    out.temperature = preset.temperature;
  }
  if (typeof preset.top_p === 'number' && !Number.isNaN(preset.top_p)) {
    out.top_p = preset.top_p;
  }
  if (typeof preset.top_k === 'number' && !Number.isNaN(preset.top_k) && preset.top_k > 0) {
    out.top_k = preset.top_k;
  }
  if (typeof preset.openai_max_tokens === 'number' && preset.openai_max_tokens > 0) {
    out.max_tokens = preset.openai_max_tokens;
  }
  if (typeof preset.frequency_penalty === 'number' && !Number.isNaN(preset.frequency_penalty)) {
    out.frequency_penalty = preset.frequency_penalty;
  }
  if (typeof preset.presence_penalty === 'number' && !Number.isNaN(preset.presence_penalty)) {
    out.presence_penalty = preset.presence_penalty;
  }
  if (typeof preset.seed === 'number' && preset.seed >= 0) {
    out.seed = preset.seed;
  }
  if (typeof preset.reasoning_effort === 'string' && preset.reasoning_effort.trim()) {
    out.reasoning_effort = preset.reasoning_effort.trim();
  }
  return out;
}

/**
 * 解析标准 ST 预设的激活顺序列表（优先 character_id === 100001 全局槽，其次末项，最后退回 prompts 数组顺序）。
 */
export function resolveActiveOrder(preset: StPresetJson): Array<{ entry: StPresetPromptEntry; enabled: boolean }> {
  const prompts = Array.isArray(preset.prompts) ? preset.prompts : [];
  const byId = new Map<string, StPresetPromptEntry>();
  for (const p of prompts) {
    if (p && typeof p.identifier === 'string') {
      byId.set(p.identifier, p);
    }
  }

  const orderGroups = Array.isArray(preset.prompt_order) ? preset.prompt_order : [];
  const activeGroup =
    orderGroups.find((g) => g && g.character_id === 100001 && Array.isArray(g.order)) ||
    orderGroups[orderGroups.length - 1];

  if (activeGroup && Array.isArray(activeGroup.order)) {
    const out: Array<{ entry: StPresetPromptEntry; enabled: boolean }> = [];
    const seen = new Set<string>();
    for (const item of activeGroup.order) {
      const entry = byId.get(item.identifier);
      if (!entry) continue;
      seen.add(item.identifier);
      out.push({ entry, enabled: Boolean(item.enabled) });
    }
    // 补上仅存在于 prompts 但不在 order 中的启用项（罕见老预设）
    for (const p of prompts) {
      if (p && p.identifier && !seen.has(p.identifier) && p.enabled) {
        out.push({ entry: p, enabled: true });
      }
    }
    return out;
  }

  return prompts.map((entry) => ({ entry, enabled: entry.enabled !== false }));
}

/**
 * 对预设执行「阶段一静态宏预处理」（注释剥离 + 预设内 setvar/getvar 计算 + trim），
 * 返回处理后的条目列表与最终宏变量表，供冲突巡检与组装共用（纯内存不改磁盘）。
 */
export function preprocessPresetOrder(
  preset: StPresetJson,
  enabledOverrides?: Record<string, boolean>,
): {
  entries: Array<{ entry: StPresetPromptEntry; defaultEnabled: boolean; enabled: boolean; resolvedContent: string }>;
  macroVars: Record<string, string>;
} {
  const ordered = resolveActiveOrder(preset);
  const macroVars: Record<string, string> = {};
  const overrides = enabledOverrides || {};
  const entries = ordered.map(({ entry, enabled: defaultEnabled }) => {
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, entry.identifier);
    const enabled = hasOverride ? Boolean(overrides[entry.identifier]) : defaultEnabled;
    if (entry.marker) {
      return { entry, defaultEnabled, enabled, resolvedContent: String(entry.content || '') };
    }
    // 即使当前关闭，也用临时副本预览解析（不污染激活宏变量表）；启用项则写入主 macroVars
    const resolvedContent = enabled
      ? preprocessPresetEntryText(entry.content || '', macroVars)
      : preprocessPresetEntryText(entry.content || '', { ...macroVars });
    return { entry, defaultEnabled, enabled, resolvedContent };
  });
  return { entries, macroVars };
}

/**
 * 6 大类冲突巡检：基于「阶段一宏预处理后」的真实激活文本扫描，
 * 注释掉的死指令不会误报，真正生效的旧 MVU / EJS / 旧状态栏 / 手动总结会被精准拦截。
 */
export function detectPresetConflicts(
  preset: StPresetJson,
  enabledOverrides?: Record<string, boolean>,
): PresetConflict[] {
  const conflicts: PresetConflict[] = [];
  const { entries } = preprocessPresetOrder(preset, enabledOverrides);
  for (const { entry, enabled, resolvedContent } of entries) {
    if (!enabled || entry.marker) continue;
    const text = resolvedContent.trim();
    if (!text) continue;
    for (const rule of CONFLICT_PATTERNS) {
      if (rule.re.test(text)) {
        conflicts.push({
          identifier: entry.identifier,
          name: entry.name || entry.identifier,
          category: rule.category,
          reason: rule.reason,
        });
        break;
      }
    }
  }
  return conflicts;
}

/**
 * 供「预设」管理页面展示完整条目列表（含默认开关、无损覆盖开关、冲突标示与预览文本）。
 */
export function inspectPresetEntries(
  preset: StPresetJson,
  opts: { enabledOverrides?: Record<string, boolean>; autoMuteConflicts?: boolean } = {},
): {
  entries: InspectedPresetEntry[];
  conflicts: PresetConflict[];
  defaultSampling: ExtractedSampling;
} {
  const overrides = opts.enabledOverrides || {};
  const autoMute = opts.autoMuteConflicts !== false;
  const { entries: preprocessed } = preprocessPresetOrder(preset, overrides);
  const conflictMap = new Map<string, PresetConflict>();
  const conflicts: PresetConflict[] = [];

  for (const { entry, resolvedContent } of preprocessed) {
    if (entry.marker) continue;
    const text = resolvedContent.trim();
    if (!text) continue;
    for (const rule of CONFLICT_PATTERNS) {
      if (rule.re.test(text)) {
        const c: PresetConflict = {
          identifier: entry.identifier,
          name: entry.name || entry.identifier,
          category: rule.category,
          reason: rule.reason,
        };
        conflictMap.set(entry.identifier, c);
        conflicts.push(c);
        break;
      }
    }
  }

  const out: InspectedPresetEntry[] = preprocessed.map(({ entry, defaultEnabled, enabled, resolvedContent }) => {
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, entry.identifier);
    const conflict = conflictMap.get(entry.identifier);
    const autoMuted = Boolean(autoMute && conflict && !hasOverride && enabled);
    const effectiveEnabled = autoMuted ? false : enabled;
    return {
      identifier: entry.identifier,
      name: entry.name || entry.identifier,
      role: normalizeRole(entry.role),
      marker: Boolean(entry.marker),
      injectionPosition: Number(entry.injection_position ?? 0),
      injectionDepth: Number(entry.injection_depth ?? 0),
      defaultEnabled,
      effectiveEnabled,
      isOverridden: hasOverride,
      autoMuted,
      contentPreview: makePreview(resolvedContent, 160),
      resolvedContent,
      ...(conflict ? { conflict } : {}),
    };
  });

  return {
    entries: out,
    conflicts: conflicts.filter((c) => {
      const e = out.find((x) => x.identifier === c.identifier);
      return Boolean(e && (e.defaultEnabled || e.effectiveEnabled || e.autoMuted));
    }),
    defaultSampling: extractSamplingFromStPreset(preset),
  };
}

interface TaggedMessage {
  role: PromptRole;
  content: string;
  source: PromptSegmentSource;
  label: string;
}

/**
 * 玩家 ST 预设「骨肉分离・两阶段宏・槽位接管」核心组装器：
 *
 * 1. 两阶段宏管线：先在内存中完成注释剥离 + 预设内 setvar/getvar/trim，再跑 6 类冲突巡检，最后在每轮展开 {{user}}/{{char}}/时间/随机等动态宏；
 * 2. 默认自动预静音冲突项（autoMuteConflicts=true，允许用户显式 unmutedIdentifiers 手动恢复），绝不改原预设文件；
 * 3. 完整保留玩家预设的文风/破限/思维链/Prefill/@D 深度注入，但**强制锁死叙忆动态 `<本局>` 紧贴最新用户输入之前**，绝不被第三方预设把 `worldInfoAfter` 拖到历史前面击穿 Prefix Cache；
 * 4. 同步产出完整 `segments` 透视清单，支持 0 Token 实时预览。
 */
export function assembleWithStPreset(
  preset: StPresetJson,
  slots: NarramemFeedSlots,
  opts: StPresetAssembleOptions = {},
): StPresetAssembleResult {
  const baseSampling = extractSamplingFromStPreset(preset);
  const sampling: ExtractedSampling = { ...baseSampling };
  if (opts.samplingOverrides) {
    for (const [k, v] of Object.entries(opts.samplingOverrides)) {
      if (typeof v === 'number' && !Number.isNaN(v)) {
        (sampling as any)[k] = v;
      } else if (typeof v === 'string' && v.trim()) {
        (sampling as any)[k] = v.trim();
      }
    }
  }

  const enabledOverrides = opts.enabledOverrides || {};
  const { entries: preprocessed, macroVars } = preprocessPresetOrder(preset, enabledOverrides);
  const conflicts = detectPresetConflicts(preset, enabledOverrides);

  const autoMute = opts.autoMuteConflicts !== false;
  const unmuted = new Set(opts.unmutedIdentifiers || []);
  const muted = new Set(opts.mutedIdentifiers || []);
  const autoMutedIdentifiers: string[] = [];

  if (autoMute) {
    for (const c of conflicts) {
      // 如果用户在预设页显式打开了该条（enabledOverrides[id] === true），尊重用户显式选择
      const explicitOn = enabledOverrides[c.identifier] === true;
      if (!unmuted.has(c.identifier) && !explicitOn) {
        muted.add(c.identifier);
        autoMutedIdentifiers.push(c.identifier);
      }
    }
  }

  const macroCtx = {
    user: slots.macros.user,
    char: slots.macros.char,
    lastUserMessage: slots.currentUserInput,
    now: opts.now,
  };

  // 拆成：相对顺序项 (injection_position !== 1) 与 聊天内深度注入项 (injection_position === 1)
  const relativeItems: Array<{ entry: StPresetPromptEntry; resolvedContent: string }> = [];
  const inChatInjections: Array<{ entry: StPresetPromptEntry; content: string }> = [];
  let mutedCount = 0;
  let usedEntriesCount = 0;

  for (const { entry, enabled, resolvedContent } of preprocessed) {
    if (!enabled) continue;
    if (muted.has(entry.identifier)) {
      mutedCount++;
      continue;
    }
    if (!entry.marker && entry.injection_position === 1) {
      const content = expandBasicMacros(resolvedContent, macroCtx).trim();
      if (content) {
        inChatInjections.push({ entry, content });
        usedEntriesCount++;
      }
      continue;
    }
    relativeItems.push({ entry, resolvedContent });
  }

  // 构建聊天历史块（近 K 轮真对话 + 强制贴底的动态 <本局> 喂料 + 本轮用户输入）
  const chatMessages: TaggedMessage[] = [];
  for (let i = 0; i < slots.recentTurns.length; i++) {
    const t = slots.recentTurns[i]!;
    if (t.userInput.trim()) {
      chatMessages.push({
        role: 'user',
        content: t.userInput.trim(),
        source: 'narramem-history',
        label: `近期对话 #${i + 1}（玩家）`,
      });
    }
    if (t.assistantBody.trim()) {
      chatMessages.push({
        role: 'assistant',
        content: t.assistantBody.trim(),
        source: 'narramem-history',
        label: `近期对话 #${i + 1}（正文）`,
      });
    }
  }

  const injectedSlots = {
    worldStatic: false,
    persona: false,
    history: false,
    dynamicFeed: false,
  };

  // 核心安全铁律：动态 <本局> 喂料强制紧贴最新用户输入之前，无视第三方预设把 worldInfoAfter 放到哪儿，
  // 从而 100% 保护静态 Prefix Cache 不被击穿，并保证模型对当前场景/变量/人物拥有最高注意力！
  if (slots.dynamicSituationFeed.trim()) {
    chatMessages.push({
      role: 'user',
      content: slots.dynamicSituationFeed.trim(),
      source: 'narramem-dynamic',
      label: '叙忆动态喂料 <本局>',
    });
    injectedSlots.dynamicFeed = true;
  }
  if (slots.currentUserInput.trim()) {
    chatMessages.push({
      role: 'user',
      content: slots.currentUserInput.trim(),
      source: 'user-input',
      label: '本轮用户输入',
    });
  }

  // 按 ST 规范插入 in-chat depth 条目（按 depth 降序，同 depth 按 injection_order 升序）
  const sortedInChat = [...inChatInjections].sort((a, b) => {
    const da = Number(a.entry.injection_depth ?? 0);
    const db = Number(b.entry.injection_depth ?? 0);
    if (da !== db) return db - da;
    return Number(a.entry.injection_order ?? 100) - Number(b.entry.injection_order ?? 100);
  });

  const insertions = sortedInChat.map(({ entry, content }) => {
    const depth = Math.max(0, Number(entry.injection_depth ?? 0));
    const idxFromEnd = Math.min(depth, chatMessages.length);
    const targetIdx = chatMessages.length - idxFromEnd;
    return {
      targetIdx,
      msg: {
        role: normalizeRole(entry.role),
        content,
        source: 'st-inchat' as const,
        label: `预设深度 @D${depth} · ${entry.name || entry.identifier}`,
      },
    };
  });

  insertions
    .sort((a, b) => b.targetIdx - a.targetIdx)
    .forEach(({ targetIdx, msg }) => {
      chatMessages.splice(targetIdx, 0, msg);
    });

  // 组装最终消息流
  const finalTagged: TaggedMessage[] = [];

  for (const { entry, resolvedContent } of relativeItems) {
    if (entry.marker) {
      const id = entry.identifier;
      if (STATIC_WORLD_MARKERS.has(id)) {
        if (!injectedSlots.worldStatic && slots.worldStaticPrefix.trim()) {
          finalTagged.push({
            role: 'system',
            content: slots.worldStaticPrefix.trim(),
            source: 'narramem-static',
            label: '叙忆静态前缀 <世界观>',
          });
          injectedSlots.worldStatic = true;
        }
        continue;
      }
      if (id === 'personaDescription') {
        if (!injectedSlots.persona && slots.personaWithDream.trim()) {
          finalTagged.push({
            role: 'system',
            content: slots.personaWithDream.trim(),
            source: 'narramem-persona',
            label: '叙忆玩家身份与 <梦呓>',
          });
          injectedSlots.persona = true;
        }
        continue;
      }
      if (id === 'chatHistory') {
        if (!injectedSlots.history) {
          finalTagged.push(...chatMessages);
          injectedSlots.history = true;
        }
        continue;
      }
      // worldInfoAfter 已被锁定至最新用户输入之前，此处安全吞掉防止错位或重复
      continue;
    }

    const content = expandBasicMacros(resolvedContent, macroCtx).trim();
    if (!content) continue;
    finalTagged.push({
      role: normalizeRole(entry.role),
      content,
      source: 'st-preset',
      label: `预设条目 · ${entry.name || entry.identifier}`,
    });
    usedEntriesCount++;
  }

  // 兜底守护：如果某奇葩预设连静态槽或 chatHistory 槽都没放，绝不能把世界观/历史弄丢
  if (!injectedSlots.worldStatic && slots.worldStaticPrefix.trim()) {
    finalTagged.unshift({
      role: 'system',
      content: slots.worldStaticPrefix.trim(),
      source: 'narramem-static',
      label: '叙忆静态前缀 <世界观>（兜底）',
    });
    injectedSlots.worldStatic = true;
  }
  if (!injectedSlots.persona && slots.personaWithDream.trim()) {
    finalTagged.unshift({
      role: 'system',
      content: slots.personaWithDream.trim(),
      source: 'narramem-persona',
      label: '叙忆玩家身份与 <梦呓>（兜底）',
    });
    injectedSlots.persona = true;
  }
  if (!injectedSlots.history) {
    finalTagged.push(...chatMessages);
    injectedSlots.history = true;
  }

  // 若预设配置了全局 assistant_prefill 且末尾尚未有 assistant 预填，则补上
  const rawPrefill = typeof preset.assistant_prefill === 'string' ? preset.assistant_prefill : '';
  if (rawPrefill.trim() && finalTagged[finalTagged.length - 1]?.role !== 'assistant') {
    const resolvedPrefill = expandBasicMacros(rawPrefill, macroCtx).trim();
    if (resolvedPrefill) {
      finalTagged.push({
        role: 'assistant',
        content: resolvedPrefill,
        source: 'st-preset',
        label: '预设 Assistant Prefill',
      });
    }
  }

  // 解析生效的后处理模式（不改变叙忆槽位与喂料，只在出站前按 ST 规范打包 messages）
  const requestedMode: PromptPostProcessingMode = opts.postProcessing || 'auto';
  const resolvedPost = resolveEffectivePostProcessing(preset, requestedMode, Boolean(opts.mergeAdjacentSameRole));
  const finalMerged = applyOutboundPostProcessing(finalTagged, resolvedPost);

  const messages: PromptMessage[] = finalMerged.map((m) => ({ role: m.role, content: m.content }));
  const segments: PromptSegmentInfo[] = finalMerged.map((m, index) => ({
    index,
    role: m.role,
    source: m.source,
    label: m.label,
    chars: m.content.length,
    estTokens: estimateTokens(m.content),
    preview: makePreview(m.content),
  }));

  return {
    messages,
    segments,
    sampling,
    conflicts,
    autoMutedIdentifiers,
    macroVarsResolved: macroVars,
    injectedSlots,
    usedEntriesCount,
    mutedCount,
  };
}

function mergeSameRole(list: TaggedMessage[]): TaggedMessage[] {
  return list.reduce<TaggedMessage[]>((acc, m) => {
    const prev = acc[acc.length - 1];
    if (prev && prev.role === m.role) {
      prev.content = `${prev.content}\n\n${m.content}`;
      prev.label = `${prev.label} + ${m.label}`;
    } else {
      acc.push({ ...m });
    }
    return acc;
  }, []);
}

export function resolveEffectivePostProcessing(
  preset: StPresetJson,
  requested: PromptPostProcessingMode = 'auto',
  legacyMergeAdjacent = false,
): { mode: Exclude<PromptPostProcessingMode, 'auto'>; squashSystem: boolean } {
  const squashFlag = Boolean(preset.squash_system_messages);
  if (requested !== 'auto') {
    return {
      mode: requested,
      squashSystem: requested === 'semi' || requested === 'strict' || requested === 'single' || requested === 'noass' || squashFlag,
    };
  }
  const raw = String(preset.custom_prompt_post_processing || '').trim().toLowerCase();
  if (raw === 'single') return { mode: 'single', squashSystem: true };
  if (raw === 'strict' || raw === 'strict_tools') return { mode: 'strict', squashSystem: true };
  if (raw === 'semi' || raw === 'semi_tools') return { mode: 'semi', squashSystem: true };
  if (raw === 'merge' || raw === 'merge_tools') return { mode: 'merge', squashSystem: squashFlag };
  if (squashFlag) return { mode: 'semi', squashSystem: true };
  if (legacyMergeAdjacent) return { mode: 'merge', squashSystem: false };
  return { mode: 'none', squashSystem: false };
}

function applyOutboundPostProcessing(
  rawList: TaggedMessage[],
  cfg: { mode: Exclude<PromptPostProcessingMode, 'auto'>; squashSystem: boolean },
): TaggedMessage[] {
  if (rawList.length === 0) return [];
  if (cfg.mode === 'none' && !cfg.squashSystem) return rawList;

  // 1. NoAss 模式：保留头部 system，把中间全部消息（含历史 assistant）压成 user，末尾若为预设 assistant Prefill 则完整保留
  if (cfg.mode === 'noass') {
    const leadingSys: TaggedMessage[] = [];
    let i = 0;
    while (i < rawList.length && rawList[i]!.role === 'system') {
      leadingSys.push(rawList[i]!);
      i++;
    }
    let rest = rawList.slice(i);
    let trailingPrefill: TaggedMessage | null = null;
    const last = rest[rest.length - 1];
    if (last && last.role === 'assistant' && (last.source === 'st-preset' || last.source === 'st-inchat')) {
      trailingPrefill = last;
      rest = rest.slice(0, -1);
    }
    const out: TaggedMessage[] = [];
    if (leadingSys.length > 0) {
      out.push({
        role: 'system',
        content: leadingSys.map((x) => x.content).join('\n\n'),
        source: leadingSys[0]!.source,
        label: leadingSys.map((x) => x.label).join(' + '),
      });
    }
    if (rest.length > 0) {
      const folded = rest
        .map((m) => (m.role === 'assistant' ? `[Assistant]\n${m.content}` : m.content))
        .join('\n\n');
      out.push({
        role: 'user',
        content: folded,
        source: 'narramem-dynamic',
        label: 'NoAss 合装正文与上下文',
      });
    }
    if (trailingPrefill) out.push(trailingPrefill);
    return out;
  }

  // 2. single 模式：保留首条 system，将其余全部压成一条 user（保留末尾预设 assistant prefill）
  if (cfg.mode === 'single') {
    const leadingSys: TaggedMessage[] = [];
    let i = 0;
    while (i < rawList.length && rawList[i]!.role === 'system') {
      leadingSys.push(rawList[i]!);
      i++;
    }
    let rest = rawList.slice(i);
    let trailingPrefill: TaggedMessage | null = null;
    const last = rest[rest.length - 1];
    if (last && last.role === 'assistant' && (last.source === 'st-preset' || last.source === 'st-inchat')) {
      trailingPrefill = last;
      rest = rest.slice(0, -1);
    }
    const out: TaggedMessage[] = [];
    if (leadingSys.length > 0) {
      out.push({
        role: 'system',
        content: leadingSys.map((x) => x.content).join('\n\n'),
        source: leadingSys[0]!.source,
        label: leadingSys.map((x) => x.label).join(' + '),
      });
    }
    if (rest.length > 0) {
      out.push({
        role: 'user',
        content: rest.map((m) => m.content).join('\n\n'),
        source: 'narramem-dynamic',
        label: '单消息合装',
      });
    }
    if (trailingPrefill) out.push(trailingPrefill);
    return out;
  }

  // 3. squashSystem：把非开头的 system 转为 user，防止 Claude/Gemini 多 system 降权或 400
  let list = rawList.map((m) => ({ ...m }));
  if (cfg.squashSystem) {
    let seenNonSystem = false;
    list = list.map((m) => {
      if (m.role === 'system') {
        if (seenNonSystem) return { ...m, role: 'user' as const };
        return m;
      }
      seenNonSystem = true;
      return m;
    });
  }

  // 4. merge / semi / strict 合并相邻同 role
  if (cfg.mode === 'merge' || cfg.mode === 'semi' || cfg.mode === 'strict') {
    list = mergeSameRole(list);
  }

  // 5. strict：保证首条非 system 消息为 user
  if (cfg.mode === 'strict') {
    const firstNonSysIdx = list.findIndex((m) => m.role !== 'system');
    if (firstNonSysIdx >= 0 && list[firstNonSysIdx]!.role === 'assistant') {
      list.splice(firstNonSysIdx, 0, {
        role: 'user',
        content: '[Start]',
        source: 'st-preset',
        label: '严格交替起始位',
      });
    }
  }

  return list;
}
