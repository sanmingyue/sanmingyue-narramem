import path from 'node:path';
import { KeyedMutex, type TypedEventBus } from '@narramem/shared';
import { parseBlocks } from '@narramem/scribe-core';
import type { AgentTarget, ChatMessage } from '../gateway/types.js';
import { runAgent } from '../gateway/run-agent.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { ensureDir, readJsonSafe, readTextSafe, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { readPresentNames } from '../runtime/scribe-lander.js';
import { padTurn, turnBodyPath } from '../runtime/snapshot-manager.js';
import { maybeRunDesigner, renderLookForIllus } from './designer.js';
import { parseIllusBlock, type IllusBlock } from './nai-payload.js';

export const ILLUS_DIR = '插画';

export function illusPrimaryPath(saveDir: string, turn: number): string {
  return path.join(saveDir, ILLUS_DIR, `${padTurn(turn)}.json`);
}

export function illusMorePath(saveDir: string, turn: number): string {
  return path.join(saveDir, ILLUS_DIR, `${padTurn(turn)}_多.json`);
}

export async function readIllusList(saveDir: string, turn: number): Promise<IllusBlock[]> {
  const out: IllusBlock[] = [];
  const primary = await readJsonSafe<IllusBlock | null>(illusPrimaryPath(saveDir, turn), null);
  if (primary && primary.positive && primary.positive.trim()) {
    out.push(primary);
  }
  const more = await readJsonSafe<IllusBlock[]>(illusMorePath(saveDir, turn), []);
  if (Array.isArray(more)) {
    for (const item of more) {
      if (item && item.positive && item.positive.trim()) out.push(item);
    }
  }
  return out;
}

export async function savePrimaryIllus(saveDir: string, turn: number, block: IllusBlock): Promise<IllusBlock> {
  const fixed: IllusBlock = {
    ...block,
    段: Math.max(1, Number(block['段'] || 1)),
    seed: block.seed !== undefined ? Number(block.seed) : Math.floor(Math.random() * 4_294_967_295),
  };
  const p = illusPrimaryPath(saveDir, turn);
  await ensureDir(path.dirname(p));
  await writeJsonAtomic(p, fixed);
  return fixed;
}

export async function saveMoreIllus(saveDir: string, turn: number, blocks: IllusBlock[]): Promise<IllusBlock[]> {
  const fixed = blocks
    .filter((b) => b && b.positive && b.positive.trim())
    .map((b) => ({
      ...b,
      段: Math.max(1, Number(b['段'] || 1)),
      seed: b.seed !== undefined ? Number(b.seed) : Math.floor(Math.random() * 4_294_967_295),
    }));
  const p = illusMorePath(saveDir, turn);
  await ensureDir(path.dirname(p));
  await writeJsonAtomic(p, fixed);
  return fixed;
}

export async function updateIllusSeed(
  saveDir: string,
  turn: number,
  idx: number,
  newSeed: number,
): Promise<boolean> {
  const primary = await readJsonSafe<IllusBlock | null>(illusPrimaryPath(saveDir, turn), null);
  const hasPrimary = Boolean(primary && primary.positive && primary.positive.trim());

  if (hasPrimary && idx === 0 && primary) {
    primary.seed = newSeed;
    await writeJsonAtomic(illusPrimaryPath(saveDir, turn), primary);
    return true;
  }

  const moreIdx = hasPrimary ? idx - 1 : idx;
  const more = await readJsonSafe<IllusBlock[]>(illusMorePath(saveDir, turn), []);
  if (Array.isArray(more) && moreIdx >= 0 && moreIdx < more.length) {
    more[moreIdx]!.seed = newSeed;
    await writeJsonAtomic(illusMorePath(saveDir, turn), more);
    return true;
  }
  return false;
}

async function buildIllusMaterial(saveDir: string, turn: number, userRole: string): Promise<{ body: string; looks: string }> {
  const body = (await readTextSafe(turnBodyPath(saveDir, turn))).trim();
  const present = (await readPresentNames(saveDir)).filter((n) => n && n !== userRole).slice(0, 4);
  const lookChunks: string[] = [];
  for (const name of present) {
    const visible = await renderLookForIllus(saveDir, name);
    if (visible) lookChunks.push(`### ${name}\n${visible}`);
  }
  return { body, looks: lookChunks.join('\n\n') };
}

/**
 * 自动单张插画导演（按面板 `插画: 普通/POV` 决定是否生成，落盘瞬间定死随机 seed）。
 */
