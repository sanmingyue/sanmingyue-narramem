import fs from 'node:fs/promises';
import path from 'node:path';
import { getSection, parseBlocks } from '@narramem/scribe-core';
import { splitFront } from '@narramem/world-core';
import type { AgentTarget, ChatMessage } from '../gateway/types.js';
import { runAgent } from '../gateway/run-agent.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { exists, readTextSafe, writeAtomic } from '../kernel/storage-adapter.js';
import { listTurnNumbers, padTurn, turnInputPath } from '../runtime/snapshot-manager.js';

export const DREAM_FILE = '梦呓.md';
export const DREAM_SIGN_FILE = '梦呓.签';
export const DREAM_EVERY = 4;
export const DREAM_MAX_CHARS = 60_000;
export const DREAM_NO_EVIDENCE = '没标轮次';

export const DREAM_BLOCKS = [
  '说话',
  '身体',
  '情绪',
  '做事',
  '基础信息',
  '他怎样理解事情',
  '他怎样开口做事',
  '边界',
] as const;

export const DREAM_LEVELS = ['他说过', '反复这样', '像是这样'] as const;

export interface DreamRow {
  block: string;
  cells: string[];
  evidence: string;
  level: string;
  locked: boolean;
  tombstone: boolean;
}

export interface DreamDoc {
  mode: '读懂你' | '演好你';
  done: boolean;
  turn: number;
  emptyCount: number;
  rows: DreamRow[];
  exists: boolean;
}

