/**
 * SillyTavern 全兼容正则引擎（纯模块，前后端共用）：
 * - 完整支持 ST `RegexScript` JSON 字段：`findRegex` (`/pattern/flags`)、`replaceString` (`{{match}}` / `$1`..)、
 *   `trimStrings`、`placement`（1=用户输入, 2=AI输出, 3=命令, 5=世界书, 6=思考）、`markdownOnly`、`promptOnly`、
 *   `minDepth`、`maxDepth`、`substituteRegex`（0=无, 1=原样宏, 2=转义宏）；
 * - 清晰区分「显示美化正则（仅用于最新一楼渲染）」与「提示词清洗正则（用于发给 AI 与叙忆后台）」；
 * - 检测渲染结果是否包含 HTML / CSS / `<script>`，供前端决定走隔离沙箱 `RegexHtmlFrame` 还是原生纯文本排版。
 */

export const REGEX_PLACEMENT = {
  USER_INPUT: 1,
  AI_OUTPUT: 2,
  SLASH_COMMAND: 3,
  WORLD_INFO: 5,
  REASONING: 6,
} as const;

export type RegexScriptSource = 'st-global' | 'st-preset' | 'narramem-user' | 'card-local';

export interface StRegexScript {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings?: string[];
  placement?: number[];
  disabled?: boolean;
  markdownOnly?: boolean;
  promptOnly?: boolean;
  runOnEdit?: boolean;
  substituteRegex?: number;
  minDepth?: number | null;
  maxDepth?: number | null;
}

export interface ManagedRegexScript extends StRegexScript {
  source: RegexScriptSource;
  sourceLabel?: string;
  defaultDisabled?: boolean;
  effectiveEnabled: boolean;
  isOverridden?: boolean;
}

export interface RegexRunContext {
  placement: number;
  depth?: number;
  user?: string;
  char?: string;
  mode: 'display' | 'prompt';
}

export interface RegexRunResult {
  output: string;
  changed: boolean;
  hasRichHtml: boolean;
  hasStyle: boolean;
  hasScript: boolean;
  matchedScripts: string[];
}

function escapeRegExpLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function substituteSimpleMacros(raw: string, ctx: { user?: string; char?: string }, escapeForRegex = false): string {
  const u = escapeForRegex ? escapeRegExpLiteral(ctx.user || '玩家') : (ctx.user || '玩家');
  const c = escapeForRegex ? escapeRegExpLiteral(ctx.char || '角色') : (ctx.char || '角色');
  return String(raw || '')
    .replace(/\{\{\s*user\s*\}\}/gi, u)
    .replace(/\{\{\s*char\s*\}\}/gi, c);
}

/**
 * 1:1 兼容 SillyTavern `regexFromString`：支持 `/pattern/flags` 与纯字符串模式。
 */
export function compileStRegex(rawPattern: string): RegExp | null {
  const s = String(rawPattern || '');
  if (!s) return null;
  try {
    const m = /^\/([\s\S]*)\/([dgimsuvy]*)$/.exec(s);
    if (m) {
      const body = m[1] || '';
      const flags = m[2] || '';
      return new RegExp(body, flags);
    }
    return new RegExp(s, 'g');
  } catch {
    return null;
  }
}

export function normalizeStRegexScript(raw: any, fallbackIndex = 0): StRegexScript | null {
  if (!raw || typeof raw !== 'object') return null;
  const findRegex = typeof raw.findRegex === 'string' ? raw.findRegex : '';
  if (!findRegex.trim()) return null;
  const id = String(raw.id || `rx_${fallbackIndex}_${String(raw.scriptName || 'unnamed').slice(0, 20)}`);
  const placement = Array.isArray(raw.placement)
    ? raw.placement.map((x: unknown) => Number(x)).filter((n: number) => Number.isFinite(n))
    : [REGEX_PLACEMENT.AI_OUTPUT];
  return {
    id,
    scriptName: String(raw.scriptName || `未命名正则 #${fallbackIndex + 1}`),
    findRegex,
    replaceString: typeof raw.replaceString === 'string' ? raw.replaceString : '',
    trimStrings: Array.isArray(raw.trimStrings) ? raw.trimStrings.map((x: unknown) => String(x)) : [],
    placement,
    disabled: Boolean(raw.disabled),
    markdownOnly: Boolean(raw.markdownOnly),
    promptOnly: Boolean(raw.promptOnly),
    runOnEdit: Boolean(raw.runOnEdit),
    substituteRegex: Number(raw.substituteRegex ?? 0) || 0,
    minDepth: raw.minDepth === null || raw.minDepth === undefined || raw.minDepth === '' ? null : Number(raw.minDepth),
    maxDepth: raw.maxDepth === null || raw.maxDepth === undefined || raw.maxDepth === '' ? null : Number(raw.maxDepth),
  };
}

function shouldRunScript(script: StRegexScript, ctx: RegexRunContext): boolean {
  if (script.disabled) return false;
  const placements = Array.isArray(script.placement) && script.placement.length > 0 ? script.placement : [REGEX_PLACEMENT.AI_OUTPUT];
  if (!placements.includes(ctx.placement)) return false;

  if (ctx.mode === 'display') {
    // ST 规范：promptOnly=true 且 markdownOnly=false 时不用于界面显示
    if (script.promptOnly && !script.markdownOnly) return false;
  } else {
    // prompt 模式：markdownOnly=true 且 promptOnly=false 时不用于发给 AI
    if (script.markdownOnly && !script.promptOnly) return false;
  }

  if (typeof ctx.depth === 'number' && !Number.isNaN(ctx.depth)) {
    if (typeof script.minDepth === 'number' && !Number.isNaN(script.minDepth) && ctx.depth < script.minDepth) {
      return false;
    }
    if (typeof script.maxDepth === 'number' && !Number.isNaN(script.maxDepth) && ctx.depth > script.maxDepth) {
      return false;
    }
  }
  return true;
}

