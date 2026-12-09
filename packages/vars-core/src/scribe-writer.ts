import { getActiveSchema } from './condition.js';
import { defaultValueOf, parseBool } from './decl-parser.js';
import { clampNumber, normalizeFieldValue, normalizeVars, splitPath } from './tree-ops.js';
import type { SceneMeta, VarChange, VarField, VarSchema, VarState } from './types.js';

export interface ScribeApplyResult {
  nextState: VarState;
  changes: VarChange[];
  warnings: string[];
}

function isAllowedEnum(field: VarField, val: string): boolean {
  if (field.enumValues.length === 0) return true;
  if (field.enumValues.includes(val)) return true;
  // 默认值永远视为合法值域
  return String(field.defaultValue ?? '') === val;
}

function parseKvTokens(str: string): Record<string, string> {
  const out: Record<string, string> = {};
  // 支持 `好感=30` `好感+=5` `关系=恋人` `此刻=坐在窗边`
  const tokens = str.trim().split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    const m = /^([^=+\-：:]+?)(\+=|-=|=)(.*)$/.exec(tok);
    if (m) {
      const k = m[1]!.trim();
      const op = m[2]!;
      const v = m[3]!.trim();
      out[k] = op === '=' ? v : `${op[0]}${v}`;
    }
  }
  return out;
}

function applyScalarValue(
  field: VarField,
  current: unknown,
  rawVal: string,
  allowReadonly: boolean,
  warnings: string[],
  pathLabel: string,
): { changed: boolean; value: unknown } {
  if (field.readonly && !allowReadonly) {
    warnings.push(`「${pathLabel}」为只读变量，已拦截叙忆修改`);
    return { changed: false, value: current };
  }
  const v = rawVal.trim();
  if (field.type === '数字') {
    const curNum = typeof current === 'number' ? current : Number(current) || 0;
    let nextNum: number;
    if (/^[+-]\d+(?:\.\d+)?$/.test(v)) {
      nextNum = curNum + Number(v);
    } else {
      const parsed = Number(v);
      if (Number.isNaN(parsed)) {
        warnings.push(`「${pathLabel}」数字解析失败：${v}`);
        return { changed: false, value: current };
      }
      nextNum = parsed;
    }
    const clamped = clampNumber(field, nextNum);
    return { changed: clamped !== curNum, value: clamped };
  }

  if (field.type === '开关') {
    const b = parseBool(v);
    return { changed: b !== Boolean(current), value: b };
  }

  if (field.type === '名单') {
    const list = Array.isArray(current) ? [...current.map(String)] : [];
    if (v === '清空' || v === '无' || v === '[]') {
      return { changed: list.length > 0, value: [] };
    }
    if (v.startsWith('+')) {
      const items = v.slice(1).split(/[、,，]/).map((x) => x.trim()).filter(Boolean);
      let changed = false;
      for (const it of items) {
        if (!list.includes(it)) {
          list.push(it);
          changed = true;
        }
      }
      return { changed, value: list };
    }
    if (v.startsWith('-')) {
      const items = new Set(v.slice(1).split(/[、,，]/).map((x) => x.trim()).filter(Boolean));
      const next = list.filter((x) => !items.has(x));
      return { changed: next.length !== list.length, value: next };
    }
    const next = v.split(/[、,，]/).map((x) => x.trim()).filter(Boolean);
    return { changed: JSON.stringify(next) !== JSON.stringify(list), value: next };
  }

  // 文字 / 引用
  if (!isAllowedEnum(field, v)) {
    warnings.push(`「${pathLabel}」取值「${v}」不在允许值域(${field.enumValues.join('|')})内，已拦截`);
    return { changed: false, value: current };
  }
  return { changed: v !== String(current ?? ''), value: v };
}

function patchRecordObject(
  recField: VarField,
  target: Record<string, unknown>,
  kv: Record<string, string>,
  allowReadonly: boolean,
  warnings: string[],
  basePath: string,
): boolean {
  let anyChanged = false;
  const childMap = new Map(recField.children.map((c) => [c.name, c]));
  for (const [k, rawV] of Object.entries(kv)) {
    const child = childMap.get(k);
    if (!child) continue;
    const res = applyScalarValue(child, target[k], rawV, allowReadonly, warnings, `${basePath}.${k}`);
    if (res.changed) {
      target[k] = res.value;
      anyChanged = true;
    }
  }
  return anyChanged;
}

