import {
  PANEL_SPOTS,
  VAR_STYLES,
  VAR_TYPES,
  VIEWER_ROLES,
  type PanelDecl,
  type PanelSpot,
  type VarField,
  type VarGroup,
  type VarSchema,
  type VarStyle,
  type VarType,
  type ViewerRole,
} from './types.js';

const TRUE_STRINGS = new Set(['开', '是', 'true', 'True', '1']);
const SPOT_ALIAS: Record<string, PanelSpot> = {
  顶部: '正文尾',
  正文上: '正文尾',
};

export function parseBool(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  return TRUE_STRINGS.has(String(val ?? '').trim());
}

export function normalizeSpot(raw?: string): PanelSpot {
  const s = String(raw || '').trim();
  if (s in SPOT_ALIAS) return SPOT_ALIAS[s]!;
  if ((PANEL_SPOTS as readonly string[]).includes(s)) return s as PanelSpot;
  return '正文尾';
}

export function parseViewers(raw: string): ViewerRole[] {
  const parts = String(raw || '')
    .split(/[|｜、,，]/)
    .map((x) => x.trim())
    .filter((x): x is ViewerRole => (VIEWER_ROLES as readonly string[]).includes(x));
  return [...new Set(parts)].sort((a, b) => VIEWER_ROLES.indexOf(a) - VIEWER_ROLES.indexOf(b));
}

export function makeScalarField(type: VarType, overrides: Partial<VarField> = {}): VarField {
  const field: VarField = {
    name: '',
    rawName: '',
    type,
    readonly: false,
    style: '',
    viewers: [],
    unit: '',
    color: '',
    min: null,
    max: null,
    defaultValue: undefined,
    enumValues: [],
    catalogPath: '',
    fromScene: '',
    formula: '',
    refTarget: '',
    rowLabel: '',
    children: [],
    detailRule: '',
    summaryFields: [],
    sortRule: '',
    onlyShow: '',
    maxItems: 0,
    tableFields: [],
    ...overrides,
  };
  if (field.defaultValue === undefined || field.defaultValue === null) {
    if (type === '数字') field.defaultValue = 0;
    else if (type === '开关') field.defaultValue = false;
    else if (type === '名单' || type === '表格' || type === '列表') field.defaultValue = [];
    else if (type === '册' || type === '记录') field.defaultValue = {};
    else field.defaultValue = '';
  }
  return field;
}

export function defaultValueOf(field: VarField): unknown {
  if (field.type === '记录') {
    const obj: Record<string, unknown> = {};
    for (const child of field.children) {
      if (!child.formula) obj[child.name] = defaultValueOf(child);
    }
    return obj;
  }
  if (field.type === '列表' || field.type === '表格' || field.type === '名单') {
    return Array.isArray(field.defaultValue) ? [...field.defaultValue] : [];
  }
  if (field.type === '册') {
    return {};
  }
  return structuredClone(field.defaultValue);
}

function finalizeField(field: VarField): VarField {
  field.children = field.children.map(finalizeField);
  if (field.type === '记录') {
    field.defaultValue = defaultValueOf(field);
  } else if (field.type === '列表' || field.type === '册') {
    if (field.children.length > 0) {
      const elem = makeScalarField('记录', {
        name: field.rowLabel || '',
        children: field.children,
      });
      elem.defaultValue = defaultValueOf(elem);
      field.element = elem;
    } else if (!field.element) {
      field.element = makeScalarField('文字');
    }
    field.defaultValue = field.type === '列表' ? [] : {};
  }
  return field;
}

