import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { sanitizeSegment } from '../kernel/paths.js';

export const MAX_FILE_VERSIONS = 30;
export const MAX_WRITE_BYTES = 400_000;
const ALLOWED_EXTS = new Set(['.md', '.json', '.html', '.css', '.js', '.mjs']);

export interface WriteCardChatMsg {
  ts: string;
  role: 'user' | 'assistant';
  content: string;
  actions?: Array<{ cmd: string; target: string; ok: boolean; detail: string }>;
  changedFiles?: string[];
  turnId?: number;
}

export interface StudioFileChange {
  relPath: string;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
}

export interface StudioTurnUndoRecord {
  turnId: number;
  ts: string;
  changes: StudioFileChange[];
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 严格写卡路径沙箱：
 * - 仅限当前卡目录内 `.md/.json/.html/.css/.js/.mjs`；
 * - 最多允许 2 层子目录（如 `面板脚本/index.js`）；
 * - 禁写 `..` 路径穿越与 `_原卡.json` / `_写卡历史` 系统内部目录（仅允许 `_卡片信息.json`）。
 */
export function resolveCardWritablePath(worldDir: string, relPath: string): { abs: string; normRel: string } {
  const norm = String(relPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!norm || norm.includes('..') || path.isAbsolute(norm)) {
    throw new Error(`非法写卡路径：${relPath}`);
  }
  const segs = norm.split('/').filter(Boolean);
  if (segs.length === 0 || segs.length > 3) {
    throw new Error(`路径层级超出允许范围（最多 2 层子目录）：${norm}`);
  }
  if (segs[0]!.startsWith('_') && norm !== '_卡片信息.json') {
    throw new Error(`禁止修改内部保留文件或目录：${norm}`);
  }
  const ext = path.extname(norm).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) {
    throw new Error(`不允许写入的文件扩展名 ${ext || '(无)'}（仅支持 md/json/html/css/js/mjs）`);
  }
  const root = path.resolve(worldDir);
  const abs = path.resolve(worldDir, norm);
  if (!abs.startsWith(root + path.sep)) {
    throw new Error(`路径越界：${relPath}`);
  }
  return { abs, normRel: norm };
}

/**
 * 写卡事务会话上下文：维护单次对话内的「写前必读 SHA-256 哈希锁」与本轮修改快照（支持按轮撤改）。
 */
export class CardWriteSession {
  private readonly readHashes = new Map<string, string>();
  readonly turnChanges: StudioFileChange[] = [];

  constructor(readonly worldDir: string) {}

  async listFiles(): Promise<Array<{ path: string; size: number; isPending: boolean }>> {
    const out: Array<{ path: string; size: number; isPending: boolean }> = [];
    if (!(await exists(this.worldDir))) return out;

    async function walk(dir: string, root: string) {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const e of entries) {
        if (e.name === '_写卡历史' || e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          await walk(full, root);
        } else if (e.isFile()) {
          const rel = path.relative(root, full).replace(/\\/g, '/');
          const st = await fs.stat(full);
          out.push({ path: rel, size: st.size, isPending: rel.startsWith('_待转化/') });
        }
      }
    }
    await walk(this.worldDir, this.worldDir);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * 读取文件并登记当前 SHA-256 哈希（写前必读锁凭据）。
   */
  async readFileForEdit(relPath: string): Promise<{ path: string; content: string; hash: string }> {
    const norm = String(relPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!norm || norm.includes('..')) throw new Error(`非法路径：${relPath}`);
    const abs = path.resolve(this.worldDir, norm);
    const root = path.resolve(this.worldDir);
    if (!abs.startsWith(root + path.sep) || !(await exists(abs))) {
      throw new Error(`文件不存在：${norm}`);
    }
    const content = await readTextSafe(abs);
    const hash = sha256Text(content);
    this.readHashes.set(norm, hash);
    return { path: norm, content, hash };
  }

