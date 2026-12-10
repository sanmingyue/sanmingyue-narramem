import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';

export const SNAP_KEEP = 60;

/** 纯单人 18 项核心状态快照部件（已移除联机专用目录） */
export const SNAP_PARTS = [
  'scene.md',
  'characters',
  'timeline',
  '记忆',
  '性爱',
  '连锁.md',
  '连锁',
  '知情.md',
  'pending.md',
  '要你定.md',
  '元指令.md',
  '变量.json',
  '卡存.json',
  '外观',
  '梦呓.md',
  '梦呓.签',
  '推进',
  '场外',
] as const;

const LEDGER_FILES = ['正文账.jsonl', '状态账.jsonl', '变量账.jsonl', '后台账.jsonl'] as const;

export function padTurn(turn: number): string {
  return `T${String(Math.max(0, Math.floor(turn))).padStart(3, '0')}`;
}

export function turnBodyPath(saveDir: string, turn: number): string {
  return path.join(saveDir, '正文', `${padTurn(turn)}.md`);
}

export function turnInputPath(saveDir: string, turn: number): string {
  return path.join(saveDir, '正文', `${padTurn(turn)}_输入.md`);
}

export function turnNarrPath(saveDir: string, turn: number): string {
  return path.join(saveDir, '正文', `${padTurn(turn)}_旁白.md`);
}

export async function listTurnNumbers(saveDir: string): Promise<number[]> {
  const dir = path.join(saveDir, '正文');
  if (!(await exists(dir))) return [];
  const entries = await fs.readdir(dir);
  const nums: number[] = [];
  for (const name of entries) {
    const m = /^T(\d{3,})\.md$/.exec(name);
    if (m) nums.push(Number.parseInt(m[1]!, 10));
  }
  return nums.sort((a, b) => a - b);
}

export async function nextTurnNumber(saveDir: string): Promise<number> {
  const nums = await listTurnNumbers(saveDir);
  return nums.length > 0 ? nums[nums.length - 1]! + 1 : 1;
}

// ============================================================================
// 信号前留底（正文样式.改 提前改变量时保护快照纯净）
// ============================================================================

export function preSignalVarPath(saveDir: string, turn: number): string {
  return path.join(saveDir, '快照', `.信号前_${padTurn(turn)}.json`);
}

export async function backupVarsBeforeSignal(saveDir: string, turn: number): Promise<void> {
  const varFile = path.join(saveDir, '变量.json');
  const dst = preSignalVarPath(saveDir, turn);
  if (await exists(varFile)) {
    await ensureDir(path.dirname(dst));
    const buf = await fs.readFile(varFile);
    await writeAtomic(dst, buf);
  }
}

// ============================================================================
// 18 项 60 轮滚动快照
// ============================================================================

export async function snapState(saveDir: string, turn: number): Promise<void> {
  const snapDir = path.join(saveDir, '快照', padTurn(turn));
  await fs.rm(snapDir, { recursive: true, force: true });
  await ensureDir(snapDir);

  const recordedParts: string[] = [];
  for (const part of SNAP_PARTS) {
    const src = path.join(saveDir, part);
    const dst = path.join(snapDir, part);
    if (part === '变量.json') {
      const preSig = preSignalVarPath(saveDir, turn);
      if (await exists(preSig)) {
        await writeAtomic(dst, await fs.readFile(preSig));
        recordedParts.push(part);
        continue;
      }
    }
    if (await exists(src)) {
      await fs.cp(src, dst, { recursive: true, force: true });
      recordedParts.push(part);
    }
  }

  await writeAtomic(path.join(snapDir, '.部件'), recordedParts.join('\n') + '\n');
  await writeAtomic(path.join(snapDir, '.拍于'), new Date().toISOString() + '\n');
  await fs.unlink(preSignalVarPath(saveDir, turn)).catch(() => {});

  // 滚动清理超过 SNAP_KEEP 轮的老快照
  const snapRoot = path.join(saveDir, '快照');
  const entries = await fs.readdir(snapRoot);
  const snaps = entries
    .map((n) => {
      const m = /^T(\d{3,})$/.exec(n);
      return m ? { name: n, num: Number.parseInt(m[1]!, 10) } : null;
    })
    .filter((x): x is { name: string; num: number } => Boolean(x))
    .sort((a, b) => a.num - b.num);
  if (snaps.length > SNAP_KEEP) {
    for (const old of snaps.slice(0, snaps.length - SNAP_KEEP)) {
      await fs.rm(path.join(snapRoot, old.name), { recursive: true, force: true });
    }
  }
}