function parseTableFields(spec: string): VarField[] {
  if (!spec) return [];
  const segs = spec.includes(';') ? spec.split(';') : spec.split('|');
  const out: VarField[] = [];
  for (const raw of segs) {
    const s = raw.trim();
    if (!s) continue;
    const idx = s.indexOf(':');
    const name = (idx >= 0 ? s.slice(0, idx) : s).trim();
    if (!name) continue;
    const rest = idx >= 0 ? s.slice(idx + 1).trim() : '';
    let type: VarType = '文字';
    let detail = '';
    if (rest) {
      const idx2 = rest.indexOf(':');
      const maybeType = (idx2 >= 0 ? rest.slice(0, idx2) : rest).trim();
      if (maybeType === '数字' || maybeType === '文字' || maybeType === '开关') {
        type = maybeType;
        detail = idx2 >= 0 ? rest.slice(idx2 + 1).trim() : '';
      } else {
        detail = rest;
      }
    }
    const f = makeScalarField(type, { name, rawName: name });
    if (type === '数字' && detail.includes('~')) {
      const [a, b] = detail.split('~');
      const lo = Number(a);
      const hi = Number(b);
      if (!Number.isNaN(lo)) f.min = lo;
      if (!Number.isNaN(hi)) f.max = hi;
    } else if ((type === '文字' || type === '开关') && detail) {
      f.enumValues = detail.split('|').map((x) => x.trim()).filter(Boolean);
    }
    out.push(f);
  }
  return out;
}

function splitFirstColon(line: string): [string, string] {
  const beforeComment = line.split('#')[0] ?? '';
  const i1 = beforeComment.indexOf('：');
  const i2 = beforeComment.indexOf(':');
  let idx = -1;
  if (i1 >= 0 && i2 >= 0) idx = Math.min(i1, i2);
  else idx = Math.max(i1, i2);
  if (idx < 0) return ['', ''];
  return [beforeComment.slice(0, idx).trim(), beforeComment.slice(idx + 1).trim()];
}

export function parseFieldLine(line: string): VarField | null {
  const [rawName, right] = splitFirstColon(line);
  if (!rawName || !right) return null;
  const readonly = rawName.startsWith('_');
  const cleanName = rawName.replace(/^_+/, '');
  const words = right.split(/\s+/).filter(Boolean);
  const firstWord = words[0] ?? '';
  const type: VarType = (VAR_TYPES as readonly string[]).includes(firstWord)
    ? (firstWord as VarType)
    : '文字';

  const field = makeScalarField(type, {
    name: cleanName,
    rawName,
    readonly,
    defaultValue: undefined,
  });

  let rawDefault: string | undefined;
  let i = (VAR_TYPES as readonly string[]).includes(firstWord) ? 1 : 0;

  while (i < words.length) {
    const w = words[i]!;
    const next = words[i + 1];

    if (w === '元素' && next && (type === '列表' || type === '册')) {
      field.elementType = ['数字', '文字', '开关', '引用'].includes(next) ? next : '文字';
      i += 2;
      continue;
    }
    if (w === '详' && next) {
      field.detailRule = next;
      i += 2;
      continue;
    }
    if (w === '摘要' && next) {
      field.summaryFields = next.split(/[|｜、,，]/).map((x) => x.trim()).filter(Boolean);
      i += 2;
      continue;
    }
    if (w === '只显示' && next) {
      field.onlyShow = next;
      i += 2;
      continue;
    }
    if (w === '指向' && next) {
      field.refTarget = next;
      i += 2;
      continue;
    }
    if (w === '排序' && next) {
      const dir = words[i + 2];
      if (dir === '降' || dir === '升') {
        field.sortRule = `${next} ${dir}`;
        i += 3;
      } else {
        field.sortRule = next;
        i += 2;
      }
      continue;
    }
    if (w === '最多' && next) {
      const n = Number.parseInt(next, 10);
      if (!Number.isNaN(n) && n >= 0) field.maxItems = n;
      i += 2;
      continue;
    }
    if (w === '谁看' && next) {
      field.viewers = parseViewers(next);
      i += 2;
      continue;
    }
    if (
      type === '引用' &&
      !field.refTarget &&
      i === 1 &&
      !['样式', '单位', '颜色', '默认'].includes(w) &&
      !w.includes('~')
    ) {
      field.refTarget = w;
      i += 1;
      continue;
    }
    if (w === '行名' && next) {
      field.rowLabel = next;
      i += 2;
      continue;
    }
    if (w === '字段' && next) {
      field.tableFields = parseTableFields(next);
      i += 2;
      continue;
    }
    if (w === '算') {
      field.formula = words.slice(i + 1).join(' ').trim();
      field.readonly = true;
      break;
    }
    if ((w.includes('~') || w.includes('..')) && (type === '数字' || type === '列表' || type === '册')) {
      const [a, b] = w.includes('~') ? w.split('~') : w.split('..');
      const lo = Number(a);
      const hi = Number(b);
      if (!Number.isNaN(lo)) field.min = lo;
      if (!Number.isNaN(hi)) field.max = hi;
      i += 1;
      continue;
    }
    if (w === '值' && next) {
      field.enumValues = next.split(/[|｜]/).map((x) => x.trim()).filter(Boolean);
      i += 2;
      continue;
    }
    if (w === '目录' && next) {
      field.catalogPath = next;
      i += 2;
      continue;
    }
    if (w === '来自' && next) {
      field.fromScene = next;
      field.readonly = true;
      i += 2;
      continue;
    }
    if (w === '样式' && next) {
      field.style = (VAR_STYLES as readonly string[]).includes(next) ? (next as VarStyle) : '';
      i += 2;
      continue;
    }
    if (w === '单位' && next) {
      field.unit = next;
      i += 2;
      continue;
    }
    if (w === '颜色' && next) {
      field.color = next;
      i += 2;
      continue;
    }
    if (w === '默认' && next !== undefined) {
      rawDefault = next;
      i += 2;
      continue;
    }
    i += 1;
  }

  if (type === '数字') {
    field.enumValues = [];
    const parsed = rawDefault !== undefined ? Number(rawDefault) : 0;
    const num = Number.isNaN(parsed) ? 0 : parsed;
    field.defaultValue = Number.isInteger(num) ? num : Number(num.toFixed(2));
  } else if (type === '开关') {
    field.defaultValue = rawDefault !== undefined ? parseBool(rawDefault) : false;
  } else if (type === '名单') {
    field.defaultValue = rawDefault ? rawDefault.split('、').filter(Boolean) : [];
  } else if (type === '表格') {
    field.defaultValue = [];
  } else if (type === '列表' || type === '册') {
    if (field.elementType) {
      const et = field.elementType as VarType;
      let ed: unknown = rawDefault ?? '';
      if (et === '数字') {
        const n = rawDefault !== undefined ? Number(rawDefault) : 0;
        ed = Number.isNaN(n) ? 0 : Number.isInteger(n) ? n : Number(n.toFixed(2));
      } else if (et === '开关') {
        ed = rawDefault !== undefined ? parseBool(rawDefault) : false;
      }
      field.element = makeScalarField(et, {
        min: field.min,
        max: field.max,
        enumValues: [...field.enumValues],
        unit: field.unit,
        defaultValue: ed,
      });
      field.min = null;
      field.max = null;
      field.enumValues = [];
      field.unit = '';
    }
    field.defaultValue = type === '列表' ? [] : {};
  } else if (type === '记录') {
    field.defaultValue = {};
  } else {
    field.defaultValue = rawDefault ?? '';
  }

  return field;
}