  /**
   * 写入或新建文件：
   * - 若文件已存在，必须先经 `readFileForEdit` 读取且磁盘内容哈希未变（防未读覆写与外部手改冲突）；
   * - 写入前将旧内容归档到 `_写卡历史/`（保留最近 30 份版本）。
   */
  async writeFileGuarded(
    relPath: string,
    content: string,
    opts: { skipReadLock?: boolean } = {},
  ): Promise<{ path: string; created: boolean }> {
    if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) {
      throw new Error(`文件大小超出 400KB 上限：${relPath}`);
    }
    const { abs, normRel } = resolveCardWritablePath(this.worldDir, relPath);
    const existed = await exists(abs);
    let beforeContent = '';

    if (existed) {
      beforeContent = await readTextSafe(abs);
      if (!opts.skipReadLock) {
        const expectedHash = this.readHashes.get(normRel);
        if (!expectedHash) {
          throw new Error(`写前必读拦截：修改已有文件「${normRel}」前必须先执行《读:${normRel}》`);
        }
        const liveHash = sha256Text(beforeContent);
        if (liveHash !== expectedHash) {
          throw new Error(`哈希冲突拦截：「${normRel}」在读取后已被改动，请重新《读:${normRel}》后再写`);
        }
      }
      await this.archiveFileVersion(normRel, beforeContent);
    }

