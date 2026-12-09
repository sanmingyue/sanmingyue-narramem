import fs from 'node:fs/promises';
import path from 'node:path';
import { keepOnlyBlocks, parseBlocks } from '@narramem/scribe-core';
import type { AgentTarget, ChatMessage } from '../gateway/types.js';
import { runAgent } from '../gateway/run-agent.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { landAll, readPresentNames, readSceneNow } from '../runtime/scribe-lander.js';
import { scanWorldCardFiles } from '../world/world-service.js';

export const ADVANCE_MAX_CONTINUE = 3;

export interface OffscreenEntry {
  ts: string;
  turn: number;
  title: string;
  body: string;
}

export interface OffscreenIndex {
  characters: Record<string, { count: number; lastTurn: number; updatedAt: string }>;
}

export interface BedLayerSummary {
  currentScene: string;
  characters: Array<{
    name: string;
    overview: string;
    parts: Array<{ part: string; content: string }>;
  }>;
}

/**
 * 场外推进安全过滤：硬拦截所有针对「在场人物」与「玩家本人」的【角色·X】与变量行，
 * 确保离场后台线绝不越界污染当前正面对话的舞台状态。
 */
export function filterOffscreenAdvanceOutput(
  rawText: string,
  blockedNames: readonly string[],
): { safeText: string; blocked: string[] } {
  const blockedSet = new Set(blockedNames.map((x) => x.trim()).filter(Boolean));
  const blockedHits: string[] = [];

  // 只允许交出角色更新、连锁、知情、变量等离场块
  const candidate = keepOnlyBlocks(rawText, ['角色·', '记忆·', '关系网·', '连锁', '知情', '变量']);
  const blocks = parseBlocks(candidate);
  const keptBlocks: string[] = [];

  for (const [key, bodies] of Object.entries(blocks)) {
    if (key.startsWith('角色·') || key.startsWith('记忆·') || key.startsWith('关系网·')) {
      const name = key.split('·', 2)[1]?.trim() || '';
      if (blockedSet.has(name)) {
        blockedHits.push(key);
        continue;
      }
      for (const b of bodies) keptBlocks.push(`【${key}】\n${b}`);
      continue;
    }

    if (key === '变量') {
      const safeVarLines: string[] = [];
      for (const b of bodies) {
        for (const ln of b.split(/\r?\n/)) {
          const t = ln.trim();
          if (!t) continue;
          const touchesBlocked = [...blockedSet].some(
            (name) => t.includes(`.${name}.`) || t.includes(`.${name}:`) || t.includes(`.${name} `) || t.startsWith(`${name}.`),
          );
          if (touchesBlocked) {
            blockedHits.push(`变量:${t}`);
          } else {
            safeVarLines.push(t);
          }
        }
      }
      if (safeVarLines.length > 0) {
        keptBlocks.push(`【变量】\n${safeVarLines.join('\n')}`);
      }
      continue;
    }

    for (const b of bodies) keptBlocks.push(`【${key}】\n${b}`);
  }

  return { safeText: keptBlocks.join('\n\n'), blocked: blockedHits };
}

/**
 * 场外推进（由世界书 `type: 推进` 卡片激活）：支持 `【完】` 断尾自动续写（最多 3 次）与在场硬拦截。
 */
