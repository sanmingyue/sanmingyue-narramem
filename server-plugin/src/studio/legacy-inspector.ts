/**
 * 叙忆（Narramem）ST 老卡可视化分步移植分析器与 0-Token 确定性转换器
 * - 零 LLM 消耗拆解 `_原卡.json`，把大卡拆成 5 个独立可视阶段（基础与开场 / 世界书 / 变量体系 / 前端与正则 / 体检收尾）；
 * - 为每个条目与脚本精确统计字数与估算 Token，杜绝一次性丢给 AI 导致上下文爆炸反复失败；
 * - 支持纯文本基础设定、勾选的世界书条目、原卡 regex_scripts 全部 0-Token 确定性直转落盘；
 * - 支持按模块/按勾选小批量送 AI 精转（每次只喂选中的片段，绝不撑爆 Token）。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeStRegexScript, type StRegexScript } from '@narramem/prompt-core';
import { sanitizeSegment } from '../kernel/paths.js';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { auditWorldCard } from './card-auditor.js';

export type LegacyStageId = 'basics' | 'lorebook' | 'variables' | 'frontend' | 'finalize';

export interface LegacyBasicOpeningItem {
  index: number;
  label: string;
  chars: number;
  estTokens: number;
  preview: string;
  targetFile: string;
  converted: boolean;
  hasOpeningBlock: boolean;
}

export interface LegacyLorebookItem {
  index: number;
  title: string;
  keys: string[];
  constant: boolean;
  enabled: boolean;
  chars: number;
  estTokens: number;
  category: 'clean_constant' | 'clean_keyword' | 'legacy_mvu_ejs' | 'disabled';
  preview: string;
  content: string;
  convertedFile: string;
  pendingFile: string;
}

export interface LegacyVariableSource {
  id: string;
  sourceKind: 'lorebook' | 'character' | 'pending_file';
  title: string;
  fileRef: string;
  chars: number;
  estTokens: number;
  signals: string[];
  preview: string;
  content: string;
}

export interface LegacyFrontendItem {
  id: string;
  kind: 'regex_html' | 'regex_beautify' | 'regex_hide' | 'helper_script';
  name: string;
  regexIndex?: number;
  chars: number;
  estTokens: number;
  pendingFile: string;
  preview: string;
  content: string;
  alreadyInCardRegex: boolean;
}

export interface LegacyProgressState {
  skippedStages: Partial<Record<LegacyStageId, boolean>>;
  completedStages: Partial<Record<LegacyStageId, boolean>>;
  convertedLoreIndices: number[];
  updatedAt?: string;
}

export interface LegacyMigrationPlan {
  hasLegacyRaw: boolean;
  worldName: string;
  sourceName: string;
  totalChars: number;
  totalEstTokens: number;
  isLargeCard: boolean;
  progress: LegacyProgressState;
  basics: {
    descriptionChars: number;
    descriptionEstTokens: number;
    personalityChars: number;
    scenarioChars: number;
    scenarioEstTokens: number;
    hasLegacyInChar: boolean;
    charFile: string;
    worldFileExists: boolean;
    charFileExists: boolean;
    openings: LegacyBasicOpeningItem[];
  };
  lorebook: {
    total: number;
    cleanCount: number;
    legacyCount: number;
    disabledCount: number;
    convertedCount: number;
    totalEstTokens: number;
    items: LegacyLorebookItem[];
  };
  variables: {
    hasVarsMd: boolean;
    sourceCount: number;
    totalEstTokens: number;
    sources: LegacyVariableSource[];
  };
  frontend: {
    cardRegexCount: number;
    hasCustomPanelFiles: boolean;
    panelFiles: string[];
    items: LegacyFrontendItem[];
  };
  finalize: {
    pendingFiles: string[];
    errorCount: number;
    warningCount: number;
  };
}

const PROGRESS_FILE = '_移植进度.json';
const LEGACY_CODE_RE = /<%[_=-]?[\s\S]*?%>|\[initvar\]|<UpdateVariable>|stat_data|_\.set\s*\(|_\.assign\s*\(|getvar\s*\(/i;

export function estimateTokens(text: string): number {
  const s = String(text || '');
  if (!s) return 0;
  // 中英混合文本约 1.8~2.2 字符 / token，偏保守估算防爆窗
  const cjk = (s.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g) || []).length;
  const nonCjk = Math.max(0, s.length - cjk);
  return Math.max(1, Math.ceil(cjk * 0.7 + nonCjk * 0.3));
}

function safeTitle(raw: string, fallback: string, maxLen = 32): string {
  const cleaned = String(raw || '')
    .replace(/[/\\<>:"|?*\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function extractLegacySignals(text: string): string[] {
  const sigs: string[] = [];
  if (/\[initvar\]/i.test(text)) sigs.push('initvar');
  if (/<UpdateVariable>/i.test(text)) sigs.push('UpdateVariable');
  if (/stat_data|_\.set\s*\(|_\.assign\s*\(/i.test(text)) sigs.push('MVU');
  if (/<%[_=-]?[\s\S]*?%>|getvar\s*\(/i.test(text)) sigs.push('EJS');
  return sigs;
}

function unwrapRawCardData(raw: Record<string, any>): Record<string, any> {
  return raw?.data && typeof raw.data === 'object' ? raw.data : raw;
}

function normalizeBookEntries(data: Record<string, any>): Array<{
  keys: string[];
  content: string;
  comment: string;
  constant: boolean;
  enabled: boolean;
}> {
  const bookRaw = data.character_book;
  const rawEntries = bookRaw
    ? Array.isArray(bookRaw.entries)
      ? bookRaw.entries
      : bookRaw.entries && typeof bookRaw.entries === 'object'
        ? Object.values(bookRaw.entries)
        : []
    : [];
  return rawEntries
    .map((e: any, idx: number) => ({
      keys: Array.isArray(e?.keys) ? e.keys.map(String) : Array.isArray(e?.key) ? e.key.map(String) : [],
      content: String(e?.content || '').trim(),
      comment: String(e?.comment || e?.name || `条目${idx + 1}`).trim(),
      constant: Boolean(e?.constant),
      enabled: e?.enabled !== false && e?.disable !== true,
    }))
    .filter((e: { content: string }) => e.content.length > 0);
}

async function listDirRelFiles(dir: string, prefix = ''): Promise<string[]> {
  if (!(await exists(dir))) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (e.name === '.history') continue;
      out.push(...(await listDirRelFiles(path.join(dir, e.name), rel)));
    } else if (e.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

export async function readLegacyProgress(worldDir: string): Promise<LegacyProgressState> {
  const raw = await readJsonSafe<Partial<LegacyProgressState>>(path.join(worldDir, PROGRESS_FILE), {});
  return {
    skippedStages: raw?.skippedStages && typeof raw.skippedStages === 'object' ? raw.skippedStages : {},
    completedStages: raw?.completedStages && typeof raw.completedStages === 'object' ? raw.completedStages : {},
    convertedLoreIndices: Array.isArray(raw?.convertedLoreIndices) ? raw.convertedLoreIndices.map(Number) : [],
    updatedAt: raw?.updatedAt,
  };
}

export async function saveLegacyStageState(
  worldDir: string,
  patch: {
    skippedStages?: Partial<Record<LegacyStageId, boolean>>;
    completedStages?: Partial<Record<LegacyStageId, boolean>>;
    addConvertedLoreIndices?: number[];
  },
): Promise<LegacyProgressState> {
  const cur = await readLegacyProgress(worldDir);
  const next: LegacyProgressState = {
    skippedStages: { ...cur.skippedStages, ...(patch.skippedStages || {}) },
    completedStages: { ...cur.completedStages, ...(patch.completedStages || {}) },
    convertedLoreIndices: Array.from(
      new Set([...cur.convertedLoreIndices, ...(patch.addConvertedLoreIndices || [])]),
    ).sort((a, b) => a - b),
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(path.join(worldDir, PROGRESS_FILE), next);
  return next;
}

/**
 * 0-Token 全面拆解旧酒馆 `_原卡.json` 与当前工作区状态，生成 5 步可视化移植计划。
 */