function splitColonLine(line: string): [string, string] | null {
  const s = line.trim().replace(/^[-*•]\s+/, '');
  if (!s) return null;
  const i1 = s.indexOf('：');
  const i2 = s.indexOf(':');
  const idx = i1 >= 0 && i2 >= 0 ? Math.min(i1, i2) : Math.max(i1, i2);
  if (idx <= 0) return null;
  return [s.slice(0, idx).trim(), s.slice(idx + 1).trim()];
}

function applyOneLine(
  activeSchema: VarSchema,
  fullSchema: VarSchema,
  state: VarState,
  rawLine: string,
  changes: VarChange[],
  warnings: string[],
  deferredInactive: string[],
): void {
  const pair = splitColonLine(rawLine);
  if (!pair) return;
  const [leftPath, rightVal] = pair;
  const segs = splitPath(leftPath);
  if (segs.length === 0) return;

  const rootName = segs[0]!;
  const rootField = activeSchema.fieldMap[rootName];
  if (!rootField) {
    // 若在总声明里存在但当前条件分组未激活，暂存待二次重试
    if (rootName in fullSchema.fieldMap) {
      deferredInactive.push(rawLine);
    } else {
      warnings.push(`未知变量「${rootName}」，已忽略`);
    }
    return;
  }

  // 1. 标量直写（单段路径）
  if (segs.length === 1 && !['记录', '列表', '册', '表格'].includes(rootField.type)) {
    const before = structuredClone(state[rootName]);
    const res = applyScalarValue(rootField, before, rightVal, false, warnings, rootName);
    if (res.changed) {
      state[rootName] = res.value;
      changes.push({ path: rootName, before, after: structuredClone(res.value) });
    }
    return;
  }

  // 2. 记录直写（单段路径 `她: 好感+=5 关系=恋人` 或 `清空`）
  if (segs.length === 1 && rootField.type === '记录') {
    const before = structuredClone(state[rootName]);
    if (rightVal === '清空' || rightVal === '{}') {
      const def = defaultValueOf(rootField);
      state[rootName] = def;
      changes.push({ path: rootName, before, after: structuredClone(def) });
      return;
    }
    const rec = { ...((state[rootName] as Record<string, unknown>) || {}) };
    if (patchRecordObject(rootField, rec, parseKvTokens(rightVal), false, warnings, rootName)) {
      state[rootName] = rec;
      changes.push({ path: rootName, before, after: structuredClone(rec) });
    }
    return;
  }

  // 3. 册单段写法：`花名册: +林晚 好感=30` / `花名册: -林晚` / `花名册: 清空`
  if (segs.length === 1 && rootField.type === '册') {
    const map = { ...((state[rootName] as Record<string, unknown>) || {}) };
    if (rightVal === '清空' || rightVal === '{}') {
      state[rootName] = {};
      changes.push({ path: rootName, before: map, after: {} });
      return;
    }
    if (rightVal.startsWith('-')) {
      const key = rightVal.slice(1).trim();
      if (key in map) {
        const before = structuredClone(map[key]);
        delete map[key];
        state[rootName] = map;
        changes.push({ path: `${rootName}.${key}`, before, after: undefined });
      }
      return;
    }
    const cleaned = rightVal.startsWith('+') ? rightVal.slice(1).trim() : rightVal;
    const [key, ...rest] = cleaned.split(/\s+/);
    if (!key) return;
    const isNew = !(key in map);
    if (isNew && rootField.maxItems > 0 && Object.keys(map).length >= rootField.maxItems) {
      warnings.push(`「${rootName}」已达上限 ${rootField.maxItems} 条，无法新增「${key}」`);
      return;
    }
    const elem = rootField.element!;
    const before = structuredClone(map[key]);
    if (elem.type === '记录') {
      const rec = isNew ? (defaultValueOf(elem) as Record<string, unknown>) : { ...(map[key] as Record<string, unknown>) };
      const kv = parseKvTokens(rest.join(' '));
      const patched = patchRecordObject(elem, rec, kv, false, warnings, `${rootName}.${key}`);
      if (isNew || patched) {
        map[key] = rec;
        state[rootName] = map;
        changes.push({ path: `${rootName}.${key}`, before, after: structuredClone(rec) });
      }
    } else {
      const valStr = rest.join(' ');
      const res = applyScalarValue(elem, map[key] ?? defaultValueOf(elem), valStr, false, warnings, `${rootName}.${key}`);
      if (isNew || res.changed) {
        map[key] = res.value;
        state[rootName] = map;
        changes.push({ path: `${rootName}.${key}`, before, after: res.value });
      }
    }
    return;
  }

  // 4. 列表单段写法：`背包: + 绷带 数量=2` / `背包: -#2` / `背包: -绷带`
  if (segs.length === 1 && (rootField.type === '列表' || rootField.type === '表格')) {
    const arr = Array.isArray(state[rootName]) ? [...(state[rootName] as unknown[])] : [];
    if (rightVal === '清空' || rightVal === '[]') {
      state[rootName] = [];
      changes.push({ path: rootName, before: arr, after: [] });
      return;
    }
    if (rightVal.startsWith('-')) {
      const target = rightVal.slice(1).trim();
      if (target.startsWith('#') && /^\d+$/.test(target.slice(1))) {
        const idx = Number.parseInt(target.slice(1), 10) - 1;
        if (idx >= 0 && idx < arr.length) {
          const removed = arr.splice(idx, 1)[0];
          state[rootName] = arr;
          changes.push({ path: `${rootName}.${target}`, before: removed, after: undefined });
        }
      } else {
        const idx = arr.findIndex((x) =>
          typeof x === 'object' && x !== null ? String((x as Record<string, unknown>)['名'] ?? '') === target : String(x) === target,
        );
        if (idx >= 0) {
          const removed = arr.splice(idx, 1)[0];
          state[rootName] = arr;
          changes.push({ path: `${rootName}.${target}`, before: removed, after: undefined });
        }
      }
      return;
    }
    if (rootField.maxItems > 0 && arr.length >= rootField.maxItems) {
      warnings.push(`「${rootName}」已达上限 ${rootField.maxItems} 条`);
      return;
    }
    const cleaned = rightVal.startsWith('+') ? rightVal.slice(1).trim() : rightVal;
    const elem = rootField.element;
    if (elem && elem.type === '记录') {
      const rec = defaultValueOf(elem) as Record<string, unknown>;
      const kv = parseKvTokens(cleaned);
      // 若首词不带 `=` 且存在 `名` 字段，自动赋给 `名`
      const firstTok = cleaned.split(/\s+/)[0] || '';
      if (firstTok && !firstTok.includes('=') && elem.children.some((c) => c.name === '名')) {
        rec['名'] = firstTok;
      }
      patchRecordObject(elem, rec, kv, false, warnings, `${rootName}.#${arr.length + 1}`);
      arr.push(rec);
      state[rootName] = arr;
      changes.push({ path: `${rootName}.#${arr.length}`, before: undefined, after: structuredClone(rec) });
    } else {
      arr.push(cleaned);
      state[rootName] = arr;
      changes.push({ path: `${rootName}.#${arr.length}`, before: undefined, after: cleaned });
    }
    return;
  }

  // 5. 多段路径写入：`花名册.林晚.好感: +5` 或 `花名册.*.精力: -10` 或深层嵌套 `A.B.C.D: 值`
  applyNestedPath(rootField, state, segs, rightVal, false, changes, warnings);
}