function parsePanelsFromFront(frontText: string): PanelDecl[] {
  const panels: PanelDecl[] = [];
  const lines = frontText.split(/\r?\n/);
  let inPanels = false;
  for (const ln of lines) {
    if (/^面板\s*[:：]/.test(ln)) {
      inPanels = true;
      const inline = ln.replace(/^面板\s*[:：]\s*/, '').trim();
      if (inline) {
        const p = parseOnePanelLine(inline);
        if (p) panels.push(p);
      }
      continue;
    }
    if (inPanels) {
      if (/^\s+-\s+/.test(ln)) {
        const p = parseOnePanelLine(ln.replace(/^\s+-\s+/, '').trim());
        if (p) panels.push(p);
      } else if (ln.trim() && !/^\s/.test(ln)) {
        inPanels = false;
      }
    }
  }
  return panels;
}

function parseOnePanelLine(raw: string): PanelDecl | null {
  const kv: Record<string, string> = {};
  for (const token of raw.split(/\s+/)) {
    const eq = token.indexOf('=');
    if (eq > 0) {
      kv[token.slice(0, eq).trim()] = token.slice(eq + 1).trim();
    }
  }
  if (!kv['界面'] && !kv['脚本'] && !kv['名']) return null;
  const h = Number.parseInt(kv['高度'] || '0', 10);
  return {
    name: kv['名'] || '面板',
    spot: normalizeSpot(kv['位置']),
    height: Number.isNaN(h) ? 0 : Math.max(0, h),
    htmlFile: kv['界面'] || '',
    cssFile: kv['样式'] || '',
    jsFile: kv['脚本'] || '',
  };
}

