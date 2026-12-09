import { NarramemError } from '@narramem/shared';

export const USER_MARK = '{{user}}';
const OPENING_SPLIT_RE = /^##\s+开局\s*$/m;

export interface ParsedFrontmatter {
  meta: Record<string, any>;
  body: string;
}

/**
 * 1:1 移植新酒馆轻量 Frontmatter 解析（无 PyYAML/YAML 库依赖）：
 * - 首行必须顶格 `---`，否则整篇当正文处理；
 * - 支持单层 `key: value`、行内列表 `[a, b]` 与缩进多行列表 `- item`。
 */
export function splitFront(rawText: string): ParsedFrontmatter {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  if ((lines[0] || '').trim() !== '---') {
    return { meta: {}, body: text };
  }
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if ((lines[i] || '').trim() === '---') {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) return { meta: {}, body: text };

  const meta: Record<string, any> = {};
  let currentListKey: string | null = null;

  for (let i = 1; i < endIdx; i++) {
    const raw = lines[i] || '';
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (currentListKey && /^\s+-\s+/.test(raw)) {
      const val = raw.replace(/^\s+-\s+/, '').trim().replace(/^["']|["']$/g, '');
      if (Array.isArray(meta[currentListKey])) {
        meta[currentListKey].push(val);
      }
      continue;
    }

    currentListKey = null;
    const i1 = raw.indexOf(':');
    const i2 = raw.indexOf('：');
    const idx = i1 >= 0 && i2 >= 0 ? Math.min(i1, i2) : Math.max(i1, i2);
    if (idx <= 0) continue;

    const key = raw.slice(0, idx).trim();
    const valRaw = raw.slice(idx + 1).trim();

    if (!valRaw) {
      meta[key] = [];
      currentListKey = key;
      continue;
    }

    if (valRaw.startsWith('[') && valRaw.endsWith(']')) {
      const inner = valRaw.slice(1, -1).trim();
      meta[key] = inner
        ? inner
            .split(/[,，]/)
            .map((x) => x.trim().replace(/^["']|["']$/g, ''))
            .filter(Boolean)
        : [];
      continue;
    }

    meta[key] = valRaw.replace(/^["']|["']$/g, '');
  }

  return {
    meta,
    body: lines.slice(endIdx + 1).join('\n').replace(/^\n+/, ''),
  };
}

/**
 * 砍掉 `## 开局` 及其以下内容，确保静态喂料不泄露开局表或英文【人物TAG】。
 */
export function cutOpening(text: string): string {
  return String(text || '').split(OPENING_SPLIT_RE)[0]?.trimEnd() ?? '';
}

/**
 * 拆分两半结构：静态上半 + `## 开局` 下半。
 */
export function splitTwoHalves(body: string): { staticBody: string; openingBlock: string } {
  const m = OPENING_SPLIT_RE.exec(body || '');
  if (!m || m.index === undefined) {
    return { staticBody: (body || '').trim(), openingBlock: '' };
  }
  return {
    staticBody: body.slice(0, m.index).trim(),
    openingBlock: body.slice(m.index + m[0].length).trim(),
  };
}

/**
 * 开场白拆三段：frontmatter、说明段（可选 `---` 前）、开场正文（已切掉 `## 开局` 以下）。
 */
export function openingParts(rawText: string): {
  meta: Record<string, any>;
  note: string;
  body: string;
  openingBlock: string;
} {
  const { meta, body: rest } = splitFront(rawText);
  const { staticBody, openingBlock } = splitTwoHalves(rest);
  const cut = staticBody.indexOf('\n---');
  if (cut === -1) {
    return { meta, note: '', body: staticBody.trim(), openingBlock };
  }
  return {
    meta,
    note: staticBody.slice(0, cut).trim(),
    body: staticBody.slice(cut + 4).trim(),
    openingBlock,
  };
}

export function isTruthyMeta(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  return ['true', 'yes', '1', '是', '开'].includes(String(v ?? '').trim().toLowerCase());
}

/**
 * 单向 `{{user}}` 替换（世界书 → 存档 / 喂料）。
 */
export function subUser(text: string, userRole: string): string {
  const name = String(userRole || '').trim();
  if (!name) return text;
  if (/\{\{\s*user\s*\}\}/i.test(name)) {
    throw new NarramemError('INVALID_INPUT', '角色名中严禁包含 {{user}} 占位符', 400);
  }
  return String(text || '').replace(/\{\{\s*user\s*\}\}/gi, name);
}

/**
 * 解析人名列表（兼容数组、顿号、逗号、空格分隔，去空去重）。
 */
export function namesIn(raw: unknown): string[] {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw.map(String) : String(raw).split(/[、,，/｜|]+/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    const s = item.trim();
    if (!s || ['无', '-', '—', 'none', 'None'].includes(s)) continue;
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}
