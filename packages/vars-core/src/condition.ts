import { parseBool } from './decl-parser.js';
import { splitPath, walkPath } from './tree-ops.js';
import type { VarGroup, VarSchema, VarState } from './types.js';

export interface EvalConditionResult {
  ok: boolean;
  errors: string[];
}

function isTruthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
}

function compareOne(val: unknown, op: string, target: string): boolean {
  if (op === '是') {
    if (typeof val === 'boolean') return val === parseBool(target);
    return String(val ?? '') === target;
  }
  if (op === '不是') {
    if (typeof val === 'boolean') return val !== parseBool(target);
    return String(val ?? '') !== target;
  }
  if (op === '有') {
    if (Array.isArray(val)) return val.map(String).includes(target);
    if (val && typeof val === 'object') return target in (val as Record<string, unknown>);
    return String(val ?? '').includes(target);
  }
  if (op === '没有') {
    if (Array.isArray(val)) return !val.map(String).includes(target);
    if (val && typeof val === 'object') return !(target in (val as Record<string, unknown>));
    return !String(val ?? '').includes(target);
  }
  const leftNum = Number(val);
  const rightNum = Number(target);
  if (Number.isNaN(leftNum) || Number.isNaN(rightNum)) return false;
  if (op === '>=') return leftNum >= rightNum;
  if (op === '<=') return leftNum <= rightNum;
  if (op === '>') return leftNum > rightNum;
  if (op === '<') return leftNum < rightNum;
  return false;
}

function evalSingleClause(
  clause: string,
  state: VarState,
  unknownAsTrue: boolean,
): { ok: boolean; error?: string } {
  const s = clause.trim();
  if (!s) return { ok: true };

  // 匹配：`路径 运算符 目标值`
  const m = /^(\S+)\s+(不是|没有|>=|<=|是|有|>|<)\s+(.+)$/.exec(s);
  if (!m) {
    // 单路径真值判断（如 `雨夜锁` 或 `!雨夜锁`）
    const negate = s.startsWith('!') || s.startsWith('非 ');
    const pathExpr = negate ? s.replace(/^(!|非\s+)/, '').trim() : s;
    const segs = splitPath(pathExpr);
    if (segs.length === 0 || !(segs[0]! in state)) {
      return { ok: unknownAsTrue, error: `未知变量路径：${pathExpr}` };
    }
    const vals = walkPath(state, segs);
    if (vals.length === 0) return { ok: negate };
    const hit = negate ? vals.every((v) => !isTruthy(v)) : vals.some(isTruthy);
    return { ok: hit };
  }

  const [, pathExpr, op, rawTarget] = m;
  const segs = splitPath(pathExpr!);
  if (segs.length === 0 || !(segs[0]! in state)) {
    return { ok: unknownAsTrue, error: `未知变量路径：${pathExpr}` };
  }

  const target = rawTarget!.trim();
  const vals = walkPath(state, segs);
  const isNegOp = op === '不是' || op === '没有';
  if (vals.length === 0) {
    return { ok: isNegOp };
  }
  // 通配符语义：肯定类 ANY，否定类 ALL
  const ok = isNegOp
    ? vals.every((v) => compareOne(v, op!, target))
    : vals.some((v) => compareOne(v, op!, target));
  return { ok };
}

/**
 * 变量条件求值（列表多条件 AND）。
 * `unknownAsTrue` 默认为 true（用于世界书条目 `当:`：未知变量宁可多装，绝不静默丢失；体检阶段可读 `errors` 报错）。
 */
export function evalCondition(
  when: string | string[] | undefined,
  state: VarState,
  opts: { unknownAsTrue?: boolean } = {},
): EvalConditionResult {
  const unknownAsTrue = opts.unknownAsTrue ?? true;
  if (!when) return { ok: true, errors: [] };
  const clauses = (Array.isArray(when) ? when : [when]).map((x) => String(x || '').trim()).filter(Boolean);
  if (clauses.length === 0) return { ok: true, errors: [] };

  const errors: string[] = [];
  for (const clause of clauses) {
    const r = evalSingleClause(clause, state, unknownAsTrue);
    if (r.error) errors.push(r.error);
    if (!r.ok) return { ok: false, errors };
  }
  return { ok: true, errors };
}

/**
 * 过滤当前激活的分组（`## 组名 当:` 成立的组）。
 */
export function getActiveSchema(schema: VarSchema, state: VarState): VarSchema {
  const activeGroups: VarGroup[] = [];
  const fieldMap: Record<string, VarGroup['fields'][number]> = {};
  for (const g of schema.groups) {
    if (g.when.length > 0 && !evalCondition(g.when, state, { unknownAsTrue: false }).ok) {
      continue;
    }
    activeGroups.push(g);
    for (const f of g.fields) {
      fieldMap[f.name] = f;
    }
  }
  return {
    groups: activeGroups,
    rules: schema.rules,
    panels: schema.panels,
    fieldMap,
  };
}