function parseChangeRules(lines: string[], knownNames: Set<string>): Record<string, string> {
  const out: Record<string, string> = {};
  let curKey: string | null = null;
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    if (t.startsWith('**') && t.endsWith('**') && t.length > 4) {
      curKey = `_组_${t.slice(2, -2).trim()}`;
      out[curKey] = '';
      continue;
    }
    const [head, body] = splitFirstColon(t.replace(/^[-*•]\s+/, ''));
    if (head && knownNames.has(head)) {
      curKey = head;
      out[curKey] = body;
    } else if (curKey) {
      out[curKey] = out[curKey] ? `${out[curKey]}\n${t}` : t;
    }
  }
  return out;
}

function splitFrontSimple(mdText: string): { front: string; body: string } {
  const clean = (mdText || '').replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { front: '', body: clean };
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === '---') {
      return {
        front: lines.slice(1, i).join('\n'),
        body: lines.slice(i + 1).join('\n'),
      };
    }
  }
  return { front: '', body: clean };
}

/**
 * 解析新酒馆 `变量.md` 全量声明：
 * - 支持多级缩进嵌套容器（记录 / 列表 / 册）
 * - 支持条件分组 `## 组名 当: 条件`
 * - 支持 `## 怎么变` 叙忆变更契约与 `**分节**`
 * - 支持 Frontmatter `面板:` 声明
 */
export function parseVarDecl(mdText: string): VarSchema {
  const { front, body } = splitFrontSimple(mdText);
  const panels = parsePanelsFromFront(front);
  const frontMetaRules: Record<string, string> = {};
  for (const fl of front.split(/\r?\n/)) {
    const [fk, fv] = splitFirstColon(fl.trim());
    if ((fk === '位置' || fk === '手机') && fv) {
      frontMetaRules[fk] = fv;
    }
  }
  const lines = body.split(/\r?\n/);

  const groups: VarGroup[] = [];
  let currentGroup: VarGroup | null = null;
  let inRulesSection = false;
  const ruleLines: string[] = [];

  // 缩进栈：[{ indent, field }]
  let stack: Array<{ indent: number; field: VarField }> = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') && !trimmed.startsWith('## ')) continue;

    if (trimmed.startsWith('## ')) {
      const heading = trimmed.slice(3).trim();
      stack = [];
      if (heading === '怎么变') {
        inRulesSection = true;
        currentGroup = null;
        continue;
      }
      inRulesSection = false;
      // 解析 `组名 当: 条件`
      const condMatch = /^(.*?)\s+当\s*[:：]\s*(.+)$/.exec(heading);
      if (condMatch) {
        const gName = condMatch[1]!.trim();
        const conds = condMatch[2]!
          .split(/\s+且\s+|[;；]/)
          .map((x) => x.trim())
          .filter(Boolean);
        currentGroup = { name: gName, when: conds, fields: [] };
      } else {
        currentGroup = { name: heading, when: [], fields: [] };
      }
      groups.push(currentGroup);
      continue;
    }

    if (inRulesSection) {
      ruleLines.push(rawLine);
      continue;
    }

    if (!currentGroup) {
      currentGroup = { name: '状态', when: [], fields: [] };
      groups.push(currentGroup);
    }

    const indent = rawLine.length - rawLine.trimStart().length;
    const cleanedLine = trimmed.replace(/^[-*•]\s+/, '');
    const field = parseFieldLine(cleanedLine);
    if (!field) continue;

    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) {
      stack.pop();
    }

    if (stack.length === 0) {
      currentGroup.fields.push(field);
    } else {
      const parent = stack[stack.length - 1]!.field;
      if (parent.type === '记录' || parent.type === '列表' || parent.type === '册') {
        parent.children.push(field);
      } else {
        currentGroup.fields.push(field);
      }
    }
    stack.push({ indent, field });
  }

  const fieldMap: Record<string, VarField> = {};
  for (const g of groups) {
    g.fields = g.fields.map(finalizeField);
    for (const f of g.fields) {
      fieldMap[f.name] = f;
    }
  }

  const knownNames = new Set(Object.keys(fieldMap));
  const rules = { ...frontMetaRules, ...parseChangeRules(ruleLines, knownNames) };

  return { groups, rules, panels, fieldMap };
}