export async function maybeRunAutoIllus(opts: {
  saveDir: string;
  turn: number;
  userRole: string;
  force?: boolean;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}): Promise<{ ran: boolean; summary: string; block?: IllusBlock }> {
  const panel = await readJsonSafe<Record<string, any>>(path.join(opts.saveDir, '面板.json'), {});
  const mode = String(panel['插画'] || '关').trim();
  if (!opts.force && mode !== '普通' && mode !== 'POV') {
    return { ran: false, summary: '自动插画已关闭' };
  }

  const { body, looks } = await buildIllusMaterial(opts.saveDir, opts.turn, opts.userRole);
  if (!body) return { ran: false, summary: '本轮无正文' };

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        '你是插画导演。从本轮正文中挑选最有画面张力的一幕，结合在场角色的「当前可见外观 TAG」，输出 1 个【插画】块（英文 Danbooru 标签风格）：\n' +
        '【插画】\n段: 段落序号(1起)\n说明: 一句中文画面描述\npositive: "场景、光影、镜头与氛围英文 tag"\nnegative_prompt: "需要避免的局部元素"\ncharacters:\n  - position: 中\n    prompt: "该角色可见外貌、表情与动作英文 tag"\n' +
        (mode === 'POV' ? '镜头要求：采用第一人称 POV 视角。' : '镜头要求：采用电影感第三人称构图。'),
    },
    {
      role: 'user',
      content: `<在场角色可见外观>\n${looks || '（暂无外观记录，按正文描写）'}\n</在场角色可见外观>\n\n<本轮正文>\n${body}\n</本轮正文>`,
    },
  ];

  let out = '';
  for await (const ev of runAgent({
    agentId: 'illus',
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

  const blocks = parseBlocks(out);
  const rawBlk = blocks['插画']?.[0] || out;
  const parsed = parseIllusBlock(rawBlk);
  if (!parsed) return { ran: false, summary: '未解析出有效插画提示词' };

  const saved = await savePrimaryIllus(opts.saveDir, opts.turn, parsed);
  return { ran: true, summary: `已定格第 ${saved['段']} 段插画（seed=${saved.seed}）`, block: saved };
}

/**
 * 手点生成 1~3 幕多张插画提示词（覆盖写入 `插画/T{N}_多.json`，不覆盖自动单张）。
 */
export async function generateMoreIllusBlocks(opts: {
  saveDir: string;
  turn: number;
  userRole: string;
  count?: number;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}): Promise<IllusBlock[]> {
  const count = Math.min(3, Math.max(1, Number(opts.count || 2)));
  const { body, looks } = await buildIllusMaterial(opts.saveDir, opts.turn, opts.userRole);
  if (!body) return [];

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        `你是插画导演。从本轮正文中挑选 ${count} 个不同时间阶段的画面，按顺序输出 ${count} 个【插画】块。\n` +
        '每个块含：段、说明、positive、negative_prompt、characters（含 position 与 prompt）。',
    },
    {
      role: 'user',
      content: `<在场角色可见外观>\n${looks || '（按正文描写）'}\n</在场角色可见外观>\n\n<本轮正文>\n${body}\n</本轮正文>`,
    },
  ];

  let out = '';
  for await (const ev of runAgent({
    agentId: 'illus',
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

  const blocks = parseBlocks(out);
  const parsedList: IllusBlock[] = [];
  for (const rawBlk of blocks['插画'] || []) {
    const p = parseIllusBlock(rawBlk);
    if (p) parsedList.push(p);
  }
  if (parsedList.length === 0) {
    const single = parseIllusBlock(out);
    if (single) parsedList.push(single);
  }
  return saveMoreIllus(opts.saveDir, opts.turn, parsedList.slice(0, count));
}

export interface VisualTaskContext {
  saveKey: string;
  saveDir: string;
  turn: number;
  userRole: string;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
}

/**
 * 轨 2 视觉队列：先设计师后插画，与轨 1 叙忆完全隔离；遇到 redo/rewind 自动掐断过期任务。
 */
export class VisualQueue {
  private readonly mutex = new KeyedMutex();
  private readonly active = new Map<string, { turn: number; stage: string; abort: AbortController }>();

  constructor(private readonly eventBus: TypedEventBus) {
    this.eventBus.on('turn:redo', ({ userHandle, saveId, turn }) => {
      const key = `${userHandle}::${saveId}`;
      const cur = this.active.get(key);
      if (cur && cur.turn === turn) cur.abort.abort();
    });
    this.eventBus.on('archive:rewound', ({ userHandle, saveId }) => {
      const key = `${userHandle}::${saveId}`;
      this.active.get(key)?.abort.abort();
    });
  }

  getActive(saveKey: string): { turn: number; stage: string } | null {
    const cur = this.active.get(saveKey);
    return cur ? { turn: cur.turn, stage: cur.stage } : null;
  }

  cancel(saveKey: string): boolean {
    const cur = this.active.get(saveKey);
    if (!cur) return false;
    cur.abort.abort();
    return true;
  }

  scheduleTurnVisual(ctx: VisualTaskContext): Promise<void> {
    return this.mutex.runExclusive(ctx.saveKey, async () => {
      const ac = new AbortController();
      this.active.set(ctx.saveKey, { turn: ctx.turn, stage: '设计师更新外观', abort: ac });
      try {
        await maybeRunDesigner({
          saveDir: ctx.saveDir,
          turn: ctx.turn,
          userRole: ctx.userRole,
          userDirs: ctx.userDirs,
          userNarramemRoot: ctx.userNarramemRoot,
          signal: ac.signal,
        }).catch(() => {});

        if (ac.signal.aborted) return;
        const cur = this.active.get(ctx.saveKey);
        if (cur) cur.stage = '插画导演构图';

        await maybeRunAutoIllus({
          saveDir: ctx.saveDir,
          turn: ctx.turn,
          userRole: ctx.userRole,
          userDirs: ctx.userDirs,
          userNarramemRoot: ctx.userNarramemRoot,
          signal: ac.signal,
        }).catch(() => {});
      } finally {
        if (this.active.get(ctx.saveKey)?.abort === ac) {
          this.active.delete(ctx.saveKey);
        }
      }
    });
  }
}
