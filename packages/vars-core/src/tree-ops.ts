import { defaultValueOf, makeScalarField, parseBool } from './decl-parser.js';
import {
  VIEWER_ROLES,
  type SceneMeta,
  type VarField,
  type VarSchema,
  type VarState,
  type ViewerRole,
} from './types.js';

export function getViewers(field: VarField): Set<ViewerRole> {
  if (field.viewers.length > 0) return new Set(field.viewers);
  if (field.style === '隐藏') return new Set<ViewerRole>(['面板']);
  if (field.style === '暗') return new Set<ViewerRole>(['写手', '叙忆']);
  return new Set<ViewerRole>(VIEWER_ROLES);
}

export function splitPath(pathStr: string): string[] {
  return String(pathStr || '')
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function clampNumber(field: Pick<VarField, 'min' | 'max' | 'defaultValue'>, raw: unknown): number {
  let v = Number(raw);
  if (Number.isNaN(v)) {
    return typeof field.defaultValue === 'number' ? field.defaultValue : 0;
  }
  if (field.min !== null && field.min !== undefined) v = Math.max(v, field.min);
  if (field.max !== null && field.max !== undefined) v = Math.min(v, field.max);
  return Number.isInteger(v) ? v : Number(v.toFixed(2));
}

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isNaN(n) ? 0 : n;
}

function roundNum(n: number): number {
  return Number.isInteger(n) ? n : Number(n.toFixed(2));
}

/**
 * 顺着路径取值（支持 * 通配、列表 #N 1-based 索引、带「名」字段的对象按名查找）。
 */
export function walkPath(root: unknown, segments: string[]): unknown[] {
  let current: unknown[] = [root];
  for (const seg of segments) {
    const next: unknown[] = [];
    for (const v of current) {
      if (Array.isArray(v)) {
        if (seg === '*') {
          next.push(...v);
        } else if (seg.startsWith('#') && /^\d+$/.test(seg.slice(1))) {
          const idx = Number.parseInt(seg.slice(1), 10) - 1;
          if (idx >= 0 && idx < v.length) next.push(v[idx]);
        } else {
          for (const item of v) {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
              if (String((item as Record<string, unknown>)['名'] ?? '') === seg) {
                next.push(item);
              }
            }
          }
        }
      } else if (v && typeof v === 'object') {
        const rec = v as Record<string, unknown>;
        if (seg === '*') {
          next.push(...Object.values(rec));
        } else if (seg in rec) {
          next.push(rec[seg]);
        }
      }
    }
    current = next;
  }
  return current;
}

/**
 * 读时派生计算：
 * - `花名册 个数` / `表 行数`
 * - `花名册.*.好感 求和 / 最大 / 最小 / 平均`（支持 `表.字段 求和` 自动补 `*`）
 * - `A + B - C * D / E`（严格左到右，与原新酒馆一致）
 * - 纯路径引用
 */
export function computeFormula(formula: string, scope: Record<string, unknown>): unknown {
  const expr = String(formula || '').trim();
  if (!expr) return null;

  for (const suffix of [' 个数', ' 行数']) {
    if (expr.endsWith(suffix)) {
      const vals = walkPath(scope, splitPath(expr.slice(0, -suffix.length)));
      const target = vals.length === 1 ? vals[0] : vals;
      if (Array.isArray(target)) return target.length;
      if (target && typeof target === 'object') return Object.keys(target).length;
      return 0;
    }
  }

  const aggs: Array<[string, (nums: number[]) => number]> = [
    [' 求和', (a) => a.reduce((s, x) => s + x, 0)],
    [' 最大', (a) => Math.max(...a)],
    [' 最小', (a) => Math.min(...a)],
    [' 平均', (a) => a.reduce((s, x) => s + x, 0) / a.length],
  ];
  for (const [suffix, fn] of aggs) {
    if (expr.endsWith(suffix)) {
      let segs = splitPath(expr.slice(0, -suffix.length));
      if (!segs.includes('*') && segs.length >= 2) {
        segs = [...segs.slice(0, -1), '*', segs[segs.length - 1]!];
      }
      const nums = walkPath(scope, segs)
        .filter((x) => x !== null && x !== undefined && typeof x !== 'object')
        .map(toNum);
      return nums.length > 0 ? roundNum(fn(nums)) : 0;
    }
  }

  const tokens = expr.split(/\s+/);
  if (
    tokens.length >= 3 &&
    tokens.length % 2 === 1 &&
    tokens.every((t, idx) => idx % 2 === 0 || ['+', '-', '*', '/'].includes(t))
  ) {
    const resolveNum = (tok: string): number | null => {
      if (/^-?\d+(?:\.\d+)?$/.test(tok)) return Number(tok);
      const vals = walkPath(scope, splitPath(tok));
      return vals.length === 1 ? toNum(vals[0]) : null;
    };
    let acc = resolveNum(tokens[0]!);
    if (acc === null) return null;
    for (let i = 1; i < tokens.length; i += 2) {
      const op = tokens[i]!;
      const b = resolveNum(tokens[i + 1]!);
      if (b === null) return null;
      if (op === '+') acc += b;
      else if (op === '-') acc -= b;
      else if (op === '*') acc *= b;
      else if (op === '/' && b !== 0) acc /= b;
    }
    return roundNum(acc);
  }

  const vals = walkPath(scope, splitPath(expr));
  return vals.length === 1 ? vals[0] : null;
}