export async function inspectLegacyCard(worldDir: string, worldName: string): Promise<LegacyMigrationPlan | null> {
  const rawPath = path.join(worldDir, '_原卡.json');
  if (!(await exists(rawPath))) return null;

  const rawText = await readTextSafe(rawPath);
  let rawObj: Record<string, any>;
  try {
    rawObj = JSON.parse(rawText);
  } catch {
    return null;
  }

  const data = unwrapRawCardData(rawObj);
  const sourceName = String(data.name || worldName || '未命名角色').trim();
  const allFiles = await listDirRelFiles(worldDir);
  const fileSet = new Set(allFiles);
  const progress = await readLegacyProgress(worldDir);

  // 1. 基础设定与开场白
  const desc = String(data.description || '').trim();
  const pers = String(data.personality || '').trim();
  const scen = String(data.scenario || '').trim();
  const charFile = `${sanitizeSegment(sourceName, 30)}.md`;
  const rawGreetings = [
    String(data.first_mes || ''),
    ...(Array.isArray(data.alternate_greetings) ? data.alternate_greetings.map(String) : []),
  ].filter((x) => x.trim().length > 0);

  const openings: LegacyBasicOpeningItem[] = [];
  for (let i = 0; i < rawGreetings.length; i++) {
    const text = rawGreetings[i]!.trim();
    const label = i === 0 ? '01_默认' : `${String(i + 1).padStart(2, '0')}_备选`;
    const targetFile = `开场白_${label}.md`;
    const converted = fileSet.has(targetFile);
    let hasOpeningBlock = false;
    if (converted) {
      const existingOpening = await readTextSafe(path.join(worldDir, targetFile));
      hasOpeningBlock = /##\s*开局/.test(existingOpening);
    }
    openings.push({
      index: i,
      label,
      chars: text.length,
      estTokens: estimateTokens(text),
      preview: text.replace(/\s+/g, ' ').slice(0, 140),
      targetFile,
      converted,
      hasOpeningBlock,
    });
  }

  // 2. 世界书条目
  const bookEntries = normalizeBookEntries(data);
  const loreItems: LegacyLorebookItem[] = [];
  const varSources: LegacyVariableSource[] = [];

  if (LEGACY_CODE_RE.test(`${desc}\n${pers}`)) {
    const combined = [desc, pers].filter(Boolean).join('\n\n');
    varSources.push({
      id: 'char_main',
      sourceKind: 'character',
      title: `主角色设定（${sourceName}）`,
      fileRef: charFile,
      chars: combined.length,
      estTokens: estimateTokens(combined),
      signals: extractLegacySignals(combined),
      preview: combined.replace(/\s+/g, ' ').slice(0, 160),
      content: combined,
    });
  }

  bookEntries.forEach((e, idx) => {
    const numPrefix = String(idx + 1).padStart(3, '0');
    const title = safeTitle(e.comment, `条目${idx + 1}`);
    const isLegacy = LEGACY_CODE_RE.test(e.content);
    const category: LegacyLorebookItem['category'] = !e.enabled
      ? 'disabled'
      : isLegacy
        ? 'legacy_mvu_ejs'
        : e.constant || e.keys.length === 0
          ? 'clean_constant'
          : 'clean_keyword';

    const directRel = `${numPrefix}_${title}.md`;
    const pendingRel = `_待转化/世界书_${numPrefix}_${title}.md`;
    const convertedFile = fileSet.has(directRel)
      ? directRel
      : progress.convertedLoreIndices.includes(idx)
        ? directRel
        : '';
    const pendingFile = fileSet.has(pendingRel) ? pendingRel : '';

    loreItems.push({
      index: idx,
      title,
      keys: e.keys,
      constant: e.constant,
      enabled: e.enabled,
      chars: e.content.length,
      estTokens: estimateTokens(e.content),
      category,
      preview: e.content.replace(/\s+/g, ' ').slice(0, 150),
      content: e.content,
      convertedFile,
      pendingFile,
    });

    if (isLegacy && e.enabled) {
      varSources.push({
        id: `lore_${idx}`,
        sourceKind: 'lorebook',
        title: `世界书 #${idx + 1} · ${title}`,
        fileRef: pendingFile || directRel,
        chars: e.content.length,
        estTokens: estimateTokens(e.content),
        signals: extractLegacySignals(e.content),
        preview: e.content.replace(/\s+/g, ' ').slice(0, 160),
        content: e.content,
      });
    }
  });

  // 3. 正则与酒馆助手前端脚本
  const cardRegexPath = path.join(worldDir, '正则.json');
  const existingCardRegex = await readJsonSafe<any[]>(cardRegexPath, []);
  const existingRegexNames = new Set(
    (Array.isArray(existingCardRegex) ? existingCardRegex : []).map((x) => String(x?.scriptName || '').trim()),
  );

  const frontendItems: LegacyFrontendItem[] = [];
  const rawRegexes: any[] = Array.isArray(data.extensions?.regex_scripts) ? data.extensions.regex_scripts : [];
  rawRegexes.forEach((r, idx) => {
    if (!r || r.disabled) return;
    const find = String(r.findRegex || '').trim();
    const rep = String(r.replaceString || '');
    if (!find) return;
    const name = String(r.scriptName || `正则_${idx + 1}`).trim();
    const safe = safeTitle(name, `正则${idx + 1}`, 28);
    const hasHtml = /<(html|style|script|div|table|section)/i.test(rep);
    const isHide = !rep.trim() && !/<(html|style|script)/i.test(find);
    const kind: LegacyFrontendItem['kind'] = hasHtml ? 'regex_html' : isHide ? 'regex_hide' : 'regex_beautify';
    const pendingCandidate = `_待转化/界面正则_${idx + 1}_${safe}.html`;
    const body = rep || find;

    frontendItems.push({
      id: `regex_${idx}`,
      kind,
      name,
      regexIndex: idx,
      chars: body.length,
      estTokens: estimateTokens(body),
      pendingFile: fileSet.has(pendingCandidate) ? pendingCandidate : '',
      preview: body.replace(/\s+/g, ' ').slice(0, 150),
      content: body,
      alreadyInCardRegex: existingRegexNames.has(name),
    });
  });

  const helperRaw = data.extensions?.tavern_helper || data.extensions?.TavernHelper_scripts || [];
  const helperScripts: any[] = [];
  if (Array.isArray(helperRaw)) {
    for (const item of helperRaw) {
      if (Array.isArray(item) && item[0] === 'scripts' && Array.isArray(item[1])) helperScripts.push(...item[1]);
      else if (item && typeof item === 'object' && item.content) helperScripts.push(item);
    }
  } else if (helperRaw && typeof helperRaw === 'object' && Array.isArray((helperRaw as any).scripts)) {
    helperScripts.push(...(helperRaw as any).scripts);
  }
  helperScripts.forEach((s, idx) => {
    const name = String(s?.name || s?.id || `酒馆助手脚本_${idx + 1}`).trim();
    const safe = safeTitle(name, `脚本${idx + 1}`, 28);
    const content = String(s?.content || '');
    const pendingCandidate = `_待转化/脚本_${idx + 1}_${safe}.js`;
    frontendItems.push({
      id: `helper_${idx}`,
      kind: 'helper_script',
      name,
      chars: content.length,
      estTokens: estimateTokens(content),
      pendingFile: fileSet.has(pendingCandidate) ? pendingCandidate : '',
      preview: content.replace(/\s+/g, ' ').slice(0, 150),
      content,
      alreadyInCardRegex: false,
    });
  });

  const panelFiles = allFiles.filter((f) => !f.startsWith('_') && /\.(html|css|js|mjs)$/i.test(f));
  const pendingFiles = allFiles.filter((f) => f.startsWith('_待转化/'));

  const totalChars =
    desc.length +
    pers.length +
    scen.length +
    rawGreetings.reduce((s, g) => s + g.length, 0) +
    loreItems.reduce((s, e) => s + e.chars, 0) +
    frontendItems.reduce((s, f) => s + f.chars, 0);
  const totalEstTokens = estimateTokens(rawText);

  const audit = await auditWorldCard(worldDir, worldName).catch(() => ({
    errorCount: 0,
    warningCount: 0,
  }));

  return {
    hasLegacyRaw: true,
    worldName,
    sourceName,
    totalChars,
    totalEstTokens,
    isLargeCard: totalEstTokens >= 15000 || loreItems.length >= 15 || frontendItems.some((x) => x.estTokens >= 4000),
    progress,
    basics: {
      descriptionChars: desc.length,
      descriptionEstTokens: estimateTokens(desc),
      personalityChars: pers.length,
      scenarioChars: scen.length,
      scenarioEstTokens: estimateTokens(scen),
      hasLegacyInChar: LEGACY_CODE_RE.test(`${desc}\n${pers}`),
      charFile,
      worldFileExists: fileSet.has('世界.md') || fileSet.has('这个世界.md'),
      charFileExists: fileSet.has(charFile),
      openings,
    },
    lorebook: {
      total: loreItems.length,
      cleanCount: loreItems.filter((x) => x.category === 'clean_constant' || x.category === 'clean_keyword').length,
      legacyCount: loreItems.filter((x) => x.category === 'legacy_mvu_ejs').length,
      disabledCount: loreItems.filter((x) => x.category === 'disabled').length,
      convertedCount: loreItems.filter((x) => Boolean(x.convertedFile)).length,
      totalEstTokens: loreItems.reduce((s, e) => s + e.estTokens, 0),
      items: loreItems,
    },
    variables: {
      hasVarsMd: fileSet.has('变量.md'),
      sourceCount: varSources.length,
      totalEstTokens: varSources.reduce((s, x) => s + x.estTokens, 0),
      sources: varSources,
    },
    frontend: {
      cardRegexCount: Array.isArray(existingCardRegex) ? existingCardRegex.length : 0,
      hasCustomPanelFiles: panelFiles.length > 0,
      panelFiles,
      items: frontendItems,
    },
    finalize: {
      pendingFiles,
      errorCount: audit.errorCount,
      warningCount: audit.warningCount,
    },
  };
}

