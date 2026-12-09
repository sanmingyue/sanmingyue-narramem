import fs from 'node:fs/promises';
import path from 'node:path';
import { NarramemError } from '@narramem/shared';
import type { BodyStyleRule, WriterReminderRule } from '@narramem/vars-core';
import {
  NON_SETTING_DIRS,
  openingParts,
  parseStPngCard,
  parseWorldCardDoc,
  splitFront,
  subUser,
  type WorldCardDoc,
} from '@narramem/world-core';
import { sanitizeSegment } from '../kernel/paths.js';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { landAll } from '../runtime/scribe-lander.js';
import { padTurn, snapState, turnBodyPath, turnInputPath } from '../runtime/snapshot-manager.js';

export interface CardMetaJson {
  更新?: string;
  简介?: string;
  标签?: string[];
  作者?: string;
  世界书?: '程序挑' | string;
  正文样式?: BodyStyleRule[];
  写手提醒?: WriterReminderRule[];
  待转化标记?: string[];
}

export interface WorldSummary {
  name: string;
  cards: number;
  openings: string[];
  roles: Array<{ name: string; file: string; summary: string; holder: boolean }>;
  hasVars: boolean;
  summary: string;
  tags: string[];
  updated: string;
}

export async function readCardMeta(worldDir: string): Promise<CardMetaJson> {
  return readJsonSafe<CardMetaJson>(path.join(worldDir, '_卡片信息.json'), {});
}

