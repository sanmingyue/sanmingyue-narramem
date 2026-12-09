/**
 * 1:1 移植新酒馆 `储存/叙忆落盘.py` 容错块与字段解析器：
 * - 允许前缀 markdown 标题/列表/加粗（如 ### 【时间线】 / **【角色·林晚】**）
 * - 允许同行紧跟「无」或冒号内容（如 【性爱现场】无）
 * - 6 组合法字段白名单防止 `各人：` 下的 `林晚：...` 子项被当顶级键吞掉
 */

export const BLOCK_RE =
  /^[ \t]*(?:#{1,6}[ \t]+|[-*•][ \t]+)?(?:\*{1,2})?【([^】\n]+?)】(?:\*{1,2})?[ \t]*(?:[：:][ \t]*)?(.*)$/gm;

export const FIELD_RE =
  /^\s{0,6}(?:[-*•]\s+)?(?:\*{1,2})?([^\s：:【】*]{1,10})(?:\*{1,2})?[：:]\s*(.*)$/;

export const XML_PERSONA_RE = /<[^>\s]+_[^>\s]+>/;

export const TIMELINE_FIELDS: ReadonlySet<string> = new Set([
  '时间', '地点', '在场', '参与', '事件', '因', '果',
]);

export const SCENE_FIELDS: ReadonlySet<string> = new Set([
  '时间', '地点', '在场', '现在', '各人',
]);

export const BED_SCENE_FIELDS: ReadonlySet<string> = new Set([
  '阶段', '衣物', '姿势', '插入', '高潮', '体液', '身体',
]);

export const PERSON_FIELDS: ReadonlySet<string> = new Set([
  '身份', '长相', '说话', '在意', '身体',
  '此刻', '当前', '对他', '放不下', '已经答过', '这轮怎么表达',
  '关系网', '记忆速查', '记忆连', '记忆详细',
]);

export const BED_FIELDS: ReadonlySet<string> = new Set([
  '部位', '玩法', '样子', '详细',
]);

export const COMPACT_FIELDS: ReadonlySet<string> = new Set([
  '轮次', '时间', '地点', '在场', '参与', '事件', '因', '果',
]);

const BLANK_WORDS = new Set(['无', '—', '-', '没有', '空', 'none', 'None', 'null']);

export function isBlankValue(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  const s = String(v).trim();
  return !s || BLANK_WORDS.has(s);
}

/**
 * 按【块名】切开，同名块按出现顺序留成数组。
 */
export function parseBlocks(text: string): Record<string, string[]> {
  const src = String(text || '');
  const matches = [...src.matchAll(BLOCK_RE)];
  const out: Record<string, string[]> = {};

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const start = m.index ?? 0;
    const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? src.length) : src.length;
    const key = (m[1] || '').trim();
    const inline = (m[2] || '').trim();
    const rest = src.slice(start + m[0].length, end).trim();
    const body = inline ? (rest ? `${inline}\n${rest}` : inline).trim() : rest;
    if (!out[key]) out[key] = [];
    out[key]!.push(body);
  }
  return out;
}

/**
 * 解析 `字段：值` 行，支持白名单防多行子项吞键。
 */
export function parseFields(body: string, whitelist?: ReadonlySet<string>): Record<string, string> {
  const out: Record<string, string> = {};
  let curKey: string | null = null;

  for (const rawLine of String(body || '').split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const m = FIELD_RE.exec(rawLine);
    const key = m ? m[1]!.trim() : '';
    if (m && (!whitelist || whitelist.has(key)) && !(key in out)) {
      curKey = key;
      out[curKey] = (m[2] || '').trim();
    } else if (curKey) {
      out[curKey] = `${out[curKey]}\n${rawLine.trim()}`.trim();
    }
  }
  return out;
}

/**
 * 并发分片防互盖过滤器（1:1 移植 `_只留块`）：
 * 仅保留当前分工允许交出的块（`角色·` 等按前缀匹配），并剔除 `deny` 中的越界块。
 */
export function keepOnlyBlocks(text: string, allow: readonly string[], deny: readonly string[] = []): string {
  const src = String(text || '');
  const matches = [...src.matchAll(BLOCK_RE)];
  const matchRule = (name: string, rules: readonly string[]) =>
    rules.some((k) => name === k || (k.endsWith('·') && name.startsWith(k)));

  const kept: string[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const start = m.index ?? 0;
    const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? src.length) : src.length;
    const name = (m[1] || '').trim();
    if (matchRule(name, allow) && !matchRule(name, deny)) {
      kept.push(src.slice(start, end).trimEnd());
    }
  }
  return kept.join('\n\n');
}

export function getSection(text: string, headingName: string): string {
  const escaped = headingName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^##\\s+${escaped}\\s*$`, 'm');
  const m = re.exec(text || '');
  if (!m || m.index === undefined) return '';
  const rest = text.slice(m.index + m[0].length);
  const nxt = /^##\s+/m.exec(rest);
  return (nxt && nxt.index !== undefined ? rest.slice(0, nxt.index) : rest).trim();
}

export function setSection(text: string, headingName: string, body: string): string {
  const src = String(text || '');
  const block = `## ${headingName}\n\n${body.trim()}\n`;
  const escaped = headingName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^##\\s+${escaped}\\s*$`, 'm');
  const m = re.exec(src);
  if (!m || m.index === undefined) {
    return src.trim() ? `${src.trimEnd()}\n\n${block}` : block;
  }
  const rest = src.slice(m.index + m[0].length);
  const nxt = /^##\s+/m.exec(rest);
  const tail = nxt && nxt.index !== undefined ? rest.slice(nxt.index) : '';
  return src.slice(0, m.index) + block + (tail ? `\n${tail}` : '');
}