/**
 * 0-Token 确定性直转基础设定与勾选的开场白。
 */
export async function applyLegacyBasics(
  worldDir: string,
  worldName: string,
  opts: {
    writeScenario?: boolean;
    writeCharacter?: boolean;
    openingIndices?: number[];
  } = {},
): Promise<{ written: string[] }> {
  const rawPath = path.join(worldDir, '_原卡.json');
  const rawObj = JSON.parse(await readTextSafe(rawPath));
  const data = unwrapRawCardData(rawObj);
  const sourceName = String(data.name || worldName || '未命名角色').trim();
  const written: string[] = [];

  if (opts.writeScenario !== false && String(data.scenario || '').trim()) {
    const file = '世界.md';
    await writeAtomic(
      path.join(worldDir, file),
      `---\ntype: 世界\nname: ${worldName}\nalways: true\n---\n${String(data.scenario).trim()}\n`,
    );
    written.push(file);
  }

  if (opts.writeCharacter !== false) {
    const charBody = [String(data.description || '').trim(), String(data.personality || '').trim()]
      .filter(Boolean)
      .join('\n\n');
    if (charBody) {
      const file = `${sanitizeSegment(sourceName, 30)}.md`;
      await writeAtomic(
        path.join(worldDir, file),
        `---\ntype: 角色\nname: ${sourceName}\nsummary: ${sourceName}\nalways: true\n---\n${charBody}\n`,
      );
      written.push(file);
    }
  }

  const rawGreetings = [
    String(data.first_mes || ''),
    ...(Array.isArray(data.alternate_greetings) ? data.alternate_greetings.map(String) : []),
  ].filter((x) => x.trim().length > 0);

  const selected = Array.isArray(opts.openingIndices)
    ? opts.openingIndices
    : rawGreetings.map((_, i) => i);

  for (const idx of selected) {
    const g = rawGreetings[idx];
    if (!g || !g.trim()) continue;
    const label = idx === 0 ? '01_默认' : `${String(idx + 1).padStart(2, '0')}_备选`;
    const file = `开场白_${label}.md`;
    await writeAtomic(
      path.join(worldDir, file),
      `---\ntype: 开场白\nname: ${label}\n---\n${g.trim()}\n`,
    );
    written.push(file);
  }

  await saveLegacyStageState(worldDir, { completedStages: { basics: true } });
  return { written };
}