function applySingleScript(input: string, script: StRegexScript, ctx: RegexRunContext): { text: string; matched: boolean } {
  let patternStr = script.findRegex;
  if (script.substituteRegex === 1) {
    patternStr = substituteSimpleMacros(patternStr, ctx, false);
  } else if (script.substituteRegex === 2) {
    patternStr = substituteSimpleMacros(patternStr, ctx, true);
  }
  const re = compileStRegex(patternStr);
  if (!re) return { text: input, matched: false };

  const trims = (script.trimStrings || []).filter((x) => x.length > 0);
  const rawReplace = substituteSimpleMacros(script.replaceString || '', ctx, false);
  let matched = false;

  const output = input.replace(re, (...args: unknown[]) => {
    matched = true;
    let fullMatch = String(args[0] ?? '');
    for (const t of trims) {
      if (t) fullMatch = fullMatch.split(t).join('');
    }
    // args: [match, p1, p2, ..., offset, wholeString, groups?]
    const lastArg = args[args.length - 1];
    const hasGroupsObj = typeof lastArg === 'object' && lastArg !== null;
    const captureEnd = hasGroupsObj ? args.length - 3 : args.length - 2;
    const captures = args.slice(1, Math.max(1, captureEnd)).map((x) => (x === undefined ? '' : String(x)));

    let res = rawReplace.replace(/\{\{\s*match\s*\}\}/gi, fullMatch);
    res = res.replace(/\$(\d+|&)/g, (_m, tok: string) => {
      if (tok === '&') return fullMatch;
      const idx = Number.parseInt(tok, 10) - 1;
      if (idx >= 0 && idx < captures.length) return captures[idx] ?? '';
      return '';
    });
    return res;
  });

  return { text: output, matched };
}

const HTML_BLOCK_TAG_RE =
  /<(?:!doctype|html|head|body|div|section|article|table|details|summary|button|span|header|footer|nav|ul|ol|li|hr|svg|iframe|a|img|blockquote|h[1-6]|pre|code|style|script)\b[^>]*>/i;

const FENCED_BLOCK_RE = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g;

function isRenderableHtmlFence(lang: string, body: string): boolean {
  const l = lang.trim().toLowerCase();
  if (l === 'html' || l === 'htm' || l === 'xhtml' || l === 'svg') return true;
  if (!l || l === 'xml' || l === 'markdown' || l === 'md') {
    return HTML_BLOCK_TAG_RE.test(body);
  }
  // 某些社区正则或 AI 会写成 ```css / ```html-embed 含 style/div
  if (l === 'css' && /<style\b/i.test(body)) return true;
  return false;
}

/**
 * 拆开聊天正文/正则美化输出的 HTML/CSS/SVG 代码围栏（```html ... ```），
 * 使其在最新一楼沙箱中直接渲染为画面，绝不把整块源码裸露在聊天正文里。
 */
export function unwrapFencedHtmlBlocks(text: string): { text: string; unwrappedCount: number } {
  let unwrappedCount = 0;
  const out = String(text || '').replace(FENCED_BLOCK_RE, (full, lang: string, body: string) => {
    if (isRenderableHtmlFence(lang || '', body || '')) {
      unwrappedCount++;
      return `\n${String(body || '').trim()}\n`;
    }
    return full;
  });
  return { text: out, unwrappedCount };
}

export function detectRichHtml(text: string): {
  hasRichHtml: boolean;
  hasStyle: boolean;
  hasScript: boolean;
  hasFencedHtml: boolean;
} {
  const s = String(text || '');
  const unwrapped = unwrapFencedHtmlBlocks(s);
  const effective = unwrapped.text;
  const hasStyle = /<style\b[^>]*>[\s\S]*?<\/style>/i.test(effective);
  const hasScript = /<script\b[^>]*>[\s\S]*?<\/script>/i.test(effective);
  const hasHtmlBlocks = hasStyle || hasScript || HTML_BLOCK_TAG_RE.test(effective);
  return {
    hasRichHtml: hasHtmlBlocks || unwrapped.unwrappedCount > 0,
    hasStyle,
    hasScript,
    hasFencedHtml: unwrapped.unwrappedCount > 0,
  };
}

/**
 * 批量执行 ST 正则链（支持 `display` 渲染美化与 `prompt` 提示词清洗双模式）。
 */
export function runRegexScripts(
  text: string,
  scripts: Array<StRegexScript | ManagedRegexScript>,
  ctx: RegexRunContext,
): RegexRunResult {
  let cur = String(text || '');
  const matchedScripts: string[] = [];
  for (const s of scripts) {
    const effectiveDisabled = 'effectiveEnabled' in s ? !s.effectiveEnabled : Boolean(s.disabled);
    const normalized: StRegexScript = { ...s, disabled: effectiveDisabled };
    if (!shouldRunScript(normalized, ctx)) continue;
    const { text: next, matched } = applySingleScript(cur, normalized, ctx);
    if (matched) {
      matchedScripts.push(s.scriptName || s.id);
      cur = next;
    }
  }
  const rich = detectRichHtml(cur);
  return {
    output: cur,
    changed: cur !== text,
    hasRichHtml: rich.hasRichHtml,
    hasStyle: rich.hasStyle,
    hasScript: rich.hasScript,
    matchedScripts,
  };
}