function applyNestedPath(
  rootField: VarField,
  state: VarState,
  segs: string[],
  rightVal: string,
  allowReadonly: boolean,
  changes: VarChange[],
  warnings: string[],
): void {
  const rootName = segs[0]!;
  type Slot = { parent: Record<string, unknown> | unknown[]; key: string | number; field: VarField; path: string };
  let slots: Slot[] = [{ parent: state, key: rootName, field: rootField, path: rootName }];

  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i]!;
    const nextSlots: Slot[] = [];

    for (const slot of slots) {
      const val = (slot.parent as any)[slot.key];
      const f = slot.field;

      if (f.type === '记录') {
        const child = f.children.find((c) => c.name === seg);
        if (!child) continue;
        const rec = val && typeof val === 'object' ? (val as Record<string, unknown>) : (defaultValueOf(f) as Record<string, unknown>);
        (slot.parent as any)[slot.key] = rec;
        nextSlots.push({ parent: rec, key: seg, field: child, path: `${slot.path}.${seg}` });
      } else if (f.type === '册') {
        const elem = f.element!;
        const map = val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
        (slot.parent as any)[slot.key] = map;
        if (seg === '*') {
          for (const k of Object.keys(map)) {
            nextSlots.push({ parent: map, key: k, field: elem, path: `${slot.path}.${k}` });
          }
        } else {
          if (!(seg in map)) {
            if (f.maxItems > 0 && Object.keys(map).length >= f.maxItems) {
              warnings.push(`「${slot.path}」已达上限 ${f.maxItems} 条，无法自动新建「${seg}」`);
              continue;
            }
            // 自动新建缺失键，容忍 AI 漏写 `+`
            map[seg] = defaultValueOf(elem);
          }
          nextSlots.push({ parent: map, key: seg, field: elem, path: `${slot.path}.${seg}` });
        }
      } else if (f.type === '列表') {
        const elem = f.element!;
        const arr = Array.isArray(val) ? val : [];
        (slot.parent as any)[slot.key] = arr;
        if (seg === '*') {
          arr.forEach((_, idx) => {
            nextSlots.push({ parent: arr, key: idx, field: elem, path: `${slot.path}.#${idx + 1}` });
          });
        } else if (seg.startsWith('#') && /^\d+$/.test(seg.slice(1))) {
          const idx = Number.parseInt(seg.slice(1), 10) - 1;
          if (idx >= 0 && idx < arr.length) {
            nextSlots.push({ parent: arr, key: idx, field: elem, path: `${slot.path}.${seg}` });
          }
        } else {
          const idx = arr.findIndex(
            (x) => x && typeof x === 'object' && String((x as Record<string, unknown>)['名'] ?? '') === seg,
          );
          if (idx >= 0) {
            nextSlots.push({ parent: arr, key: idx, field: elem, path: `${slot.path}.${seg}` });
          }
        }
      }
    }
    slots = nextSlots;
  }

  for (const slot of slots) {
    const before = structuredClone((slot.parent as any)[slot.key]);
    const res = applyScalarValue(slot.field, before, rightVal, allowReadonly, warnings, slot.path);
    if (res.changed) {
      (slot.parent as any)[slot.key] = res.value;
      changes.push({ path: slot.path, before, after: structuredClone(res.value) });
    }
  }
}