/**
 * 0-Token 确定性批量导入所选世界书条目（支持指定目标类型：auto / world / lore / character）。
 */
export async function applyLegacyLorebook(
  worldDir: string,
  opts: {
    indices: number[];
    mode?: 'auto' | 'world' | 'lore' | 'character';
  },
): Promise<{ written: string[]; convertedIndices: number[] }> {
  const rawPath = path.join(worldDir, '_原卡.json');
  const rawObj = JSON.parse(await readTextSafe(rawPath));
  const data = unwrapRawCardData(rawObj);
  const entries = normalizeBookEntries(data);
  const mode = opts.mode || 'auto';
  const written: string[] = [];
  const convertedIndices: number[] = [];

  for (const idx of opts.indices || []) {
    const e = entries[idx];
    if (!e || !e.content) continue;
    const numPrefix = String(idx + 1).padStart(3, '0');
    const title = safeTitle(e.comment, `条目${idx + 1}`);
    const rel = `${numPrefix}_${title}.md`;

    let frontmatter = '';
    if (mode === 'character') {
      frontmatter = `---\ntype: 角色\nname: ${title}\nsummary: ${title}\n${e.keys.length ? `tags: [${e.keys.join(', ')}]\n` : ''}---`;
    } else if (mode === 'world' || (mode === 'auto' && (e.constant || e.keys.length === 0))) {
      frontmatter = `---\ntype: 世界\nname: ${title}\nalways: true\n---`;
    } else {
      const tagsLine = e.keys.length > 0 ? `tags: [${e.keys.join(', ')}]\n` : `tags: [${title}]\n`;
      frontmatter = `---\ntype: 条目\nname: ${title}\n${tagsLine}---`;
    }

    await writeAtomic(path.join(worldDir, rel), `${frontmatter}\n${e.content}\n`);
    written.push(rel);
    convertedIndices.push(idx);

    // 若对应条目曾被隔离在 _待转化/，成功直转后移除待转化副本避免重复告警
    const pendingPath = path.join(worldDir, `_待转化/世界书_${numPrefix}_${title}.md`);
    if (await exists(pendingPath)) {
      await fs.rm(pendingPath, { force: true }).catch(() => {});
    }
  }

  await saveLegacyStageState(worldDir, {
    addConvertedLoreIndices: convertedIndices,
  });
  return { written, convertedIndices };
}