export async function restoreState(saveDir: string, turn: number): Promise<boolean> {
  const snapDir = path.join(saveDir, '快照', padTurn(turn));
  if (!(await exists(snapDir))) return false;

  for (const part of SNAP_PARTS) {
    const dst = path.join(saveDir, part);
    const src = path.join(snapDir, part);
    await fs.rm(dst, { recursive: true, force: true });
    if (await exists(src)) {
      await fs.cp(src, dst, { recursive: true, force: true });
    }
  }
  return true;
}

// ============================================================================
// 多版本管理（版本/T{N}/{nth:02d}.md + meta.json）
// ============================================================================

export interface VersionMetaItem {
  n: number;
  ts: string;
  elapsedMs: number;
  chars: number;
  model: string;
  tier: number;
  stopDiagnosis: string;
}

export interface VersionMetaFile {
  current: number;
  list: VersionMetaItem[];
}

export async function saveVersion(
  saveDir: string,
  turn: number,
  bodyText: string,
  metaItem: Omit<VersionMetaItem, 'n' | 'ts' | 'chars'>,
): Promise<VersionMetaFile> {
  const verDir = path.join(saveDir, '版本', padTurn(turn));
  await ensureDir(verDir);
  const metaPath = path.join(verDir, 'meta.json');
  const meta = await readJsonSafe<VersionMetaFile>(metaPath, { current: 0, list: [] });

  const nth = meta.list.length > 0 ? Math.max(...meta.list.map((x) => x.n)) + 1 : 1;
  const verFile = path.join(verDir, `${String(nth).padStart(2, '0')}.md`);
  await writeAtomic(verFile, bodyText);
  await writeAtomic(turnBodyPath(saveDir, turn), bodyText);

  meta.list.push({
    n: nth,
    ts: new Date().toISOString(),
    chars: bodyText.trim().length,
    ...metaItem,
  });
  meta.current = nth;
  await writeJsonAtomic(metaPath, meta);
  return meta;
}

export async function listVersions(saveDir: string, turn: number): Promise<VersionMetaFile> {
  const metaPath = path.join(saveDir, '版本', padTurn(turn), 'meta.json');
  return readJsonSafe<VersionMetaFile>(metaPath, { current: 0, list: [] });
}

/**
 * 读取某一轮当前选中版本落盘时记录的真实档位（无记录时返回 0），用于补算历史轮次时还原原档位。
 */
export async function readTurnTier(saveDir: string, turn: number): Promise<number> {
  const info = await listVersions(saveDir, turn);
  const cur = info.current || 0;
  const hit = (info.list || []).find((row) => row.n === cur);
  return hit && hit.tier ? Number(hit.tier) : 0;
}

export async function pickVersion(saveDir: string, turn: number, nth: number): Promise<string> {
  const verDir = path.join(saveDir, '版本', padTurn(turn));
  const verFile = path.join(verDir, `${String(nth).padStart(2, '0')}.md`);
  if (!(await exists(verFile))) {
    throw new Error(`找不到 ${padTurn(turn)} 的第 ${nth} 版`);
  }
  const text = await fs.readFile(verFile, 'utf8');
  await writeAtomic(turnBodyPath(saveDir, turn), text);

  const metaPath = path.join(verDir, 'meta.json');
  const meta = await readJsonSafe<VersionMetaFile>(metaPath, { current: nth, list: [] });
  meta.current = nth;
  await writeJsonAtomic(metaPath, meta);

  await markStale(saveDir, turn, '换过版本');
  return text;
}

export async function dropVersions(saveDir: string, turn: number): Promise<void> {
  await fs.rm(path.join(saveDir, '版本', padTurn(turn)), { recursive: true, force: true });
}

// ============================================================================
// 待补状态 & 半截叙忆运行锁
// ============================================================================

function staleFilePath(saveDir: string): string {
  return path.join(saveDir, '版本', '需重算状态');
}

function runningScribePath(saveDir: string): string {
  return path.join(saveDir, '版本', '叙忆中');
}

export async function markScribeRunning(saveDir: string, turn: number): Promise<void> {
  await writeAtomic(runningScribePath(saveDir), `${turn}\n`);
}

export async function clearScribeRunning(saveDir: string): Promise<void> {
  await fs.unlink(runningScribePath(saveDir)).catch(() => {});
}

export async function recoverInterruptedScribe(saveDir: string): Promise<number | null> {
  const raw = (await readTextSafe(runningScribePath(saveDir))).trim();
  if (!raw) return null;
  const turn = Number.parseInt(raw, 10);
  await clearScribeRunning(saveDir);
  if (!Number.isNaN(turn) && turn > 0) {
    await markStale(saveDir, turn, '上次叙忆中断在半截');
    return turn;
  }
  return null;
}

