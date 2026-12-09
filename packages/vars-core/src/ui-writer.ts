import { defaultValueOf, parseBool } from './decl-parser.js';
import { clampNumber, normalizeFieldValue, normalizeVars, splitPath } from './tree-ops.js';
import type { SceneMeta, VarChange, VarField, VarOp, VarSchema, VarState } from './types.js';

export interface UiApplyResult {
  nextState: VarState;
  changes: VarChange[];
  errors: string[];
}

function resolveContainerSlot(
  schema: VarSchema,
  state: VarState,
  segs: string[],
): { parent: Record<string, unknown> | unknown[]; key: string | number; field: VarField } | null {
  if (segs.length === 0) return null;
  const root = schema.fieldMap[segs[0]!];
  if (!root) return null;
  let parent: Record<string, unknown> | unknown[] = state;
  let key: string | number = segs[0]!;
  let field: VarField = root;

  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i]!;
    const curVal: unknown = (parent as Record<string, unknown> | unknown[])[key as never];
    if (field.type === '记录') {
      const child = field.children.find((c) => c.name === seg);
      if (!child) return null;
      const rec: Record<string, unknown> =
        curVal && typeof curVal === 'object' && !Array.isArray(curVal)
          ? (curVal as Record<string, unknown>)
          : (defaultValueOf(field) as Record<string, unknown>);
      (parent as any)[key] = rec;
      parent = rec;
      key = seg;
      field = child;
    } else if (field.type === '册') {
      const map: Record<string, unknown> =
        curVal && typeof curVal === 'object' && !Array.isArray(curVal)
          ? (curVal as Record<string, unknown>)
          : {};
      (parent as any)[key] = map;
      if (!(seg in map)) map[seg] = defaultValueOf(field.element!);
      parent = map;
      key = seg;
      field = field.element!;
    } else if (field.type === '列表') {
      const arr: unknown[] = Array.isArray(curVal) ? curVal : [];
      (parent as any)[key] = arr;
      let idx = -1;
      if (seg.startsWith('#') && /^\d+$/.test(seg.slice(1))) {
        idx = Number.parseInt(seg.slice(1), 10) - 1;
      } else {
        idx = arr.findIndex(
          (x) => x && typeof x === 'object' && String((x as Record<string, unknown>)['名'] ?? '') === seg,
        );
      }
      if (idx < 0 || idx >= arr.length) return null;
      parent = arr;
      key = idx;
      field = field.element!;
    } else {
      return null;
    }
  }
  return { parent, key, field };
}

/**
 * 前端面板 / 沙箱脚本 / 正文信号句 专用写入通道：
 * - 允许修改 `_` 前缀的只读变量（但仍禁止覆写 `算` 与 `来自 场景.*`）；
 * - 单步失败跳过并记录 errors，不阻断同批其他操作。
 */