/**
 * 叙忆【变量】块写入器：
 * - 支持条件分组同轮开关激活后自动二次重试被暂存的行；
 * - 写入结束后自动重新计算全部派生公式 `算`。
 */
export function applyScribeVarLines(
  schema: VarSchema,
  currentState: VarState,
  lines: string[],
  scene?: SceneMeta,
): ScribeApplyResult {
  const working = structuredClone(normalizeVars(schema, currentState, scene));
  const changes: VarChange[] = [];
  const warnings: string[] = [];
  const deferred: string[] = [];

  const active1 = getActiveSchema(schema, working);
  for (const line of lines) {
    applyOneLine(active1, schema, working, line, changes, warnings, deferred);
  }

  // 条件分组同轮二次重试：例如本轮第 1 行把 `阶段` 改为 `比赛`，第 2 行写 `比赛` 组内变量
  if (deferred.length > 0) {
    const recomputed = normalizeVars(schema, working, scene);
    const active2 = getActiveSchema(schema, recomputed);
    const stillDeferred: string[] = [];
    for (const line of deferred) {
      applyOneLine(active2, schema, recomputed, line, changes, warnings, stillDeferred);
    }
    for (const skipped of stillDeferred) {
      warnings.push(`条件分组未激活，已跳过：${skipped.trim()}`);
    }
    return { nextState: normalizeVars(schema, recomputed, scene), changes, warnings };
  }

  return { nextState: normalizeVars(schema, working, scene), changes, warnings };
}