export async function readStaleQueue(saveDir: string): Promise<Array<{ turn: number; why: string }>> {
  const raw = await readTextSafe(staleFilePath(saveDir));
  const out: Array<{ turn: number; why: string }> = [];
  for (const ln of raw.split(/\r?\n/)) {
    const m = /^(\d+)\s*(.*)$/.exec(ln.trim());
    if (m) out.push({ turn: Number.parseInt(m[1]!, 10), why: (m[2] || '').trim() });
  }
  return out.sort((a, b) => a.turn - b.turn);
}

export async function markStale(saveDir: string, turn: number, why: string): Promise<void> {
  const cur = await readStaleQueue(saveDir);
  const filtered = cur.filter((x) => x.turn !== turn);
  filtered.push({ turn, why });
  filtered.sort((a, b) => a.turn - b.turn);
  await writeAtomic(
    staleFilePath(saveDir),
    filtered.map((x) => `${x.turn} ${x.why}`.trim()).join('\n') + '\n',
  );
}

export async function clearStale(saveDir: string, turn: number): Promise<void> {
  const cur = await readStaleQueue(saveDir);
  const kept = cur.filter((x) => x.turn !== turn);
  if (kept.length === 0) {
    await fs.unlink(staleFilePath(saveDir)).catch(() => {});
  } else {
    await writeAtomic(
      staleFilePath(saveDir),
      kept.map((x) => `${x.turn} ${x.why}`.trim()).join('\n') + '\n',
    );
  }
}

// ============================================================================
// 账本追加与裁切、撤销（eraseTurn）、退回任意楼（rewindTo）
// ============================================================================

export async function appendLedger(
  saveDir: string,
  ledger: (typeof LEDGER_FILES)[number],
  entry: Record<string, unknown>,
): Promise<void> {
  const full = path.join(saveDir, ledger);
  await ensureDir(saveDir);
  await fs.appendFile(full, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, 'utf8');
}

async function trimLedgersAfter(saveDir: string, keepMaxTurn: number): Promise<void> {
  for (const name of LEDGER_FILES) {
    const full = path.join(saveDir, name);
    if (!(await exists(full))) continue;
    const raw = await fs.readFile(full, 'utf8');
    const kept: string[] = [];
    for (const ln of raw.split(/\r?\n/)) {
      const t = ln.trim();
      if (!t) continue;
      try {
        const obj = JSON.parse(t);
        const turnVal = Number(obj.turn ?? obj.轮 ?? 0);
        if (turnVal <= keepMaxTurn) kept.push(t);
      } catch {
        // drop malformed line
      }
    }
    await writeAtomic(full, kept.length > 0 ? kept.join('\n') + '\n' : '');
  }
}

async function removeTurnArtifacts(saveDir: string, turn: number): Promise<void> {
  const tag = padTurn(turn);
  const bodyDir = path.join(saveDir, '正文');
  if (await exists(bodyDir)) {
    for (const f of await fs.readdir(bodyDir)) {
      if (f.startsWith(`${tag}.`) || f.startsWith(`${tag}_`)) {
        await fs.unlink(path.join(bodyDir, f)).catch(() => {});
      }
    }
  }
  await dropVersions(saveDir, turn);
  await fs.unlink(path.join(saveDir, '插画', `${tag}.json`)).catch(() => {});
  await fs.unlink(path.join(saveDir, '插画', `${tag}_多.json`)).catch(() => {});
  await fs.unlink(path.join(saveDir, '推进', `${tag}.md`)).catch(() => {});
  await fs.rm(path.join(saveDir, '快照', tag), { recursive: true, force: true });
  await fs.unlink(preSignalVarPath(saveDir, turn)).catch(() => {});
  await clearStale(saveDir, turn);
}

/**
 * 撤销最新一轮（当这一轮没发生过）：恢复 `快照/T{N}`，删本轮全部产物与账本。
 */
export async function eraseTurn(saveDir: string, turn: number): Promise<void> {
  await restoreState(saveDir, turn);
  await removeTurnArtifacts(saveDir, turn);
  await trimLedgersAfter(saveDir, turn - 1);
}

/**
 * 退回至第 `targetTurn` 轮结算完的干净态：
 * 恢复 `快照/T{targetTurn + 1}`，递归删除所有 `> targetTurn` 的正文、版本、插画、快照与账本行。
 */
export async function rewindTo(saveDir: string, targetTurn: number): Promise<{ restored: boolean; removedTurns: number[] }> {
  const restored = await restoreState(saveDir, targetTurn + 1);
  const existing = await listTurnNumbers(saveDir);
  const toRemove = existing.filter((n) => n > targetTurn);
  for (const n of toRemove) {
    await removeTurnArtifacts(saveDir, n);
  }
  await trimLedgersAfter(saveDir, targetTurn);
  return { restored, removedTurns: toRemove };
}