export function applyUiVarOps(
  schema: VarSchema,
  currentState: VarState,
  ops: VarOp[],
  scene?: SceneMeta,
): UiApplyResult {
  const working = structuredClone(normalizeVars(schema, currentState, scene));
  const changes: VarChange[] = [];
  const errors: string[] = [];

  for (const op of ops) {
    const segs = splitPath(op.路);
    const slot = resolveContainerSlot(schema, working, segs);
    if (!slot) {
      errors.push(`路径不存在：${op.路}`);
      continue;
    }
    if (slot.field.formula || slot.field.fromScene) {
      errors.push(`「${op.路}」由程序派生或注入，不可直接写入`);
      continue;
    }

    const before = structuredClone((slot.parent as any)[slot.key]);

    if (op.做 === '设') {
      const next = normalizeFieldValue(slot.field, op.值);
      (slot.parent as any)[slot.key] = next;
      changes.push({ path: op.路, before, after: structuredClone(next) });
    } else if (op.做 === '加') {
      if (slot.field.type !== '数字') {
        errors.push(`「${op.路}」不是数字类型，无法执行加减`);
        continue;
      }
      const cur = typeof before === 'number' ? before : Number(before) || 0;
      const next = clampNumber(slot.field, cur + Number(op.值 || 0));
      (slot.parent as any)[slot.key] = next;
      changes.push({ path: op.路, before, after: next });
    } else if (op.做 === '增') {
      if (slot.field.type === '册') {
        const key = String(op.键 || '').trim();
        if (!key) {
          errors.push(`往册「${op.路}」新增时必须提供键名`);
          continue;
        }
        const map = { ...((before as Record<string, unknown>) || {}) };
        if (!(key in map) && slot.field.maxItems > 0 && Object.keys(map).length >= slot.field.maxItems) {
          errors.push(`「${op.路}」已达上限 ${slot.field.maxItems} 条`);
          continue;
        }
        map[key] = normalizeFieldValue(slot.field.element!, op.值 ?? defaultValueOf(slot.field.element!));
        (slot.parent as any)[slot.key] = map;
        changes.push({ path: `${op.路}.${key}`, before: undefined, after: structuredClone(map[key]) });
      } else if (slot.field.type === '列表') {
        const arr = Array.isArray(before) ? [...before] : [];
        if (slot.field.maxItems > 0 && arr.length >= slot.field.maxItems) {
          errors.push(`「${op.路}」已达上限 ${slot.field.maxItems} 条`);
          continue;
        }
        const item = normalizeFieldValue(slot.field.element!, op.值 ?? defaultValueOf(slot.field.element!));
        arr.push(item);
        (slot.parent as any)[slot.key] = arr;
        changes.push({ path: `${op.路}.#${arr.length}`, before: undefined, after: structuredClone(item) });
      } else if (slot.field.type === '名单') {
        const arr = Array.isArray(before) ? [...before.map(String)] : [];
        const item = String(op.值 ?? op.键 ?? '').trim();
        if (item && !arr.includes(item)) {
          arr.push(item);
          (slot.parent as any)[slot.key] = arr;
          changes.push({ path: op.路, before, after: [...arr] });
        }
      } else {
        errors.push(`「${op.路}」不是容器类型，无法新增`);
      }
    } else if (op.做 === '删') {
      const targetKey = String(op.键 || '').trim();
      if (slot.field.type === '册') {
        const map = { ...((before as Record<string, unknown>) || {}) };
        if (targetKey in map) {
          const old = map[targetKey];
          delete map[targetKey];
          (slot.parent as any)[slot.key] = map;
          changes.push({ path: `${op.路}.${targetKey}`, before: old, after: undefined });
        }
      } else if (slot.field.type === '列表') {
        const arr = Array.isArray(before) ? [...before] : [];
        let idx = -1;
        if (targetKey.startsWith('#') && /^\d+$/.test(targetKey.slice(1))) {
          idx = Number.parseInt(targetKey.slice(1), 10) - 1;
        } else {
          idx = arr.findIndex((x) =>
            x && typeof x === 'object' ? String((x as Record<string, unknown>)['名'] ?? '') === targetKey : String(x) === targetKey,
          );
        }
        if (idx >= 0 && idx < arr.length) {
          const removed = arr.splice(idx, 1)[0];
          (slot.parent as any)[slot.key] = arr;
          changes.push({ path: `${op.路}.${targetKey}`, before: removed, after: undefined });
        }
      } else if (slot.field.type === '名单') {
        const arr = Array.isArray(before) ? [...before.map(String)] : [];
        const next = arr.filter((x) => x !== targetKey);
        if (next.length !== arr.length) {
          (slot.parent as any)[slot.key] = next;
          changes.push({ path: op.路, before, after: next });
        }
      }
    }
  }

  return {
    nextState: normalizeVars(schema, working, scene),
    changes,
    errors,
  };
}

export function coerceSwitchValue(v: unknown): boolean {
  return parseBool(v);
}