function normalizeCore(s: string): string {
  return String(s || '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '');
}

function isNear(a: string, b: string, prefixLen = 8): boolean {
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  return a.length >= prefixLen && b.length >= prefixLen && a.slice(0, prefixLen) === b.slice(0, prefixLen);
}

function parseTurnNums(evidence: string): Set<number> {
  const out = new Set<number>();
  for (const m of String(evidence || '').matchAll(/T(\d{2,})/g)) {
    const n = Number.parseInt(m[1] || '', 10);
    if (!Number.isNaN(n)) out.add(n);
  }
  return out;
}

function mergeEvidence(a: string, b: string): string {
  const merged = new Set([...parseTurnNums(a), ...parseTurnNums(b)]);
  return [...merged]
    .sort((x, y) => x - y)
    .map((n) => `T${String(n).padStart(3, '0')}`)
    .join('、');
}

function strongerLevel(a: string, b: string): string {
  const ia = (DREAM_LEVELS as readonly string[]).indexOf(a);
  const ib = (DREAM_LEVELS as readonly string[]).indexOf(b);
  const ra = ia >= 0 ? ia : DREAM_LEVELS.length;
  const rb = ib >= 0 ? ib : DREAM_LEVELS.length;
  return DREAM_LEVELS[Math.min(ra, rb, DREAM_LEVELS.length - 1)]!;
}

/**
 * 1:1 移植 `_dream_row`：从两头向内剥离标记/稳度/凭据与分块，容忍模型把凭据和稳度顺序写反。
 */
export function parseDreamRow(line: string): DreamRow | null {
  const parts = String(line || '')
    .trim()
    .replace(/^[-*•]\s*/, '')
    .split(/[｜|]/)
    .map((x) => x.trim());

  const marks = new Set<string>(parts.filter((x) => x === '我确认' || x === '我已确认' || x === '不要'));
  const tombstone = marks.has('不要');
  const locked = marks.size > 0;
  const cells = parts.filter((x) => x && !marks.has(x));

  let level = '';
  let evidence = '';
  let strippedEvidence = false;

  for (let i = 0; i < 2; i++) {
    if (cells.length === 0) break;
    const tail = cells[cells.length - 1]!;
    if (!level && (DREAM_LEVELS as readonly string[]).includes(tail)) {
      level = cells.pop()!;
      continue;
    }
    if (!strippedEvidence && (tail === DREAM_NO_EVIDENCE || (tail.length <= 40 && /T\d{2,}/.test(tail)))) {
      strippedEvidence = true;
      const popped = cells.pop()!;
      evidence = popped === DREAM_NO_EVIDENCE ? '' : popped;
      continue;
    }
    break;
  }

  const block = cells.length > 0 && (DREAM_BLOCKS as readonly string[]).includes(cells[0]!) ? cells.shift()! : '';
  if (!block || cells.length === 0) return null;

  return {
    block,
    cells,
    evidence,
    level: level || DREAM_LEVELS[DREAM_LEVELS.length - 1]!,
    locked,
    tombstone,
  };
}

export function formatDreamRow(row: DreamRow): string {
  const segs = [row.block, ...row.cells, row.evidence || DREAM_NO_EVIDENCE, row.level];
  if (row.tombstone) segs.push('不要');
  else if (row.locked) segs.push('我确认');
  return segs.join('｜');
}

function isSameDreamItem(a: DreamRow, b: DreamRow): boolean {
  if (a.block !== b.block) return false;
  if (a.cells.length >= 2 && b.cells.length >= 2) {
    // 读懂你：场合 + 举动相近视为同一条
    return isNear(normalizeCore(a.cells[0]!), normalizeCore(b.cells[0]!)) &&
      isNear(normalizeCore(a.cells[1]!), normalizeCore(b.cells[1]!));
  }
  return isNear(normalizeCore(a.cells[0] || ''), normalizeCore(b.cells[0] || ''));
}

export async function readDream(saveDir: string, defaultMode: '读懂你' | '演好你' = '读懂你'): Promise<DreamDoc> {
  const text = await readTextSafe(path.join(saveDir, DREAM_FILE));
  const { meta, body } = text.startsWith('---') ? splitFront(text) : { meta: {}, body: text };

  // 读取程序上次写出指纹：任何与指纹不同的行自动视为玩家手改并加锁
  const signRaw = await readTextSafe(path.join(saveDir, DREAM_SIGN_FILE));
  const signedLines = new Set(
    signRaw
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean),
  );

  const rows: DreamRow[] = [];
  const tableText = getSection(body, '表');
  for (const rawLn of tableText.split(/\r?\n/)) {
    const cleaned = rawLn.trim().replace(/^[-*•]\s*/, '').trim();
    if (!cleaned.includes('｜') && !cleaned.includes('|')) continue;
    const row = parseDreamRow(cleaned);
    if (!row) continue;
    if (signedLines.size > 0 && !signedLines.has(cleaned)) {
      row.locked = true;
    }
    rows.push(row);
  }

  const mode = String(meta.mode || defaultMode).trim() === '演好你' ? '演好你' : '读懂你';
  const doneVal = String(meta.done || '').trim().toLowerCase();
  return {
    mode,
    done: doneVal === 'true' || doneVal === '是' || doneVal === '1',
    turn: Number.parseInt(String(meta.turn || '0'), 10) || 0,
    emptyCount: Number.parseInt(String(meta.empty || '0'), 10) || 0,
    rows,
    exists: Boolean(text.trim()),
  };
}