export function normalizeFieldValue(field: VarField, raw: unknown): unknown {
  if (field.type === '记录') {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const out: Record<string, unknown> = {};
    for (const child of field.children) {
      if (child.formula) continue;
      out[child.name] = child.name in src ? normalizeFieldValue(child, src[child.name]) : defaultValueOf(child);
    }
    for (const child of field.children) {
      if (child.formula) {
        const res = computeFormula(child.formula, out);
        out[child.name] = res ?? defaultValueOf(child);
      }
    }
    return out;
  }
  if (field.type === '列表') {
    const elem = field.element ?? makeScalarField('文字');
    return Array.isArray(raw) ? raw.map((x) => normalizeFieldValue(elem, x)) : [];
  }
  if (field.type === '册') {
    const elem = field.element ?? makeScalarField('文字');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      out[String(k)] = normalizeFieldValue(elem, v);
    }
    return out;
  }
  if (field.type === '数字') {
    return raw === null || raw === undefined ? defaultValueOf(field) : clampNumber(field, raw);
  }
  if (field.type === '开关') {
    return raw === null || raw === undefined ? defaultValueOf(field) : parseBool(raw);
  }
  if (field.type === '名单') {
    if (raw === null || raw === undefined) return defaultValueOf(field);
    return Array.isArray(raw) ? raw.map((x) => String(x)) : [String(raw)];
  }
  if (field.type === '表格') {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && !Array.isArray(r)))
      .map((r) => ({ ...r }));
  }
  return raw === null || raw === undefined ? defaultValueOf(field) : typeof raw === 'string' ? raw : String(raw);
}

function readFromScene(fromScene: string, scene?: SceneMeta): unknown {
  if (!scene) return undefined;
  const key = fromScene.replace(/^场景\./, '');
  if (key === '月日' && typeof scene.date === 'string') {
    const m = /(\d{1,2})[-/.月](\d{1,2})/.exec(scene.date);
    return m ? `${Number(m[1])}月${Number(m[2])}日` : '';
  }
  return scene[key];
}

/**
 * 全量规整变量状态：
 * 1. 按声明形状规整所有持久化字段（不丢弃值域外旧词）；
 * 2. 注入 `来自 场景.*` 只读字段；
 * 3. 计算顶层与嵌套派生公式 `算`。
 */
export function normalizeVars(schema: VarSchema, rawData: unknown, scene?: SceneMeta): VarState {
  const src =
    rawData && typeof rawData === 'object' && !Array.isArray(rawData)
      ? (rawData as Record<string, unknown>)
      : {};
  const out: VarState = {};

  for (const field of Object.values(schema.fieldMap)) {
    if (field.formula) continue;
    if (field.fromScene) {
      const injected = readFromScene(field.fromScene, scene);
      out[field.name] =
        injected !== undefined ? normalizeFieldValue(field, injected) : defaultValueOf(field);
      continue;
    }
    out[field.name] =
      field.name in src ? normalizeFieldValue(field, src[field.name]) : defaultValueOf(field);
  }

  for (const field of Object.values(schema.fieldMap)) {
    if (field.formula) {
      const computed = computeFormula(field.formula, out);
      out[field.name] = computed !== null && computed !== undefined ? computed : defaultValueOf(field);
    }
  }

  return out;
}

/**
 * 落盘前剥离派生 `算` 字段和 `来自 场景.*` 字段，保证 `变量.json` 干净。
 */
export function stripDerivedForSave(schema: VarSchema, state: VarState): VarState {
  const out: VarState = {};
  for (const field of Object.values(schema.fieldMap)) {
    if (field.formula || field.fromScene) continue;
    if (field.name in state) {
      out[field.name] = structuredClone(state[field.name]);
    }
  }
  return out;
}

export function tableAsRecordField(field: VarField): VarField {
  const children: VarField[] = [
    makeScalarField('文字', { name: '名', rawName: '名', readonly: true }),
    ...field.tableFields,
  ];
  return makeScalarField('记录', { name: field.rowLabel || '', children });
}