    await ensureDir(path.dirname(abs));
    await writeAtomic(abs, content);
    this.readHashes.set(normRel, sha256Text(content));
    this.turnChanges.push({ relPath: normRel, existedBefore: existed, beforeContent, afterContent: content });
    return { path: normRel, created: !existed };
  }

  async replaceSnippetGuarded(relPath: string, target: string, replacement: string): Promise<string> {
    const { normRel } = resolveCardWritablePath(this.worldDir, relPath);
    const { content } = await this.readFileForEdit(normRel);
    if (!target || !content.includes(target)) {
      throw new Error(`未在「${normRel}」中找到要替换的精确片段`);
    }
    const next = content.replace(target, replacement);
    await this.writeFileGuarded(normRel, next);
    return normRel;
  }

  async appendFileGuarded(relPath: string, addition: string): Promise<string> {
    const { abs, normRel } = resolveCardWritablePath(this.worldDir, relPath);
    const existed = await exists(abs);
    if (existed) {
      const { content } = await this.readFileForEdit(normRel);
      const next = `${content.trimEnd()}\n\n${addition.trim()}\n`;
      await this.writeFileGuarded(normRel, next);
    } else {
      await this.writeFileGuarded(normRel, `${addition.trim()}\n`);
    }
    return normRel;
  }

  async deleteFileGuarded(relPath: string): Promise<string> {
    const { abs, normRel } = resolveCardWritablePath(this.worldDir, relPath);
    if (!(await exists(abs))) throw new Error(`文件不存在：${normRel}`);
    const beforeContent = await readTextSafe(abs);
    const expectedHash = this.readHashes.get(normRel);
    if (!expectedHash) {
      throw new Error(`删前必读拦截：删除「${normRel}」前必须先执行《读:${normRel}》`);
    }
    await this.archiveFileVersion(normRel, beforeContent);
    await fs.unlink(abs);
    this.readHashes.delete(normRel);
    this.turnChanges.push({ relPath: normRel, existedBefore: true, beforeContent, afterContent: '' });
    return normRel;
  }

  private async archiveFileVersion(normRel: string, oldContent: string): Promise<void> {
    const safeKey = normRel.replace(/[/\\]/g, '__');
    const histDir = path.join(this.worldDir, '_写卡历史', safeKey);
    await ensureDir(histDir);
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}.bak`;
    await writeAtomic(path.join(histDir, stamp), oldContent);
    const files = (await fs.readdir(histDir)).sort();
    while (files.length > MAX_FILE_VERSIONS) {
      const oldest = files.shift();
      if (oldest) await fs.unlink(path.join(histDir, oldest)).catch(() => {});
    }
  }
}

export function studioChatLogPath(userNarramemRoot: string, worldName: string): string {
  return path.join(userNarramemRoot, 'write-card-chats', `${sanitizeSegment(worldName, 60)}.jsonl`);
}

export function studioUndoLogPath(userNarramemRoot: string, worldName: string): string {
  return path.join(userNarramemRoot, 'write-card-chats', `${sanitizeSegment(worldName, 60)}_undo.json`);
}

export async function readStudioChatHistory(userNarramemRoot: string, worldName: string): Promise<WriteCardChatMsg[]> {
  const raw = await readTextSafe(studioChatLogPath(userNarramemRoot, worldName));
  const out: WriteCardChatMsg[] = [];
  for (const ln of raw.split(/\r?\n/)) {
    if (!ln.trim()) continue;
    try {
      out.push(JSON.parse(ln) as WriteCardChatMsg);
    } catch {
      // skip
    }
  }
  return out;
}

export async function appendStudioChatMsg(
  userNarramemRoot: string,
  worldName: string,
  msg: WriteCardChatMsg,
): Promise<void> {
  const p = studioChatLogPath(userNarramemRoot, worldName);
  await ensureDir(path.dirname(p));
  await fs.appendFile(p, `${JSON.stringify(msg)}\n`, 'utf8');
}

export async function archiveAndClearStudioChat(
  userNarramemRoot: string,
  worldName: string,
): Promise<{ archived: boolean }> {
  const p = studioChatLogPath(userNarramemRoot, worldName || '_draft');
  if (!(await exists(p))) return { archived: false };
  const archiveDir = path.join(userNarramemRoot, 'write-card-chats', '_archived', sanitizeSegment(worldName || '_draft', 60));
  await ensureDir(archiveDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const raw = await readTextSafe(p);
  if (raw.trim()) {
    await writeAtomic(path.join(archiveDir, `${stamp}.jsonl`), raw);
  }
  await fs.unlink(p).catch(() => {});
  return { archived: Boolean(raw.trim()) };
}

export async function recordStudioUndoTurn(
  userNarramemRoot: string,
  worldName: string,
  changes: StudioFileChange[],
): Promise<number> {
  if (changes.length === 0) return 0;
  const p = studioUndoLogPath(userNarramemRoot, worldName);
  const stack = await readJsonSafe<StudioTurnUndoRecord[]>(p, []);
  const turnId = (stack.length > 0 ? stack[stack.length - 1]!.turnId : 0) + 1;
  stack.push({ turnId, ts: new Date().toISOString(), changes });
  await writeJsonAtomic(p, stack.slice(-30));
  return turnId;
}

/**
 * 撤回最近一次（或指定 turnId 之后的）写卡改动，100% 精准恢复文件原貌。
 */
export async function undoStudioChanges(
  userNarramemRoot: string,
  worldName: string,
  worldDir: string,
  targetTurnId?: number,
): Promise<{ undoneTurns: number; restoredFiles: string[] }> {
  const p = studioUndoLogPath(userNarramemRoot, worldName);
  const stack = await readJsonSafe<StudioTurnUndoRecord[]>(p, []);
  if (stack.length === 0) return { undoneTurns: 0, restoredFiles: [] };

  const restored = new Set<string>();
  let undoneTurns = 0;

  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    if (targetTurnId !== undefined && top.turnId < targetTurnId) break;
    stack.pop();
    undoneTurns += 1;

    // 逆序恢复该轮每一次文件变动
    for (let i = top.changes.length - 1; i >= 0; i--) {
      const ch = top.changes[i]!;
      const { abs } = resolveCardWritablePath(worldDir, ch.relPath);
      if (ch.existedBefore) {
        await ensureDir(path.dirname(abs));
        await writeAtomic(abs, ch.beforeContent);
      } else {
        await fs.unlink(abs).catch(() => {});
      }
      restored.add(ch.relPath);
    }

    if (targetTurnId === undefined) break; // 默认只撤最近一轮
  }

  await writeJsonAtomic(p, stack);
  return { undoneTurns, restoredFiles: [...restored] };
}
