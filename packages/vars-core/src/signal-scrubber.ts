import { evalCondition } from './condition.js';
import { applyUiVarOps } from './ui-writer.js';
import type {
  BodyStyleRule,
  SceneMeta,
  SignalHit,
  VarOp,
  VarSchema,
  VarState,
  WriterReminderRule,
} from './types.js';

export interface ScrubBodyResult {
  cleanText: string;
  nextState: VarState;
  signals: SignalHit[];
  varErrors: string[];
}

function compileRuleRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

function expandCapture(template: string, groups: string[]): string {
  return template.replace(/\$(\d)/g, (_m, d) => {
    const idx = Number.parseInt(d, 10) - 1;
    return idx >= 0 && idx < groups.length ? (groups[idx] ?? '') : '';
  });
}

/**
 * 正文落盘后、叙忆开工前执行 `洗正文`：
 * - 按顺序逐行匹配 `_卡片信息.json` 的 `正文样式`（每行仅命中第一条）；
 * - 命中 `改` 立即更新变量（可改 `_` 前缀只读变量，支持 `$1` 捕获组与 `{}`/`[]` 清空）；
 * - 命中 `藏: true` 从正文洗除该行并收集 `signals[]`。
 */
export function scrubBodySignals(
  rules: BodyStyleRule[],
  text: string,
  schema?: VarSchema,
  currentState: VarState = {},
  scene?: SceneMeta,
): ScrubBodyResult {
  if (!rules || rules.length === 0) {
    return { cleanText: text, nextState: currentState, signals: [], varErrors: [] };
  }

  const compiled = rules
    .map((rule) => ({ rule, re: compileRuleRegex(rule.认) }))
    .filter((x): x is { rule: BodyStyleRule; re: RegExp } => Boolean(x.re));

  let state = currentState;
  const keptLines: string[] = [];
  const signals: SignalHit[] = [];
  const varErrors: string[] = [];

  for (const rawLine of (text || '').split('\n')) {
    let hidden = false;
    const trimmed = rawLine.trim();

    for (const { rule, re } of compiled) {
      const m = re.exec(trimmed);
      if (!m) continue;
      const groups = m.slice(1).map((g) => g ?? '');

      if (rule.改 && schema) {
        const ops: VarOp[] = Object.entries(rule.改).map(([pathKey, rawVal]) => ({
          做: '设',
          路: pathKey,
          值: typeof rawVal === 'string' ? expandCapture(rawVal, groups) : rawVal,
        }));
        const applied = applyUiVarOps(schema, state, ops, scene);
        state = applied.nextState;
        varErrors.push(...applied.errors);
      }

      if (rule.藏) {
        hidden = true;
        signals.push({ line: trimmed, groups });
      }
      break;
    }

    if (!hidden) {
      keptLines.push(rawLine);
    }
  }

  const cleanText = signals.length > 0 ? keptLines.join('\n').trim() : text;
  return { cleanText, nextState: state, signals, varErrors };
}

/**
 * 前端流式阶段实时预藏信号句（包含未闭合最后一行以防界面闪现原始信号指令）。
 */
export function hideStreamingSignals(rules: BodyStyleRule[], partialText: string): string {
  const hideRules = (rules || [])
    .filter((r) => r.藏 && r.认)
    .map((r) => ({ rule: r, re: compileRuleRegex(r.认) }))
    .filter((x): x is { rule: BodyStyleRule; re: RegExp } => Boolean(x.re));
  if (hideRules.length === 0) return partialText;

  const lines = (partialText || '').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    const isLastUnclosed = i === lines.length - 1 && !partialText.endsWith('\n');

    let hide = false;
    for (const { rule, re } of hideRules) {
      if (re.test(trimmed)) {
        hide = true;
        break;
      }
      // 流式最后一行前缀预藏：若正则以固定字面前缀开头（如 ^\[信号\]），刚吐出前缀即提前藏住
      if (isLastUnclosed && trimmed.length > 0) {
        const litMatch = /^\^((?:\\.|[^\\^$*+?.()|[\]{}])+)/.exec(rule.认);
        if (litMatch) {
          const literalPrefix = litMatch[1]!.replace(/\\(.)/g, '$1');
          if (literalPrefix.startsWith(trimmed) || trimmed.startsWith(literalPrefix)) {
            hide = true;
            break;
          }
        }
      }
    }
    if (!hide) out.push(raw);
  }
  return out.join('\n');
}

/**
 * 构建紧贴本轮用户输入末尾的条件写手提醒 (`_卡片信息.json` 的 `写手提醒`)。
 */
export function buildWriterReminders(reminders: WriterReminderRule[], state: VarState): string {
  if (!reminders || reminders.length === 0) return '';
  return reminders
    .filter((r) => r.话 && evalCondition(r.当, state, { unknownAsTrue: true }).ok)
    .map((r) => r.话.trim())
    .join('\n');
}