/**
 * 0-Token 将选中的原卡 `regex_scripts` 直接迁入卡内 `正则.json`，由叙忆正则沙箱原生渲染。
 */
export async function applyLegacyRegexToCard(
  worldDir: string,
  regexIndices: number[],
): Promise<{ imported: number; totalCardRegex: number; file: string }> {
  const rawPath = path.join(worldDir, '_原卡.json');
  const rawObj = JSON.parse(await readTextSafe(rawPath));
  const data = unwrapRawCardData(rawObj);
  const rawRegexes: any[] = Array.isArray(data.extensions?.regex_scripts) ? data.extensions.regex_scripts : [];

  const targetPath = path.join(worldDir, '正则.json');
  const existing = await readJsonSafe<StRegexScript[]>(targetPath, []);
  const list: StRegexScript[] = Array.isArray(existing) ? [...existing] : [];
  const existingNames = new Set(list.map((x) => String(x?.scriptName || '').trim()));

  let imported = 0;
  for (const idx of regexIndices || []) {
    const rawItem = rawRegexes[idx];
    if (!rawItem) continue;
    const norm = normalizeStRegexScript(rawItem, idx);
    if (!norm) continue;
    if (existingNames.has(norm.scriptName)) continue;
    list.push({ ...norm, disabled: false });
    existingNames.add(norm.scriptName);
    imported += 1;
  }

  await ensureDir(worldDir);
  await writeJsonAtomic(targetPath, list);
  await saveLegacyStageState(worldDir, { completedStages: { frontend: true } });
  return { imported, totalCardRegex: list.length, file: '正则.json' };
}

/**
 * 清理 `_待转化/` 遗留目录与临时移植进度（保留 `_原卡.json` 供日后查阅或可选一并移除）。
 */
export async function cleanupLegacyPending(
  worldDir: string,
  opts: { removeRawJson?: boolean } = {},
): Promise<{ removed: string[] }> {
  const removed: string[] = [];
  const pendingDir = path.join(worldDir, '_待转化');
  if (await exists(pendingDir)) {
    await fs.rm(pendingDir, { recursive: true, force: true });
    removed.push('_待转化/');
  }
  const progressPath = path.join(worldDir, PROGRESS_FILE);
  if (await exists(progressPath)) {
    await fs.rm(progressPath, { force: true });
    removed.push(PROGRESS_FILE);
  }
  if (opts.removeRawJson) {
    const rawPath = path.join(worldDir, '_原卡.json');
    if (await exists(rawPath)) {
      await fs.rm(rawPath, { force: true });
      removed.push('_原卡.json');
    }
    const reportPath = path.join(worldDir, '_导入报告.json');
    if (await exists(reportPath)) {
      await fs.rm(reportPath, { force: true });
      removed.push('_导入报告.json');
    }
  }
  return { removed };
}
