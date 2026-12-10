import fs from 'node:fs/promises';
import path from 'node:path';
import { COMPACT_FIELDS, parseBlocks, parseFields } from '@narramem/scribe-core';
import type { AgentTarget, ChatMessage } from '../gateway/types.js';
import { runAgent } from '../gateway/run-agent.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { ensureDir, exists, readTextSafe, writeAtomic } from '../kernel/storage-adapter.js';

export const COMPACT_CHAR_THRESHOLD = 15_000;
export const COMPACT_KEEP_RECENT = 10;
export const COMPACT_MIN_COLD_TURNS = 5;

export interface TimelineEntryFile {
  file: string;
  turn: number;
  content: string;
}

export async function listSingleTurnTimelines(saveDir: string): Promise<TimelineEntryFile[]> {
  const tlDir = path.join(saveDir, 'timeline');
  if (!(await exists(tlDir))) return [];
  const entries = await fs.readdir(tlDir, { withFileTypes: true });
  const out: TimelineEntryFile[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const m = /^T(\d{3,})\.md$/i.exec(e.name);
    if (!m) continue;
    const turn = Number.parseInt(m[1]!, 10);
    const content = await readTextSafe(path.join(tlDir, e.name));
    out.push({ file: e.name, turn, content });
  }
  return out.sort((a, b) => a.turn - b.turn);
}

/**
 * 仅统计尚未压缩的热单轮时间线字数（排除 T000 开场与已压缩历史区间文件），
 * 防止百轮长局因已归档区间字数超阈值而退化为每 5~6 轮反复重压。
 */
export function uncompactedTimelineChars(singles: TimelineEntryFile[]): number {
  let sum = 0;
  for (const item of singles) {
    if (item.turn > 0) sum += item.content.length;
  }
  return sum;
}

export async function totalTimelineChars(saveDir: string): Promise<number> {
  const tlDir = path.join(saveDir, 'timeline');
  if (!(await exists(tlDir))) return 0;
  const entries = await fs.readdir(tlDir, { withFileTypes: true });
  let sum = 0;
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md')) continue;
    const txt = await readTextSafe(path.join(tlDir, e.name));
    sum += txt.length;
  }
  return sum;
}

/**
 * 将压缩摘要写入 `timeline/{from}-{to}.md` 并把已压缩的单轮原件归档至 `timeline/原件/`（永不丢原件）。
 */
export async function applyCompactResult(
  saveDir: string,
  coldEntries: TimelineEntryFile[],
  summaryMarkdown: string,
): Promise<{ rangeFile: string; archivedCount: number }> {
  if (coldEntries.length === 0) {
    return { rangeFile: '', archivedCount: 0 };
  }
  const from = String(coldEntries[0]!.turn).padStart(4, '0');
  const to = String(coldEntries[coldEntries.length - 1]!.turn).padStart(4, '0');
  const rangeFile = `${from}-${to}.md`;

  const tlDir = path.join(saveDir, 'timeline');
  const archiveDir = path.join(tlDir, '原件');
  await ensureDir(archiveDir);

  // 如果模型输出了【压缩】块则格式化，否则直接保存整理后的正文
  const blocks = parseBlocks(summaryMarkdown);
  let body = summaryMarkdown.trim();
  if ((blocks['压缩'] || []).length > 0) {
    const formatted: string[] = [];
    for (const blk of blocks['压缩']!) {
      const f = parseFields(blk, COMPACT_FIELDS);
      const head = f['轮次'] || f['时间'] || '片段';
      const lines = [
        `### ${head}`,
        f['时间'] ? `- 时间：${f['时间']}` : '',
        f['地点'] ? `- 地点：${f['地点']}` : '',
        f['在场'] ? `- 在场：${f['在场']}` : '',
        f['事件'] ? `- 事件：${f['事件']}` : '',
        f['因'] ? `- 因：${f['因']}` : '',
        f['果'] ? `- 果：${f['果']}` : '',
      ].filter(Boolean);
      formatted.push(lines.join('\n'));
    }
    if (formatted.length > 0) body = formatted.join('\n\n');
  }

  const doc = [
    '---',
    `range: ${from}-${to}`,
    `turns: ${coldEntries.length}`,
    `compacted_at: ${new Date().toISOString()}`,
    '---',
    '',
    `# 时间线摘要（T${from} ~ T${to}）`,
    '',
    body,
    '',
  ].join('\n');

  await writeAtomic(path.join(tlDir, rangeFile), doc);

  for (const item of coldEntries) {
    const src = path.join(tlDir, item.file);
    const dst = path.join(archiveDir, item.file);
    if (await exists(src)) {
      await fs.rename(src, dst).catch(async () => {
        await fs.copyFile(src, dst);
        await fs.unlink(src);
      });
    }
  }

  return { rangeFile, archivedCount: coldEntries.length };
}

export async function maybeRunCompact(opts: {
  saveDir: string;
  force?: boolean;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}): Promise<{ ran: boolean; summary: string }> {
  const singles = (await listSingleTurnTimelines(opts.saveDir)).filter((x) => x.turn > 0);
  const hotChars = uncompactedTimelineChars(singles);
  const coldCount = singles.length - COMPACT_KEEP_RECENT;

  if (!opts.force) {
    if (hotChars < COMPACT_CHAR_THRESHOLD || coldCount < COMPACT_MIN_COLD_TURNS) {
      return {
        ran: false,
        summary: `未达压缩阈值（未压缩单轮 ${hotChars} 字，热轮外 ${Math.max(0, coldCount)} 轮）`,
      };
    }
  }
  const coldEntries = singles.slice(0, Math.max(0, opts.force ? Math.max(1, coldCount) : coldCount));
  if (coldEntries.length === 0) {
    return { ran: false, summary: '热轮之外暂无可压缩单轮' };
  }

  const rawMaterial = coldEntries.map((x) => `## ${x.file}\n${x.content}`).join('\n\n');
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        '你是时间线压缩员。把多轮单轮时间线合并压缩成精炼的关键事件段，保留人物、时间、地点、重要因果和未解伏笔，字数压缩到原来的 25%~35%。\n' +
        '可按事件段输出若干【压缩】块（含 轮次/时间/地点/在场/事件/因/果 字段）。',
    },
    { role: 'user', content: rawMaterial },
  ];

  let out = '';
  for await (const ev of runAgent({
    agentId: 'compact',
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

  if (!out.trim()) return { ran: false, summary: '压缩模型返回空结果' };
  const res = await applyCompactResult(opts.saveDir, coldEntries, out);
  return { ran: true, summary: `已归档 ${res.archivedCount} 轮至 ${res.rangeFile}` };
}