export async function scanWorldCardFiles(worldDir: string): Promise<WorldCardDoc[]> {
  if (!(await exists(worldDir))) return [];
  const cardMeta = await readCardMeta(worldDir);
  const recursive = cardMeta['世界书'] === '程序挑';
  const out: WorldCardDoc[] = [];

  async function walk(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.name.startsWith('_') || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!recursive || NON_SETTING_DIRS.has(e.name)) continue;
        await walk(full);
      } else if (e.isFile() && e.name.endsWith('.md')) {
        const rel = path.relative(worldDir, full).replace(/\\/g, '/');
        const raw = await fs.readFile(full, 'utf8');
        out.push(parseWorldCardDoc(rel, raw));
      }
    }
  }

  await walk(worldDir);
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export async function listWorlds(userNarramemRoot: string): Promise<WorldSummary[]> {
  const worldsRoot = path.join(userNarramemRoot, 'worlds');
  if (!(await exists(worldsRoot))) return [];
  const dirs = await fs.readdir(worldsRoot, { withFileTypes: true });
  const rows: WorldSummary[] = [];

  for (const d of dirs) {
    if (!d.isDirectory() || d.name.startsWith('_') || d.name.startsWith('.')) continue;
    const worldDir = path.join(worldsRoot, d.name);
    const cards = await scanWorldCardFiles(worldDir);
    const meta = await readCardMeta(worldDir);
    const openings = cards.filter((c) => c.stem.startsWith('开场白_')).map((c) => c.stem);
    const roles = cards
      .filter((c) => c.playable && !c.stem.startsWith('开场白_'))
      .map((c) => ({
        name: c.name,
        file: c.relPath,
        summary: c.summary.slice(0, 60),
        holder: /\{\{\s*user\s*\}\}/i.test(c.name),
      }));

    rows.push({
      name: d.name,
      cards: cards.length,
      openings,
      roles,
      hasVars: cards.some((c) => c.type === '变量'),
      summary: String(meta['简介'] || '').trim(),
      tags: Array.isArray(meta['标签']) ? meta['标签'].map(String).slice(0, 8) : [],
      updated: String(meta['更新'] || ''),
    });
  }

  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export interface BootstrapSaveParams {
  worldName: string;
  userRole: string;
  roleSource?: string;
  openingName?: string;
  saveId?: string;
}

/**
 * 零 Token 建档引擎：
 * 1. 收集世界书所有卡的 `## 开局`，并将选中开场白的 `## 开局` 拼在末尾覆写默认值；
 * 2. 单向替换 `{{user}}` 为本局真实角色名（绝不修改世界书源盘）；
 * 3. 以 `turn=0` 调用 `landAll()` 瞬间落地 scene/timeline/characters/变量/外观；
 * 4. 写入 `正文/T000.md` 并拍下 `快照/T001` 干净基线。
 */
export async function bootstrapSave(
  userNarramemRoot: string,
  params: BootstrapSaveParams,
): Promise<{ saveId: string; saveDir: string; turn0Body: string; landed: string[] }> {
  const worldName = sanitizeSegment(params.worldName, 40);
  const userRole = String(params.userRole || '').trim();
  if (!userRole || /\{\{\s*user\s*\}\}/i.test(userRole)) {
    throw new NarramemError('INVALID_INPUT', '请提供有效的玩家角色名（不可为空或包含 {{user}}）', 400);
  }

  const worldDir = path.join(userNarramemRoot, 'worlds', worldName);
  if (!(await exists(worldDir))) {
    throw new NarramemError('NOT_FOUND', `找不到世界书：${worldName}`, 404);
  }

  const cards = await scanWorldCardFiles(worldDir);
  const openingCard =
    (params.openingName ? cards.find((c) => c.stem === params.openingName) : null) ||
    cards.find((c) => c.stem.startsWith('开场白_')) ||
    null;

  // 生成唯一存档 ID
  const savesRoot = path.join(userNarramemRoot, 'saves');
  await ensureDir(savesRoot);
  let saveId = params.saveId ? sanitizeSegment(params.saveId, 50) : '';
  if (!saveId) {
    let idx = 1;
    while (await exists(path.join(savesRoot, `${worldName}_${String(idx).padStart(2, '0')}`))) {
      idx++;
    }
    saveId = `${worldName}_${String(idx).padStart(2, '0')}`;
  }

  const saveDir = path.join(savesRoot, saveId);
  await ensureDir(saveDir);

  // 写 config.md 与默认面板.json
  const configLines = [
    '---',
    `name: ${saveId}`,
    `world_book: ${worldName}`,
    `user_role: ${userRole}`,
    ...(params.roleSource ? [`user_role_source: ${params.roleSource}`] : []),
    `created: ${new Date().toISOString()}`,
    '---',
    '',
  ];
  await writeAtomic(path.join(saveDir, 'config.md'), configLines.join('\n'));
  await writeJsonAtomic(path.join(saveDir, '面板.json'), {
    tier: 1,
    words: 0,
    插画: '关',
    张数: 1,
    设计师: '开',
  });

  // 合并全部 ## 开局（开场白的 ## 开局放最后覆盖默认）
  const openingBlocks: string[] = [];
  for (const c of cards) {
    if (c.stem.startsWith('开场白_')) continue;
    if (c.openingBlock) openingBlocks.push(c.openingBlock);
  }

  let turn0Body = '';
  let turn0Note = '';
  if (openingCard) {
    const rawOpen = await readTextSafe(path.join(worldDir, openingCard.relPath));
    const parsed = openingParts(rawOpen);
    turn0Body = subUser(parsed.body, userRole);
    turn0Note = subUser(parsed.note, userRole);
    if (parsed.openingBlock) openingBlocks.push(parsed.openingBlock);
  }

  if (turn0Body) {
    await writeAtomic(turnBodyPath(saveDir, 0), turn0Body.trimEnd() + '\n');
  }
  if (turn0Note) {
    await writeAtomic(turnInputPath(saveDir, 0), turn0Note.trimEnd() + '\n');
  }

  const combined = subUser(openingBlocks.join('\n\n'), userRole);
  const res = await landAll(saveDir, 0, combined, { userRole, worldDir });

  // 拍下 T001 前态干净快照（供第 1 轮撤销/重 roll 回退）
  await snapState(saveDir, 1);

  return { saveId, saveDir, turn0Body, landed: res.landed };
}

export interface StImportSummary {
  worldName: string;
  worldDir: string;
  readyToPlay: boolean;
  stats: {
    constantEntries: number;
    keywordEntries: number;
    disabledEntries: number;
    pendingConvertEntries: number;
    autoConvertedHideRegex: number;
    pendingScripts: number;
    openings: number;
  };
  legacyNotes: string[];
}

/**
 * 精准拆包 SillyTavern V2/V3 PNG 角色卡为叙忆标准目录世界书：
 * - 严格区分「常驻 (`always: true`)」与「关键词激活 (`tags: [...]`)」及「禁用归档 (`_已禁用条目/`)」；
 * - 含 EJS (`<%`) 或 MVU (`[initvar]`/`<UpdateVariable>`) 的条目自动隔离至 `_待转化/` 避免污染写手前缀；
 * - `regex_scripts` 自动分流：纯显示隐藏正则自动转为 `正文样式`（`藏: true`），HTML/JS 状态栏正则与 `tavern_helper` 脚本提取至 `_待转化/` 供 M11 一键改写；
 * - 纯文字/大世界书老卡拆完 1 秒即可直接用叙忆开玩。
 */
export async function importStPngToWorld(
  userNarramemRoot: string,
  pngBuffer: Buffer,
  targetWorldName?: string,
): Promise<StImportSummary> {
  const card = parseStPngCard(pngBuffer);
  const worldName = sanitizeSegment(targetWorldName || card.name || '导入卡片', 40);
  const worldDir = path.join(userNarramemRoot, 'worlds', worldName);
  await ensureDir(worldDir);

  await writeJsonAtomic(path.join(worldDir, '_原卡.json'), card.raw);

  const stats = {
    constantEntries: 0,
    keywordEntries: 0,
    disabledEntries: 0,
    pendingConvertEntries: 0,
    autoConvertedHideRegex: 0,
    pendingScripts: 0,
    openings: 0,
  };

  const bodyStyles: BodyStyleRule[] = [];
  const pendingFiles: string[] = [];

  // 1. 世界设定卡（常驻）
  if (card.scenario.trim()) {
    await writeAtomic(
      path.join(worldDir, '世界.md'),
      `---\ntype: 世界\nname: ${worldName}\nalways: true\n---\n${card.scenario.trim()}\n`,
    );
    stats.constantEntries += 1;
  }

  // 2. 主角色卡（常驻核心设定）
  const charBody = [card.description.trim(), card.personality.trim()].filter(Boolean).join('\n\n');
  if (charBody) {
    const charHasLegacy = /<%[_=-]?[\s\S]*?%>|\[initvar\]|<UpdateVariable>/i.test(charBody);
    await writeAtomic(
      path.join(worldDir, `${sanitizeSegment(card.name, 30)}.md`),
      `---\ntype: 角色\nname: ${card.name}\nsummary: ${card.name}\nalways: true\n---\n${charBody}\n`,
    );
    if (charHasLegacy) pendingFiles.push(`${sanitizeSegment(card.name, 30)}.md（含旧语法标记，建议在写卡工坊整理）`);
  }

  // 3. 开场白（first_mes + alternate_greetings 全部独立拆出）
  const greetings = [card.firstMes, ...card.alternateGreetings].filter((g) => g.trim());
  for (let i = 0; i < greetings.length; i++) {
    const label = i === 0 ? '01_默认' : `${String(i + 1).padStart(2, '0')}_备选`;
    await writeAtomic(
      path.join(worldDir, `开场白_${label}.md`),
      `---\ntype: 开场白\nname: ${label}\n---\n${greetings[i]!.trim()}\n`,
    );
    stats.openings += 1;
  }

  // 4. 内嵌 character_book 精准分流（常驻 / 关键词激活 / 禁用归档 / EJS·MVU隔离待转化）
  if (card.characterBook?.entries.length) {
    let idx = 1;
    for (const e of card.characterBook.entries) {
      const content = e.content.trim();
      if (!content) continue;
      const title = (e.comment || `条目${idx}`).replace(/[/\\<>:"|?*]/g, '_').slice(0, 32) || `条目${idx}`;
      const numPrefix = String(idx).padStart(3, '0');
      const isLegacyCode = /<%[_=-]?[\s\S]*?%>|\[initvar\]|<UpdateVariable>|stat_data|_\.set\s*\(/i.test(content);

      if (!e.enabled) {
        const dst = path.join(worldDir, '_已禁用条目', `${numPrefix}_${title}.md`);
        await ensureDir(path.dirname(dst));
        await writeAtomic(dst, `---\ntype: 条目\nname: ${title}\ntags: [${e.keys.join(', ')}]\n---\n${content}\n`);
        stats.disabledEntries += 1;
        idx++;
        continue;
      }

      if (isLegacyCode) {
        const rel = `_待转化/世界书_${numPrefix}_${title}.md`;
        const dst = path.join(worldDir, rel);
        await ensureDir(path.dirname(dst));
        await writeAtomic(dst, `---\n原常驻: ${e.constant ? 'true' : 'false'}\n原关键词: [${e.keys.join(', ')}]\n---\n${content}\n`);
        pendingFiles.push(rel);
        stats.pendingConvertEntries += 1;
        idx++;
        continue;
      }

      if (e.constant || e.keys.length === 0) {
        await writeAtomic(
          path.join(worldDir, `${numPrefix}_${title}.md`),
          `---\ntype: 世界\nname: ${title}\nalways: true\n---\n${content}\n`,
        );
        stats.constantEntries += 1;
      } else {
        await writeAtomic(
          path.join(worldDir, `${numPrefix}_${title}.md`),
          `---\ntype: 条目\nname: ${title}\ntags: [${e.keys.join(', ')}]\n---\n${content}\n`,
        );
        stats.keywordEntries += 1;
      }
      idx++;
    }
  }

  // 5. regex_scripts 分流：丢弃旧 MVU 清理正则、纯隐藏显示正则自动转 正文样式、HTML状态栏提取至 _待转化/
  const rawRegexes = Array.isArray((card.extensions as any)?.regex_scripts)
    ? ((card.extensions as any).regex_scripts as any[])
    : [];
  let rxIdx = 1;
  for (const r of rawRegexes) {
    if (!r || r.disabled) continue;
    const find = String(r.findRegex || '').trim();
    const rep = String(r.replaceString || '');
    const name = String(r.scriptName || `正则${rxIdx}`).replace(/[/\\<>:"|?*]/g, '_').slice(0, 28);
    if (!find) continue;

    // 跳过旧 MVU / 占位符清理正则（叙忆接管变量后不再需要）
    if (/updatevariable|update\(?:\s*variable|statusplaceholder/i.test(find)) {
      if (/<(html|style|script|div)/i.test(rep)) {
        const rel = `_待转化/界面正则_${rxIdx}_${name}.html`;
        await ensureDir(path.join(worldDir, '_待转化'));
        await writeAtomic(path.join(worldDir, rel), rep);
        pendingFiles.push(rel);
        stats.pendingScripts += 1;
      }
      rxIdx++;
      continue;
    }

    // 纯隐藏正则（不含 HTML/JS 且替换为空）-> 自动转为叙忆 正文样式.藏
    if (!rep.trim() && !/<(html|style|script)/i.test(find)) {
      // 剥除 /pattern/flags 外层斜杠
      const stripped = /^\/([\s\S]+)\/[gimsuy]*$/.exec(find)?.[1] || find;
      bodyStyles.push({ 认: stripped, 藏: true });
      stats.autoConvertedHideRegex += 1;
      rxIdx++;
      continue;
    }

    if (/<(html|style|script|div)/i.test(rep)) {
      const rel = `_待转化/界面正则_${rxIdx}_${name}.html`;
      await ensureDir(path.join(worldDir, '_待转化'));
      await writeAtomic(path.join(worldDir, rel), rep);
      pendingFiles.push(rel);
      stats.pendingScripts += 1;
    }
    rxIdx++;
  }

  // 6. tavern_helper 脚本提取至 _待转化/
  const helperRaw = (card.extensions as any)?.tavern_helper || (card.extensions as any)?.TavernHelper_scripts || [];
  const helperScripts: any[] = [];
  if (Array.isArray(helperRaw)) {
    for (const item of helperRaw) {
      if (Array.isArray(item) && item[0] === 'scripts' && Array.isArray(item[1])) helperScripts.push(...item[1]);
      else if (item && typeof item === 'object' && item.content) helperScripts.push(item);
    }
  }
  for (let i = 0; i < helperScripts.length; i++) {
    const s = helperScripts[i]!;
    const sname = String(s.name || s.id || `脚本${i + 1}`).replace(/[/\\<>:"|?*]/g, '_').slice(0, 28);
    const rel = `_待转化/脚本_${i + 1}_${sname}.js`;
    await ensureDir(path.join(worldDir, '_待转化'));
    await writeAtomic(path.join(worldDir, rel), String(s.content || ''));
    pendingFiles.push(rel);
    stats.pendingScripts += 1;
  }

  const readyToPlay = stats.pendingConvertEntries === 0 && stats.pendingScripts === 0;
  await writeJsonAtomic(path.join(worldDir, '_卡片信息.json'), {
    更新: new Date().toISOString().slice(0, 10),
    简介: `${card.name}（ST ${card.spec.toUpperCase()} 导入：常驻 ${stats.constantEntries} · 关键词 ${stats.keywordEntries} · 开场白 ${stats.openings}）`,
    标签: ['ST导入', ...(readyToPlay ? ['即刻可玩'] : ['待转化'])],
    世界书: '程序挑',
    ...(bodyStyles.length > 0 ? { 正文样式: bodyStyles } : {}),
    待转化标记: card.legacyFeatures.notes,
  });

  await writeJsonAtomic(path.join(worldDir, '_导入报告.json'), {
    sourceSpec: card.spec,
    cardName: card.name,
    readyToPlay,
    stats,
    pendingFiles,
    legacyNotes: card.legacyFeatures.notes,
    importedAt: new Date().toISOString(),
  });

  return { worldName, worldDir, readyToPlay, stats, legacyNotes: card.legacyFeatures.notes };
}

export async function readSaveConfig(saveDir: string): Promise<{
  name: string;
  worldBook: string;
  userRole: string;
  roleSource: string;
}> {
  const raw = await readTextSafe(path.join(saveDir, 'config.md'));
  const { meta } = splitFront(raw);
  return {
    name: String(meta.name || path.basename(saveDir)),
    worldBook: String(meta.world_book || ''),
    userRole: String(meta.user_role || '玩家'),
    roleSource: String(meta.user_role_source || ''),
  };
}
