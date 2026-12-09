import fs from 'node:fs/promises';
import path from 'node:path';
import { isBlankValue, parseBlocks, parseFields } from '@narramem/scribe-core';
import type { AgentTarget, ChatMessage } from '../gateway/types.js';
import { runAgent } from '../gateway/run-agent.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { readPresentNames, readSceneNow } from '../runtime/scribe-lander.js';
import { turnBodyPath } from '../runtime/snapshot-manager.js';

export const LOOK_DIR = '外观';
export const LOOK_SOLO = ['官方', '此刻', '身体', '头发', '脸', 'NSFW特征'] as const;
export const LOOK_SLOTS = ['特征', '上身', '下身', '腿脚', '内衣', '配饰'] as const;
export const LOOK_WORN = new Set<string>(['上身', '下身', '腿脚', '配饰']);
export const STATIC_LOCKABLE = new Set<string>(['官方', '身体', '头发', '脸', 'NSFW特征', '样子']);

export interface LookSlotValue {
  设计: string;
  可见: string;
}

export interface CharacterLookJson {
  官方?: string;
  此刻?: string;
  身体?: string;
  头发?: string;
  脸?: string;
  NSFW特征?: string;
  样子?: string;
  特征?: LookSlotValue;
  上身?: LookSlotValue;
  下身?: LookSlotValue;
  腿脚?: LookSlotValue;
  内衣?: LookSlotValue;
  配饰?: LookSlotValue;
  手改?: boolean;
  手改格?: string[];
  轮?: number;
  [key: string]: unknown;
}

export function lookPath(saveDir: string, name: string): string {
  const safe = name.replace(/[\\/]/g, '').trim();
  return path.join(saveDir, LOOK_DIR, `${safe}.json`);
}

export async function readLook(saveDir: string, name: string): Promise<CharacterLookJson> {
  return readJsonSafe<CharacterLookJson>(lookPath(saveDir, name), {});
}

export async function writeLook(saveDir: string, name: string, data: CharacterLookJson): Promise<void> {
  const p = lookPath(saveDir, name);
  await ensureDir(path.dirname(p));
  await writeJsonAtomic(p, data);
}

export async function listLookNames(saveDir: string): Promise<string[]> {
  const dir = path.join(saveDir, LOOK_DIR);
  if (!(await exists(dir))) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => e.name.replace(/\.json$/i, ''))
    .sort();
}

/**
 * 写手唯一允许看到的外观格：中文「样子」摘要，英文 TAG 永不污染写作上下文。
 */
export async function readLookSummaryForWriter(saveDir: string, name: string): Promise<string> {
  const data = await readLook(saveDir, name);
  return typeof data['样子'] === 'string' ? data['样子'].trim() : '';
}

/**
 * 玩家在前端手改外观 JSON，自动写入 `手改格` 锁，防止后续设计师覆盖用户调好的静态设定。
 */
export async function patchLookManually(
  saveDir: string,
  name: string,
  patch: Record<string, unknown>,
): Promise<CharacterLookJson> {
  const cleanName = (name || '').trim();
  if (!cleanName || cleanName.includes('/') || cleanName.includes('\\') || cleanName.startsWith('.')) {
    throw new Error('角色名不合法');
  }
  const data = await readLook(saveDir, cleanName);
  const touchedKeys: string[] = [];

  for (const [k, v] of Object.entries(patch || {})) {
    if ((LOOK_SOLO as readonly string[]).includes(k) || k === '样子') {
      const s = String(v ?? '').trim();
      if (s) data[k] = s;
      else delete data[k];
      touchedKeys.push(k);
    } else if ((LOOK_SLOTS as readonly string[]).includes(k) && v && typeof v === 'object') {
      const prev =
        data[k] && typeof data[k] === 'object' ? (data[k] as LookSlotValue) : { 设计: '', 可见: '' };
      const next: LookSlotValue = { ...prev };
      const obj = v as Record<string, unknown>;
      if ('设计' in obj) next['设计'] = String(obj['设计'] ?? '').trim();
      if ('可见' in obj) next['可见'] = String(obj['可见'] ?? '').trim();
      data[k] = next;
      touchedKeys.push(k);
    } else {
      throw new Error(`外观中不存在字段：${k}`);
    }
  }

  data['手改'] = true;
  const locked = new Set<string>(Array.isArray(data['手改格']) ? (data['手改格'] as string[]) : []);
  for (const k of touchedKeys) locked.add(k);
  data['手改格'] = [...locked].sort();

  await writeLook(saveDir, cleanName, data);
  return data;
}

/**
 * 落盘设计师输出的【外观·X】或开局【人物TAG·X】，严格尊重 `手改格` 锁。
 */
