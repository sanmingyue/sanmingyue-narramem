/**
 * 前端 ST 全兼容正则执行器（仅用于最新一楼渲染美化与发送前脚本钩子）
 * 历史楼层永远走 `scrubHistoryForReading`，绝不挂载重型 HTML/CSS/Script。
 */

export interface FrontendRegexScript {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings?: string[];
  placement?: number[];
  disabled?: boolean;
  markdownOnly?: boolean;
  promptOnly?: boolean;
  substituteRegex?: number;
  minDepth?: number | null;
  maxDepth?: number | null;
  source?: string;
  sourceLabel?: string;
  effectiveEnabled?: boolean;
  isOverridden?: boolean;
}

export interface FrontendUserScript {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  hook: 'outbound-messages' | 'render-latest' | 'pre-send' | 'post-display';
  code: string;
  updatedAt?: string;
}

export interface DisplayRegexRenderResult {
  output: string;
  changed: boolean;
  hasRichHtml: boolean;
  hasStyle: boolean;
  hasScript: boolean;
  hasFencedHtml: boolean;
  matchedScripts: string[];
}

const HTML_BLOCK_TAG_RE =
  /<(?:!doctype|html|head|body|div|section|article|table|details|summary|button|span|header|footer|nav|ul|ol|li|hr|svg|iframe|a|img|blockquote|h[1-6]|pre|code|style|script)\b[^>]*>/i;

const FENCED_BLOCK_RE = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g;

export function isRenderableHtmlFence(lang: string, body: string): boolean {
  const l = String(lang || '').trim().toLowerCase();
  if (l === 'html' || l === 'htm' || l === 'xhtml' || l === 'svg') return true;
  if (!l || l === 'xml' || l === 'markdown' || l === 'md') {
    return HTML_BLOCK_TAG_RE.test(body);
  }
  if (l === 'css' && /<style\b/i.test(body)) return true;
  return false;
}

/**
 * 拆开聊天正文/正则美化输出的 HTML/CSS/SVG 代码围栏（```html ... ```），
 * 使其在最新一楼沙箱中直接渲染成界面，绝不把整段代码源码直接裸露在对话区。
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

function escapeRegExpLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function subMacros(raw: string, ctx: { user?: string; char?: string }, escapeRe = false): string {
  const u = escapeRe ? escapeRegExpLiteral(ctx.user || '玩家') : (ctx.user || '玩家');
  const c = escapeRe ? escapeRegExpLiteral(ctx.char || '角色') : (ctx.char || '角色');
  return String(raw || '')
    .replace(/\{\{\s*user\s*\}\}/gi, u)
    .replace(/\{\{\s*char\s*\}\}/gi, c);
}

function compileStRegex(rawPattern: string): RegExp | null {
  const s = String(rawPattern || '');
  if (!s) return null;
  try {
    const m = /^\/([\s\S]*)\/([dgimsuvy]*)$/.exec(s);
    if (m) return new RegExp(m[1] || '', m[2] || '');
    return new RegExp(s, 'g');
  } catch {
    return null;
  }
}

/**
 * 历史楼层纯文本清洗：剥离思考链、旧式折叠块、辅助标签壳，确保旧楼层零卡顿、清爽阅读。
 */