export async function maybeRunAdvance(opts: {
  saveDir: string;
  worldDir: string;
  turn: number;
  userRole: string;
  force?: boolean;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}): Promise<{ ran: boolean; summary: string; blocked: string[] }> {
  const panel = await readJsonSafe<Record<string, any>>(path.join(opts.saveDir, '面板.json'), {});
  if (!opts.force && panel['推进'] === '关') {
    return { ran: false, summary: '场外推进已关闭', blocked: [] };
  }

  const cards = await scanWorldCardFiles(opts.worldDir);
  const advCards = cards.filter((c) => c.type === '推进');
  if (advCards.length === 0) {
    return { ran: false, summary: '当前世界书未配置 type: 推进 卡片', blocked: [] };
  }

  const present = await readPresentNames(opts.saveDir);
  const blockedNames = [...new Set([...present, opts.userRole].filter(Boolean))];
  const sceneNow = await readSceneNow(opts.saveDir);
  const rulesText = advCards.map((c) => c.staticBody).join('\n\n');

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        '你是后台场外推进引擎。仅推进当前**不在场**的离场人物与暗线动向，严禁触碰在场人物和玩家本人。\n' +
        '输出使用标准叙忆块（【角色·离场人名】/【连锁】/【变量】），写完后在末尾另起一行输出 `【完】`。',
    },
    {
      role: 'user',
      content:
        `当前在场禁碰名单：${blockedNames.join('、')}\n\n` +
        `<推进规则>\n${rulesText}\n</推进规则>\n\n` +
        `<当前主舞台场景>\n${sceneNow}\n</当前主舞台场景>`,
    },
  ];

  let combinedRaw = '';
  for (let attempt = 0; attempt <= ADVANCE_MAX_CONTINUE; attempt++) {
    let chunk = '';
    for await (const ev of runAgent({
      agentId: 'advance',
      userDirs: opts.userDirs,
      userDataRoot: opts.userNarramemRoot,
      targetOverride: opts.targetOverride,
      messages,
      toolRounds: 0,
      signal: opts.signal,
    })) {
      if (ev.type === 'error') throw new Error(ev.text);
      if (ev.type === 'result') chunk = ev.body;
    }
    if (!chunk.trim()) break;
    combinedRaw += (combinedRaw ? '\n' : '') + chunk;
    if (combinedRaw.includes('【完】')) break;
    messages.push({ role: 'assistant', content: chunk });
    messages.push({ role: 'user', content: '未检测到【完】结尾，请从中断处继续写完并标注【完】。' });
  }

  const { safeText, blocked } = filterOffscreenAdvanceOutput(combinedRaw, blockedNames);
  if (!safeText.trim()) {
    return { ran: true, summary: `场外推进无有效离场改动（拦截 ${blocked.length} 项）`, blocked };
  }

  const landed = await landAll(opts.saveDir, opts.turn, safeText, {
    userRole: opts.userRole,
    worldDir: opts.worldDir,
  });
  return {
    ran: true,
    summary: `场外推进落盘 ${landed.landed.length} 项（硬拦截 ${blocked.length} 项在场/玩家操作）`,
    blocked,
  };
}

/**
 * 场外写手 / 风月录（由世界书 `type: 场外` 卡片激活）：产独立第二正文流 `场外/{名}.jsonl` + `_索引.json`。
 */