export async function landLookBlock(
  saveDir: string,
  turn: number,
  charName: string,
  body: string,
  initial = false,
): Promise<string> {
  const name = charName.trim();
  if (!name) return '';
  const f = parseFields(body);
  const data = await readLook(saveDir, name);
  const done: string[] = [];

  const manualLocks = !initial && Array.isArray(data['手改格']) ? new Set(data['手改格']) : new Set<string>();

  if ('此刻' in f && (isBlankValue(f['此刻']) || f['此刻']!.trim() === '原装')) {
    if ('此刻' in data) {
      delete data['此刻'];
      done.push('此刻');
    }
    delete f['此刻'];
  }

  for (const k of [...LOOK_SOLO, '样子']) {
    if (manualLocks.has(k) && STATIC_LOCKABLE.has(k)) continue;
    if (k in f && !isBlankValue(f[k]) && data[k] !== f[k]!.trim()) {
      data[k] = f[k]!.trim();
      done.push(k);
    }
  }

  for (const k of LOOK_SLOTS) {
    const slot: LookSlotValue =
      data[k] && typeof data[k] === 'object' ? { ...(data[k] as LookSlotValue) } : { 设计: '', 可见: '' };
    let changed = false;

    if (k in f && !isBlankValue(f[k])) {
      const val = f[k]!.trim();
      if (!manualLocks.has(k)) slot['设计'] = val;
      slot['可见'] = LOOK_WORN.has(k) || !initial ? val : '';
      changed = true;
    }
    if (!initial) {
      const dk = `${k}设计`;
      const vk = `${k}可见`;
      if (dk in f && !isBlankValue(f[dk]) && !manualLocks.has(k)) {
        slot['设计'] = f[dk]!.trim();
        changed = true;
      }
      if (vk in f) {
        const vv = f[vk]!.trim();
        slot['可见'] = isBlankValue(vv) ? '' : vv;
        changed = true;
      }
    }

    if (changed) {
      data[k] = slot;
      done.push(k);
    }
  }

  if (done.length === 0) return '';
  data['轮'] = turn;
  await writeLook(saveDir, name, data);
  return `外观/${name}.json（${done.join('、')}）`;
}

/**
 * 把某角色外观格式化为插画导演专用材料：**只暴露「可见」状态，绝不暴露被遮住的「设计」**。
 */
export async function renderLookForIllus(saveDir: string, name: string): Promise<string> {
  const d = await readLook(saveDir, name);
  if (!d || Object.keys(d).length === 0) return '';
  const lines: string[] = [];

  if (typeof d['官方'] === 'string' && d['官方'].trim()) {
    lines.push(`官方角色：${d['官方'].trim()}`);
    const now = typeof d['此刻'] === 'string' ? d['此刻'].trim() : '';
    lines.push(now ? `此刻（与原装差异）：${now}` : '此刻：原装');
  } else {
    for (const k of ['身体', '头发', '脸'] as const) {
      const v = d[k];
      if (typeof v === 'string' && v.trim()) lines.push(`${k}：${v.trim()}`);
    }
    for (const k of LOOK_SLOTS) {
      const slot = d[k];
      if (slot && typeof slot === 'object' && typeof slot['可见'] === 'string' && slot['可见'].trim()) {
        lines.push(`${k}（可见）：${slot['可见'].trim()}`);
      }
    }
  }

  if (typeof d['NSFW特征'] === 'string' && d['NSFW特征'].trim()) {
    lines.push(`NSFW特征（仅成人镜用）：${d['NSFW特征'].trim()}`);
  }
  return lines.join('\n');
}

export async function maybeRunDesigner(opts: {
  saveDir: string;
  turn: number;
  userRole: string;
  force?: boolean;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}): Promise<{ ran: boolean; summary: string; landed: string[] }> {
  const panel = await readJsonSafe<Record<string, any>>(path.join(opts.saveDir, '面板.json'), {});
  if (!opts.force && String(panel['设计师'] || '开').trim() === '关') {
    return { ran: false, summary: '设计师已关闭', landed: [] };
  }

  const body = (await readTextSafe(turnBodyPath(opts.saveDir, opts.turn))).trim();
  if (!body) return { ran: false, summary: '本轮无正文', landed: [] };

  const present = (await readPresentNames(opts.saveDir)).filter((n) => n && n !== opts.userRole);
  if (present.length === 0) return { ran: false, summary: '本轮无在场 NPC', landed: [] };

  const existingLooks: string[] = [];
  for (const name of present) {
    const d = await readLook(opts.saveDir, name);
    existingLooks.push(`### ${name}\n${JSON.stringify(d, null, 1)}`);
  }

  const sceneNow = await readSceneNow(opts.saveDir);
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        '你是后台角色外观设计师。根据本轮正文与当前场景，增量维护在场角色的外观状态（英文 Danbooru TAG + 一句中文「样子」给写手看）。\n' +
        '输出使用【外观·角色名】块，可写字段：身体、头发、脸、特征设计/特征可见、上身设计/上身可见、下身设计/下身可见、腿脚设计/腿脚可见、内衣设计/内衣可见、配饰设计/配饰可见、样子（中文一句话总结当前外观与着装）。\n' +
        '只写有变化或初次建档的字段；被脱掉/遮挡不可见的部位写「xxx可见：无」。',
    },
    {
      role: 'user',
      content:
        `<当前外观档案>\n${existingLooks.join('\n\n')}\n</当前外观档案>\n\n` +
        `<当前场景>\n${sceneNow}\n</当前场景>\n\n` +
        `<本轮正文>\n${body}\n</本轮正文>`,
    },
  ];

  let out = '';
  for await (const ev of runAgent({
    agentId: 'design',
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
  const landed: string[] = [];
  for (const [key, bodies] of Object.entries(blocks)) {
    if (!key.startsWith('外观·') && !key.startsWith('人物TAG·')) continue;
    const name = key.split('·', 2)[1]?.trim() || '';
    for (const b of bodies) {
      const label = await landLookBlock(opts.saveDir, opts.turn, name, b, false);
      if (label) landed.push(label);
    }
  }

  return {
    ran: true,
    summary: landed.length > 0 ? `更新外观：${landed.join('、')}` : '本轮外观无变化',
    landed,
  };
}