export function scrubHistoryForReading(text: string): string {
  let out = String(text || '');
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  out = out.replace(/<(thinking|thought|reasoning|think|cot|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(thinking|thought|reasoning|think|cot|analysis)\b[^>]*>[\s\S]*$/gi, '');
  out = out.replace(/<(UpdateVariable|StatusBlock)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '');
  out = out.trim();

  const fullContent = /<content>\s*([\s\S]*?)\s*<\/content>/i.exec(out);
  if (fullContent && fullContent[1]) {
    out = fullContent[1];
  } else {
    const closeIdx = out.search(/<\/content>/i);
    if (closeIdx >= 0) {
      out = out.slice(0, closeIdx).replace(/^<content>\s*/i, '');
    } else {
      out = out.replace(/^<content>\s*/i, '');
    }
  }

  out = out.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '');
  out = out.replace(/<details\b[^>]*>[\s\S]*$/gi, '');
  out = out.replace(/<(options|choices|theater|summary_block|small_summary)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  // 历史楼层剥离 HTML/CSS/SVG 装饰性代码围栏，防止旧楼残留大段源码块
  out = out.replace(FENCED_BLOCK_RE, (full, lang: string, body: string) =>
    isRenderableHtmlFence(lang || '', body || '') ? '' : full,
  );
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

export function runDisplayRegexOnLatestTurn(
  rawText: string,
  scripts: FrontendRegexScript[],
  ctx: { user?: string; char?: string; depth?: number; postDisplayScripts?: FrontendUserScript[] } = {},
): DisplayRegexRenderResult {
  let cur = String(rawText || '');
  const matchedScripts: string[] = [];
  const depth = ctx.depth ?? 0;

  for (const s of scripts || []) {
    const enabled = s.effectiveEnabled !== undefined ? s.effectiveEnabled : !s.disabled;
    if (!enabled) continue;
    const placements = Array.isArray(s.placement) && s.placement.length > 0 ? s.placement : [2];
    if (!placements.includes(2)) continue;
    if (s.promptOnly && !s.markdownOnly) continue;
    if (typeof s.minDepth === 'number' && !Number.isNaN(s.minDepth) && depth < s.minDepth) continue;
    if (typeof s.maxDepth === 'number' && !Number.isNaN(s.maxDepth) && depth > s.maxDepth) continue;

    let pat = s.findRegex;
    if (s.substituteRegex === 1) pat = subMacros(pat, ctx, false);
    else if (s.substituteRegex === 2) pat = subMacros(pat, ctx, true);

    const re = compileStRegex(pat);
    if (!re) continue;
    const trims = (s.trimStrings || []).filter((x) => x.length > 0);
    const rawRepl = subMacros(s.replaceString || '', ctx, false);
    let hit = false;

    cur = cur.replace(re, (...args: unknown[]) => {
      hit = true;
      let fullMatch = String(args[0] ?? '');
      for (const t of trims) fullMatch = fullMatch.split(t).join('');
      const lastArg = args[args.length - 1];
      const hasGroups = typeof lastArg === 'object' && lastArg !== null;
      const capEnd = hasGroups ? args.length - 3 : args.length - 2;
      const caps = args.slice(1, Math.max(1, capEnd)).map((x) => (x === undefined ? '' : String(x)));
      let res = rawRepl.replace(/\{\{\s*match\s*\}\}/gi, fullMatch);
      res = res.replace(/\$(\d+|&)/g, (_m, tok: string) => {
        if (tok === '&') return fullMatch;
        const idx = Number.parseInt(tok, 10) - 1;
        return idx >= 0 && idx < caps.length ? caps[idx] ?? '' : '';
      });
      return res;
    });
    if (hit) matchedScripts.push(s.scriptName || s.id);
  }

  // 执行用户启用的 post-display 纯文本后处理脚本
  for (const sc of ctx.postDisplayScripts || []) {
    if (!sc.enabled || sc.hook !== 'post-display' || !sc.code.trim()) continue;
    try {
      const fn = new Function('text', 'ctx', `${sc.code}\nreturn typeof transform === 'function' ? transform(text, ctx) : text;`);
      const next = fn(cur, { user: ctx.user || '玩家', char: ctx.char || '角色' });
      if (typeof next === 'string') {
        cur = next;
        matchedScripts.push(`脚本:${sc.name}`);
      }
    } catch {
      // 用户脚本报错不炸主页面
    }
  }

  const unwrapped = unwrapFencedHtmlBlocks(cur);
  const effective = unwrapped.text;
  const hasStyle = /<style\b[^>]*>[\s\S]*?<\/style>/i.test(effective);
  const hasScript = /<script\b[^>]*>[\s\S]*?<\/script>/i.test(effective);
  const hasRichHtml = hasStyle || hasScript || unwrapped.unwrappedCount > 0 || HTML_BLOCK_TAG_RE.test(effective);

  return {
    output: cur,
    changed: cur !== rawText,
    hasRichHtml,
    hasStyle,
    hasScript,
    hasFencedHtml: unwrapped.unwrappedCount > 0,
    matchedScripts,
  };
}

export function runPreSendUserScripts(
  inputText: string,
  scripts: FrontendUserScript[],
  ctx: { user?: string; char?: string; saveId?: string },
): string {
  let cur = String(inputText || '');
  for (const sc of scripts || []) {
    if (!sc.enabled || sc.hook !== 'pre-send' || !sc.code.trim()) continue;
    try {
      const fn = new Function('text', 'ctx', `${sc.code}\nreturn typeof transform === 'function' ? transform(text, ctx) : text;`);
      const next = fn(cur, ctx);
      if (typeof next === 'string') cur = next;
    } catch {
      // 用户脚本报错安全跳过
    }
  }
  return cur;
}
