import fs from 'node:fs/promises';
import path from 'node:path';
import { parseBlocks, setSection, XML_PERSONA_RE } from '@narramem/scribe-core';
import { namesIn, splitFront } from '@narramem/world-core';
import type { AgentTarget, ChatMessage } from '../gateway/types.js';
import { runAgent } from '../gateway/run-agent.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { exists, readTextSafe, writeAtomic } from '../kernel/storage-adapter.js';
import { turnBodyPath } from '../runtime/snapshot-manager.js';

export const PERSONA_UPGRADE_MIN_TURNS = 6;
export const PERSONA_UPGRADE_MAX_PER_TURN = 2;

export interface PersonaCandidate {
  name: string;
  turns: number[];
}

/**
 * 统计每个 NPC 在 `timeline/` 中的出场轮次（按 `joined` 或 `characters` 计），筛选 ≥6 轮且尚未拥有四层 XML 人设的角色。
 */
export async function findPersonaUpgradeCandidates(
  saveDir: string,
  userRole: string,
): Promise<PersonaCandidate[]> {
  const tlDir = path.join(saveDir, 'timeline');
  const charDir = path.join(saveDir, 'characters');
  if (!(await exists(tlDir)) || !(await exists(charDir))) return [];

  const counts = new Map<string, number[]>();
  const entries = await fs.readdir(tlDir, { withFileTypes: true });
  for (const e of entries) {
    if (!e.isFile()) continue;
    const m = /^T(\d{3,})\.md$/i.exec(e.name);
    if (!m) continue;
    const turn = Number.parseInt(m[1]!, 10);
    const raw = await readTextSafe(path.join(tlDir, e.name));
    const { meta } = splitFront(raw);
    const who = namesIn(meta.joined || meta.characters);
    for (const name of who) {
      if (!name || name === userRole) continue;
      if (!counts.has(name)) counts.set(name, []);
      counts.get(name)!.push(turn);
    }
  }

  const candidates: PersonaCandidate[] = [];
  for (const [name, turns] of counts.entries()) {
    if (turns.length < PERSONA_UPGRADE_MIN_TURNS) continue;
    const charPath = path.join(charDir, `${name}.md`);
    if (!(await exists(charPath))) continue;
    const content = await readTextSafe(charPath);
    if (XML_PERSONA_RE.test(content)) continue;
    candidates.push({ name, turns: turns.sort((a, b) => a - b) });
  }

  return candidates.sort((a, b) => b.turns.length - a.turns.length);
}

/**
 * 将模型产出的四层 XML 人设写回 `characters/{name}.md` 的 `## 人设` 节，未定项追加 `要你定.md`。
 */
export async function applyPersonaUpgrade(
  saveDir: string,
  charName: string,
  rawOutput: string,
): Promise<{ upgraded: boolean; questionsAdded: number }> {
  const charPath = path.join(saveDir, 'characters', `${charName}.md`);
  if (!(await exists(charPath))) return { upgraded: false, questionsAdded: 0 };

  const blocks = parseBlocks(rawOutput);
  const personaBody = (blocks['人设']?.[0] || rawOutput).trim();
  if (!personaBody) return { upgraded: false, questionsAdded: 0 };

  const oldChar = await readTextSafe(charPath);
  const nextChar = setSection(oldChar, '人设', personaBody);
  await writeAtomic(charPath, nextChar);

  let questionsAdded = 0;
  const qLines = (blocks['要你定'] || [])
    .flatMap((b) => b.split(/\r?\n/))
    .map((x) => x.trim())
    .filter((x) => x && x !== '无');

  if (qLines.length > 0) {
    const qPath = path.join(saveDir, '要你定.md');
    const oldQ = await readTextSafe(qPath);
    const block = `### ${charName}\n${qLines.map((x) => (x.startsWith('-') ? x : `- ${x}`)).join('\n')}\n`;
    await writeAtomic(qPath, `${oldQ.trim() ? oldQ.trimEnd() + '\n\n' : ''}${block}`);
    questionsAdded = qLines.length;
  }

  return { upgraded: true, questionsAdded };
}

export async function maybeRunPersonaUpgrade(opts: {
  saveDir: string;
  userRole: string;
  force?: boolean;
  userDirs?: StUserDirectories;
  userNarramemRoot?: string;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}): Promise<{ ran: boolean; summary: string }> {
  const candidates = await findPersonaUpgradeCandidates(opts.saveDir, opts.userRole);
  if (candidates.length === 0) {
    return { ran: false, summary: '暂无满 6 轮待升级人设角色' };
  }

  const batch = candidates.slice(0, PERSONA_UPGRADE_MAX_PER_TURN);
  const upgradedNames: string[] = [];

  for (const cand of batch) {
    const charCard = await readTextSafe(path.join(opts.saveDir, 'characters', `${cand.name}.md`));
    const memCard = await readTextSafe(path.join(opts.saveDir, '记忆', `${cand.name}.md`));
    const excerpts: string[] = [];
    for (const t of cand.turns.slice(-6)) {
      const b = (await readTextSafe(turnBodyPath(opts.saveDir, t))).trim();
      if (b) excerpts.push(`[T${String(t).padStart(3, '0')}]\n${b.slice(0, 1200)}`);
    }

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是后台角色深化师。请根据该角色已有的档案、记忆与历次出场片段，为其补写完整、立体的四层 XML 生境人设：\n' +
          '放在【人设】块下输出，包含：<人物_基本与外貌>、<人物_人物性情>、<人物_说话与习惯>、<人物_动机与底线> 四个 XML 节。\n' +
          '严禁编造与既成正文矛盾的设定；若某项关键背景正文未交代且需玩家拍板，列在【要你定】块中。',
      },
      {
        role: 'user',
        content:
          `目标角色：${cand.name}（已出场 ${cand.turns.length} 轮）\n\n` +
          `<现有档案>\n${charCard}\n</现有档案>\n\n` +
          `<历史记忆>\n${memCard || '（暂无）'}\n</历史记忆>\n\n` +
          `<近期出场片段>\n${excerpts.join('\n\n')}\n</近期出场片段>`,
      },
    ];

    let out = '';
    for await (const ev of runAgent({
      agentId: 'persona',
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

    const res = await applyPersonaUpgrade(opts.saveDir, cand.name, out);
    if (res.upgraded) upgradedNames.push(cand.name);
  }

  return {
    ran: upgradedNames.length > 0,
    summary: upgradedNames.length > 0 ? `已升级正式人设：${upgradedNames.join('、')}` : '未完成升级',
  };
}
