import { getActiveSchema } from './condition.js';
import { getViewers } from './tree-ops.js';
import type { VarField, VarSchema, VarState } from './types.js';

function formatScalar(field: VarField, val: unknown): string {
  if (field.type === '开关') return val ? '开' : '关';
  if (field.type === '名单') return Array.isArray(val) && val.length ? val.join('、') : '（空）';
  const s = val === null || val === undefined || val === '' ? '（空）' : String(val);
  return field.unit && s !== '（空）' ? `${s}${field.unit}` : s;
}

function shouldExpandDetail(field: VarField, key: string, item: unknown, presentSet: Set<string>): boolean {
  if (!field.detailRule) return true;
  if (field.detailRule === '在场') return presentSet.has(key);
  const eq = field.detailRule.indexOf('=');
  if (eq > 0 && item && typeof item === 'object') {
    const k = field.detailRule.slice(0, eq).trim();
    const v = field.detailRule.slice(eq + 1).trim();
    return String((item as Record<string, unknown>)[k] ?? '') === v;
  }
  return true;
}

function formatRecordInline(item: Record<string, unknown>, fields: VarField[], onlyNames?: string[]): string {
  const allow = onlyNames && onlyNames.length > 0 ? new Set(onlyNames) : null;
  const parts: string[] = [];
  for (const child of fields) {
    if (allow && !allow.has(child.name)) continue;
    const v = item[child.name];
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    parts.push(`${child.name}=${formatScalar(child, v)}`);
  }
  return parts.join(' ');
}

function collectChildHints(field: VarField): string[] {
  const children =
    field.type === '记录'
      ? field.children
      : field.element?.type === '记录'
        ? field.element.children
        : field.tableFields;
  const out: string[] = [];
  for (const c of children) {
    const h: string[] = [];
    if (c.min !== null || c.max !== null) h.push(`${c.min ?? ''}~${c.max ?? ''}`);
    if (c.enumValues.length > 0) h.push(`仅允许取值：${c.enumValues.join('|')}`);
    if (h.length > 0) out.push(`${c.name}(${h.join('，')})`);
  }
  return out;
}

function renderFieldValue(
  field: VarField,
  val: unknown,
  presentSet: Set<string>,
  forScribe: boolean,
  indent = '',
): string[] {
  if (field.type === '记录') {
    const rec = (val && typeof val === 'object' ? val : {}) as Record<string, unknown>;
    const summary = formatRecordInline(rec, field.children);
    return [`${indent}${field.name}：${summary || '（空）'}`];
  }
  if (field.type === '册') {
    const map = (val && typeof val === 'object' ? val : {}) as Record<string, unknown>;
    const entries = Object.entries(map);
    if (entries.length === 0) return [`${indent}${field.name}：（空）`];
    const lines = [`${indent}${field.name}（共 ${entries.length} 条）：`];
    const elem = field.element;
    for (const [k, item] of entries) {
      if (elem?.type === '记录' && item && typeof item === 'object') {
        const full = forScribe || shouldExpandDetail(field, k, item, presentSet);
        const text = formatRecordInline(
          item as Record<string, unknown>,
          elem.children,
          full ? undefined : field.summaryFields,
        );
        lines.push(`${indent}  - ${k}：${text || '（空）'}`);
      } else {
        lines.push(`${indent}  - ${k}：${elem ? formatScalar(elem, item) : String(item)}`);
      }
    }
    return lines;
  }
  if (field.type === '列表' || field.type === '表格') {
    const arr = Array.isArray(val) ? val : [];
    if (arr.length === 0) return [`${indent}${field.name}：（空）`];
    const lines = [`${indent}${field.name}（共 ${arr.length} 条）：`];
    const children = field.type === '表格' ? field.tableFields : field.element?.children ?? [];
    arr.forEach((item, idx) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        const label = rec['名'] ? String(rec['名']) : `#${idx + 1}`;
        const text = formatRecordInline(rec, children);
        lines.push(`${indent}  - ${label}${text ? `（${text}）` : ''}`);
      } else {
        lines.push(`${indent}  - #${idx + 1} ${String(item)}`);
      }
    });
    return lines;
  }
  return [`${indent}${field.name}：${formatScalar(field, val)}`];
}

/**
 * 写手视角渲染：分离「可见变量」与「暗账（玩家不可见，AI 可见）」，过滤隐藏项并按 `详`/`摘要` 折叠。
 */
export function renderVarsForWriter(
  schema: VarSchema,
  state: VarState,
  present: string[] = [],
): { visibleText: string; secretText: string } {
  const active = getActiveSchema(schema, state);
  const presentSet = new Set(present);
  const visibleLines: string[] = [];
  const secretLines: string[] = [];

  for (const g of active.groups) {
    const gVis: string[] = [];
    const gSec: string[] = [];
    for (const f of g.fields) {
      const viewers = getViewers(f);
      if (!viewers.has('写手')) continue;
      const lines = renderFieldValue(f, state[f.name], presentSet, false);
      if (f.style === '暗') gSec.push(...lines);
      else gVis.push(...lines);
    }
    if (gVis.length > 0) {
      visibleLines.push(`【${g.name}】`, ...gVis);
    }
    if (gSec.length > 0) {
      secretLines.push(`【${g.name}】`, ...gSec);
    }
  }

  return {
    visibleText: visibleLines.join('\n'),
    secretText: secretLines.join('\n'),
  };
}

/**
 * 叙忆视角渲染：包含当前值 + 可写约束（范围/枚举/只读） + `## 怎么变` 契约 + 可选长名单目录。
 */
export function renderVarsForScribe(
  schema: VarSchema,
  state: VarState,
  present: string[] = [],
  catalogs: Record<string, string> = {},
): string {
  const active = getActiveSchema(schema, state);
  const presentSet = new Set(present);
  const out: string[] = ['### 当前变量值与可写规范'];

  for (const g of active.groups) {
    const lines: string[] = [];
    for (const f of g.fields) {
      const viewers = getViewers(f);
      if (!viewers.has('叙忆')) continue;
      const rendered = renderFieldValue(f, state[f.name], presentSet, true);
      const hints: string[] = [];
      if (f.readonly) hints.push('只读，禁止修改');
      if (f.min !== null || f.max !== null) hints.push(`范围 ${f.min ?? ''}~${f.max ?? ''}`);
      if (f.enumValues.length > 0) hints.push(`仅允许取值：${f.enumValues.join('|')}`);
      if (f.maxItems > 0) hints.push(`最多 ${f.maxItems} 条`);
      const childHints = collectChildHints(f);
      if (childHints.length > 0) hints.push(`子字段约束：${childHints.join('；')}`);
      if (hints.length > 0 && rendered.length > 0) {
        rendered[0] += `（${hints.join('；')}）`;
      }
      lines.push(...rendered);
    }
    if (lines.length > 0) {
      out.push(`## ${g.name}`, ...lines);
    }
  }

  const ruleEntries = Object.entries(schema.rules);
  if (ruleEntries.length > 0) {
    out.push('', '### 变量怎么变（严格遵守）');
    for (const [k, v] of ruleEntries) {
      if (k.startsWith('_组_')) {
        out.push(`**${k.slice(3)}**`);
      } else if (v.trim()) {
        out.push(`- ${k}：${v.trim()}`);
      }
    }
  }

  for (const [name, content] of Object.entries(catalogs)) {
    if (content.trim()) {
      out.push('', `### 目录：${name}`, content.trim());
    }
  }

  return out.join('\n');
}