export async function writeDream(saveDir: string, doc: DreamDoc, turn: number): Promise<void> {
  const blockOrder = new Map<string, number>(DREAM_BLOCKS.map((b, i) => [b, i]));
  const indexed = doc.rows.map((row, i) => ({ row, i }));
  indexed.sort((a, b) => {
    const ba = blockOrder.get(a.row.block) ?? 99;
    const bb = blockOrder.get(b.row.block) ?? 99;
    return ba !== bb ? ba - bb : a.i - b.i;
  });

  const formattedLines = indexed.map((x) => formatDreamRow(x.row));
  const isReadYou = doc.mode !== '演好你';
  const intro = isReadYou
    ? [
        'AI 对玩家角色表达习惯的理解（只增不覆写）。一行一条：',
        '',
        '    分块｜什么时候｜他会怎样｜意思｜凭据｜稳',
        '',
        '分块四个：说话、身体、情绪、做事。',
      ]
    : [
        'AI 扮演玩家角色时参照的表达画像（只增不覆写）。一行一条：',
        '',
        '    分块｜话｜凭据｜稳',
        '',
        '分块四个：基础信息、他怎样理解事情、他怎样开口做事、边界。',
      ];

  const md = [
    '---',
    `mode: ${doc.mode}`,
    `done: ${doc.done ? 'true' : 'false'}`,
    `turn: ${turn}`,
    `empty: ${doc.emptyCount}`,
    '---',
    '',
    '# 梦呓',
    '',
    ...intro,
    '稳三档（硬到软）：**他说过**、**反复这样**、**像是这样**。',
    '',
    '**你直接修改任意一行即可。** 程序会比对指纹并自动补上「我确认」，此后 AI 永不再改动这一行。',
    '**若不认同某一行，在行尾加「｜不要」**，该行将保留为墓碑：写手不读它，后台也不再重复归纳同一条。',
    '',
    '## 表',
    '',
    ...formattedLines.map((ln) => `- ${ln}`),
    '',
  ].join('\n');

  await writeAtomic(path.join(saveDir, DREAM_FILE), md);
  await writeAtomic(path.join(saveDir, DREAM_SIGN_FILE), formattedLines.join('\n') + (formattedLines.length ? '\n' : ''));
}

/**
 * 供写手读取的干净梦呓文本（过滤掉墓碑行与头部说明）。
 */
export async function renderDreamForWriter(saveDir: string): Promise<string> {
  const doc = await readDream(saveDir);
  const active = doc.rows.filter((r) => !r.tombstone);
  if (active.length === 0) return '';
  return active.map((r) => `- ${r.block}｜${r.cells.join('｜')}（${r.level}）`).join('\n');
}

/**
 * 落盘梦呓模型产出，严格执行三条铁律：
 * 1. 只增不覆写（旧条目留存，仅对未锁且同件的条目合并凭据与升级稳度）；
 * 2. 手改锁（`locked`）条目纹丝不动；`｜不要` 墓碑条目拦下所有同件重新提交；
 * 3. 连续 2 次空手才允许定稿停跑。
 */
export async function landDreamOutput(
  saveDir: string,
  turn: number,
  rawOutput: string,
  defaultMode: '读懂你' | '演好你' = '读懂你',
): Promise<{ added: number; updated: number; done: boolean; skippedTombstone: number; skippedLocked: number }> {
  const doc = await readDream(saveDir, defaultMode);
  const blocks = parseBlocks(rawOutput);
  const rawLines: string[] = [];
  for (const key of ['梦呓', '新增', '表', '更新']) {
    for (const body of blocks[key] || []) {
      rawLines.push(...body.split(/\r?\n/));
    }
  }
  if (rawLines.length === 0) {
    rawLines.push(...String(rawOutput || '').split(/\r?\n/));
  }

  let added = 0;
  let updated = 0;
  let skippedTombstone = 0;
  let skippedLocked = 0;

  for (const ln of rawLines) {
    if (!ln.includes('｜') && !ln.includes('|')) continue;
    const candidate = parseDreamRow(ln);
    if (!candidate) continue;
    candidate.locked = false;
    candidate.tombstone = false;

    const existing = doc.rows.find((r) => isSameDreamItem(r, candidate));
    if (existing) {
      if (existing.tombstone) {
        skippedTombstone += 1;
        continue;
      }
      if (existing.locked) {
        skippedLocked += 1;
        continue;
      }
      const nextEv = mergeEvidence(existing.evidence, candidate.evidence);
      const nextLv = strongerLevel(existing.level, candidate.level);
      if (nextEv !== existing.evidence || nextLv !== existing.level) {
        existing.evidence = nextEv;
        existing.level = nextLv;
        updated += 1;
      }
      continue;
    }

    doc.rows.push(candidate);
    added += 1;
  }

  const wantsDone = /【定稿】|可以定稿|已足够|无需再补/.test(rawOutput);
  if (added === 0 && updated === 0) {
    doc.emptyCount += 1;
    // 铁律：必须连续 2 次空手才允许真正定稿停跑
    if (doc.emptyCount >= 2 && (wantsDone || doc.rows.filter((r) => !r.tombstone).length >= 6)) {
      doc.done = true;
    }
  } else {
    doc.emptyCount = 0;
  }

  await writeDream(saveDir, doc, turn);
  return { added, updated, done: doc.done, skippedTombstone, skippedLocked };
}