export async function maybeRunOffwriter(opts: {
  saveDir: string;
  worldDir: string;
  turn: number;
  userRole: string;
  force?: boolean;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}): Promise<{ ran: boolean; summary: string }> {
  const panel = await readJsonSafe<Record<string, any>>(path.join(opts.saveDir, '面板.json'), {});
  if (!opts.force && panel['场外'] === '关') {
    return { ran: false, summary: '场外写手已关闭' };
  }

  const cards = await scanWorldCardFiles(opts.worldDir);
  const offCards = cards.filter((c) => c.type === '场外');
  if (offCards.length === 0) {
    return { ran: false, summary: '当前世界书未配置 type: 场外 卡片' };
  }

  const present = new Set([...(await readPresentNames(opts.saveDir)), opts.userRole]);
  const charDir = path.join(opts.saveDir, 'characters');
  const allChars = (await exists(charDir))
    ? (await fs.readdir(charDir)).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/i, ''))
    : [];
  const offChars = allChars.filter((n) => !present.has(n));
  if (offChars.length === 0) {
    return { ran: false, summary: '当前无离场角色可写场外故事' };
  }

  const targetChar = offChars[opts.turn % offChars.length]!;
  const charMd = await readTextSafe(path.join(charDir, `${targetChar}.md`));
  const ruleText = offCards.map((c) => c.staticBody).join('\n\n');

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: '你是场外写手，专门为当前不在主舞台的离场角色撰写独立短幕（300~700字），首行写标题，其余为沉浸式叙事正文。',
    },
    {
      role: 'user',
      content: `主角：${targetChar}\n\n<场外写手规则>\n${ruleText}\n</场外写手规则>\n\n<角色档案>\n${charMd.slice(0, 2500)}\n</角色档案>`,
    },
  ];

  let body = '';
  for await (const ev of runAgent({
    agentId: 'offwriter',
    userDirs: opts.userDirs,
    userDataRoot: opts.userNarramemRoot,
    targetOverride: opts.targetOverride,
    messages,
    toolRounds: 0,
    signal: opts.signal,
  })) {
    if (ev.type === 'error') throw new Error(ev.text);
    if (ev.type === 'result') body = ev.body.trim();
  }

  if (!body) return { ran: false, summary: '场外写手返回空内容' };
  const lines = body.split(/\r?\n/);
  const title = (lines[0] || `${targetChar}·场外幕`).replace(/^#+\s*/, '').trim().slice(0, 40);
  const storyBody = lines.slice(1).join('\n').trim() || body;

  const offDir = path.join(opts.saveDir, '场外');
  await ensureDir(offDir);
  const entry: OffscreenEntry = {
    ts: new Date().toISOString(),
    turn: opts.turn,
    title,
    body: storyBody,
  };
  await fs.appendFile(path.join(offDir, `${targetChar}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8');

  const idxPath = path.join(offDir, '_索引.json');
  const idx = await readJsonSafe<OffscreenIndex>(idxPath, { characters: {} });
  const prev = idx.characters[targetChar] || { count: 0, lastTurn: 0, updatedAt: '' };
  idx.characters[targetChar] = {
    count: prev.count + 1,
    lastTurn: opts.turn,
    updatedAt: entry.ts,
  };
  await writeJsonAtomic(idxPath, idx);

  return { ran: true, summary: `已生成「${targetChar}」场外幕：《${title}》` };
}

export async function readOffscreenIndex(saveDir: string): Promise<OffscreenIndex> {
  return readJsonSafe<OffscreenIndex>(path.join(saveDir, '场外', '_索引.json'), { characters: {} });
}

export async function readOffscreenEntries(
  saveDir: string,
  charName: string,
  page = 1,
  pageSize = 20,
): Promise<{ total: number; page: number; items: OffscreenEntry[] }> {
  const safeName = charName.replace(/[\\/]/g, '').trim();
  const raw = await readTextSafe(path.join(saveDir, '场外', `${safeName}.jsonl`));
  const all: OffscreenEntry[] = [];
  for (const ln of raw.split(/\r?\n/)) {
    if (!ln.trim()) continue;
    try {
      all.push(JSON.parse(ln) as OffscreenEntry);
    } catch {
      // skip
    }
  }
  const reversed = all.reverse();
  const start = Math.max(0, (page - 1) * pageSize);
  return {
    total: reversed.length,
    page,
    items: reversed.slice(start, start + pageSize),
  };
}

/**
 * 读取性爱三层表（`性爱/当前.md` + `性爱/{名}.md` + `性爱/{名}/{部位}.md`）供前端抽屉查看。
 */
export async function readBedLayers(saveDir: string): Promise<BedLayerSummary> {
  const bedDir = path.join(saveDir, '性爱');
  if (!(await exists(bedDir))) {
    return { currentScene: '', characters: [] };
  }
  const currentScene = (await readTextSafe(path.join(bedDir, '当前.md'))).trim();
  const entries = await fs.readdir(bedDir, { withFileTypes: true });
  const charNames = new Set<string>();
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith('.md') && e.name !== '当前.md') {
      charNames.add(e.name.replace(/\.md$/i, ''));
    } else if (e.isDirectory()) {
      charNames.add(e.name);
    }
  }

  const characters: BedLayerSummary['characters'] = [];
  for (const name of [...charNames].sort()) {
    const overview = (await readTextSafe(path.join(bedDir, `${name}.md`))).trim();
    const partsDir = path.join(bedDir, name);
    const parts: Array<{ part: string; content: string }> = [];
    if (await exists(partsDir)) {
      const pEntries = await fs.readdir(partsDir, { withFileTypes: true });
      for (const pe of pEntries) {
        if (!pe.isFile() || !pe.name.endsWith('.md')) continue;
        parts.push({
          part: pe.name.replace(/\.md$/i, ''),
          content: (await readTextSafe(path.join(partsDir, pe.name))).trim(),
        });
      }
    }
    characters.push({ name, overview, parts });
  }

  return { currentScene, characters };
}