export async function collectPlayerInputs(saveDir: string, maxChars = DREAM_MAX_CHARS): Promise<string> {
  const turns = await listTurnNumbers(saveDir);
  const chunks: string[] = [];
  let total = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i]!;
    if (t <= 0) continue;
    const txt = (await readTextSafe(turnInputPath(saveDir, t))).trim();
    if (!txt) continue;
    const entry = `[${padTurn(t)}]\n${txt}`;
    if (total + entry.length > maxChars && chunks.length > 0) break;
    chunks.push(entry);
    total += entry.length;
  }
  return chunks.reverse().join('\n\n');
}

export async function maybeRunDream(opts: {
  saveDir: string;
  turn: number;
  force?: boolean;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}): Promise<{ ran: boolean; summary: string }> {
  const doc = await readDream(opts.saveDir);
  if (!opts.force) {
    if (doc.done) return { ran: false, summary: '梦呓已定稿，跳过' };
    if (opts.turn < DREAM_EVERY || opts.turn - doc.turn < DREAM_EVERY) {
      return { ran: false, summary: `未到梦呓间隔（每 ${DREAM_EVERY} 轮）` };
    }
  }

  const inputs = await collectPlayerInputs(opts.saveDir);
  if (!inputs.trim()) return { ran: false, summary: '暂无玩家历史输入' };

  const curTable = doc.rows.map((r) => `- ${formatDreamRow(r)}`).join('\n') || '（尚无条目）';
  const system =
    '你是后台「梦呓」画像观察员。阅读玩家历史原文，只提炼真正反复出现的表达习惯与行为模式。\n' +
    '铁律：只增不改旧条；严格标出凭据轮次（如 T002、T005）；分块只能从 说话/身体/情绪/做事 中选；\n' +
    '每行格式：分块｜什么时候｜他会怎样｜意思｜凭据｜稳（稳选：他说过 / 反复这样 / 像是这样）。\n' +
    '放在【梦呓】块下输出；若已有画像已充分且本批无新增规律，可输出【梦呓】无 并在末尾写【定稿】。';

  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `<已有梦呓画像>\n${curTable}\n</已有梦呓画像>\n\n<玩家历史原文>\n${inputs}\n</玩家历史原文>`,
    },
  ];

  let out = '';
  for await (const ev of runAgent({
    agentId: 'dream',
    userDirs: opts.userDirs,
    userDataRoot: opts.userNarramemRoot,
    targetOverride: opts.targetOverride,
    messages,
    toolRounds: 0,
    signal: opts.signal,
  })) {
    if (ev.type === 'error') throw new Error(ev.text);
    if (ev.type === 'result') out = ev.body;
  }

  const res = await landDreamOutput(opts.saveDir, opts.turn, out, doc.mode);
  return {
    ran: true,
    summary: `新增 ${res.added} 条、补凭 ${res.updated} 条${res.done ? '（已定稿）' : ''}`,
  };
}

/**
 * 供前端手动编辑梦呓：保存用户改过的整表并立即重新签名（或让用户勾选确认/墓碑）。
 */
export async function saveDreamFromUi(
  saveDir: string,
  payload: { rows: DreamRow[]; done?: boolean },
): Promise<DreamDoc> {
  const cur = await readDream(saveDir);
  const next: DreamDoc = {
    ...cur,
    done: payload.done !== undefined ? Boolean(payload.done) : cur.done,
    rows: payload.rows,
  };
  await writeDream(saveDir, next, cur.turn);
  return readDream(saveDir);
}
