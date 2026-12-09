/**
 * 叙忆（Narramem）与原生 SillyTavern 角色卡库双向无损同步器
 * - 将叙忆卡打包为标准 ST V2+V3 PNG（含无损 extensions.narramem 多文件包 + 封面图）直接写入 data/<user>/characters/；
 * - 为原生 ST settings.json 注册金色「叙忆」标签并绑定到对应 PNG，切回原版 ST 一眼可辨；
 * - 双向扫描原生 ST 角色卡库：区分「叙忆原生卡」（可 100% 无损展开开玩）与「酒馆原卡」（一键送进伪 IDE 转化）。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseStPngCard } from '@narramem/world-core';
import { sanitizeSegment, type StUserDirectories } from '../kernel/paths.js';
import { ensureDir, exists, readJsonSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { importStPngToWorld } from '../world/world-service.js';
import { resolveCardWritablePath } from './card-writer-store.js';
import { exportWorldToStPng } from './st-png-exporter.js';

export const NARRAMEM_ST_TAG_ID = 'narramem-native-tag';
export const NARRAMEM_ST_TAG_NAME = '叙忆';
export const NARRAMEM_ST_TAG_COLOR = 'rgba(199, 152, 82, 1)';

export interface StLibraryCardInfo {
  fileName: string;
  name: string;
  summary: string;
  kind: 'narramem' | 'st_legacy';
  worldName?: string;
  hasLosslessBundle: boolean;
  alreadyInWorlds: boolean;
  avatarUrl: string;
  tags: string[];
  mtimeMs: number;
  legacyFeatures?: {
    hasMvu: boolean;
    hasEjs: boolean;
    hasRegexScripts: boolean;
    hasTavernHelperScripts: boolean;
  };
}

interface ParsedPngCacheEntry {
  mtimeMs: number;
  info: Omit<StLibraryCardInfo, 'alreadyInWorlds'>;
}

const stCardParseCache = new Map<string, ParsedPngCacheEntry>();

export function stLibraryPngFileName(worldName: string): string {
  const safe = sanitizeSegment(worldName, 50);
  return `叙忆_${safe}.png`;
}

/**
 * 在原生 SillyTavern 的 `settings.json` 中安全注册金色「叙忆」标签并绑定到指定角色卡文件名。
 * 绝不删除或改动用户已有任何其他设置或标签！
 */
async function ensureNarramemTagInStSettings(userDirs: StUserDirectories, pngFileName: string): Promise<void> {
  if (!userDirs.root) return;
  const settingsPath = path.join(userDirs.root, 'settings.json');
  if (!(await exists(settingsPath))) return;

  const settings = await readJsonSafe<Record<string, any>>(settingsPath, {});
  if (!settings || typeof settings !== 'object') return;

  const tags: any[] = Array.isArray(settings.tags) ? [...settings.tags] : [];
  let tagObj = tags.find((t) => t && (t.id === NARRAMEM_ST_TAG_ID || t.name === NARRAMEM_ST_TAG_NAME));
  let dirty = false;

  if (!tagObj) {
    tagObj = {
      id: NARRAMEM_ST_TAG_ID,
      name: NARRAMEM_ST_TAG_NAME,
      color: NARRAMEM_ST_TAG_COLOR,
      folder_type: 'NONE',
      filter_state: 'UNDEFINED',
    };
    tags.push(tagObj);
    settings.tags = tags;
    dirty = true;
  }

  const tagMap: Record<string, string[]> =
    settings.tag_map && typeof settings.tag_map === 'object' ? { ...settings.tag_map } : {};
  const existing = Array.isArray(tagMap[pngFileName]) ? [...tagMap[pngFileName]!] : [];
  if (!existing.includes(String(tagObj.id))) {
    existing.push(String(tagObj.id));
    tagMap[pngFileName] = existing;
    settings.tag_map = tagMap;
    dirty = true;
  }

  if (dirty) {
    await writeJsonAtomic(settingsPath, settings);
  }
}

/**
 * 将叙忆世界书无损打包为标准 ST V2+V3 PNG 并直接写入 SillyTavern 原生角色卡库 `data/<user>/characters/`，
 * 同时挂上金色「叙忆」标签。
 */
export async function syncWorldToStLibrary(
  worldDir: string,
  worldName: string,
  userDirs?: StUserDirectories,
): Promise<{ synced: boolean; fileName: string; filePath?: string; reason?: string }> {
  const fileName = stLibraryPngFileName(worldName);
  if (!userDirs?.characters) {
    return { synced: false, fileName, reason: '未检测到 SillyTavern 原生角色卡目录' };
  }
  await ensureDir(userDirs.characters);
  const pngBuf = await exportWorldToStPng(worldDir, worldName);
  const filePath = path.join(userDirs.characters, fileName);
  await writeAtomic(filePath, pngBuf);
  stCardParseCache.delete(filePath);
  await ensureNarramemTagInStSettings(userDirs, fileName).catch(() => {});
  return { synced: true, fileName, filePath };
}

/**
 * 扫描原生 SillyTavern 角色卡库 `data/<user>/characters/*.png`，区分叙忆原生卡与传统酒馆老卡。
 */
export async function listStLibraryCards(
  userDirs: StUserDirectories | undefined,
  existingWorldNames: Set<string>,
): Promise<StLibraryCardInfo[]> {
  if (!userDirs?.characters || !(await exists(userDirs.characters))) return [];
  const entries = await fs.readdir(userDirs.characters, { withFileTypes: true }).catch(() => []);
  const out: StLibraryCardInfo[] = [];

  for (const e of entries) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.png')) continue;
    const full = path.join(userDirs.characters, e.name);
    try {
      const st = await fs.stat(full);
      const cached = stCardParseCache.get(full);
      let base: Omit<StLibraryCardInfo, 'alreadyInWorlds'>;

      if (cached && cached.mtimeMs === st.mtimeMs) {
        base = cached.info;
      } else {
        const buf = await fs.readFile(full);
        const parsed = parseStPngCard(buf);
        const nmExt = (parsed.extensions as any)?.narramem;
        const isNarramem = Boolean(nmExt && typeof nmExt === 'object' && (nmExt.engine === 'narramem' || nmExt.worldBook || nmExt.files));
        const worldName = isNarramem ? String(nmExt.worldName || nmExt.worldBook || parsed.name || '').trim() : undefined;
        const hasLosslessBundle = Boolean(isNarramem && nmExt.files && typeof nmExt.files === 'object' && Object.keys(nmExt.files).length > 0);
        const rawData = (parsed.raw?.data || parsed.raw || {}) as Record<string, any>;
        const summary = String(rawData.creator_notes || parsed.scenario || parsed.description || '')
          .replace(/\[叙忆原生卡[^\]]*\]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        const tags = Array.isArray(rawData.tags) ? rawData.tags.map(String) : [];

        base = {
          fileName: e.name,
          name: parsed.name || path.basename(e.name, '.png'),
          summary,
          kind: isNarramem ? 'narramem' : 'st_legacy',
          worldName,
          hasLosslessBundle,
          avatarUrl: `/characters/${encodeURIComponent(e.name)}`,
          tags,
          mtimeMs: st.mtimeMs,
          legacyFeatures: isNarramem
            ? undefined
            : {
                hasMvu: parsed.legacyFeatures.hasMvu,
                hasEjs: parsed.legacyFeatures.hasEjs,
                hasRegexScripts: parsed.legacyFeatures.hasRegexScripts,
                hasTavernHelperScripts: parsed.legacyFeatures.hasTavernHelperScripts,
              },
        };
        stCardParseCache.set(full, { mtimeMs: st.mtimeMs, info: base });
      }

      out.push({
        ...base,
        alreadyInWorlds: Boolean(base.worldName && existingWorldNames.has(base.worldName)),
      });
    } catch {
      // 跳过损坏或非角色卡 PNG
    }
  }

  return out.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'narramem' ? -1 : 1;
    return b.mtimeMs - a.mtimeMs;
  });
}

/**
 * 导入任意 PNG Buffer 到叙忆世界书目录：
 * - 若 PNG 内含 `extensions.narramem.files` 无损包，则 100% 无损还原全部多文件 + 封面图；
 * - 否则按传统 ST 老卡精准拆包（保留原卡 `_原卡.json` 与 `_待转化/` 供伪 IDE 转化）。
 */
export async function importPngBufferSmart(
  pngBuf: Buffer,
  worldsRoot: string,
  preferredWorldName?: string,
): Promise<{
  worldName: string;
  lossless: boolean;
  readyToPlay: boolean;
  filesWritten: string[];
  report?: unknown;
}> {
  const parsed = parseStPngCard(pngBuf);
  const nmExt = (parsed.extensions as any)?.narramem;
  const bundleFiles = nmExt?.files;

  if (nmExt && bundleFiles && typeof bundleFiles === 'object' && Object.keys(bundleFiles).length > 0) {
    const rawName = preferredWorldName || nmExt.worldName || nmExt.worldBook || parsed.name || '未命名世界';
    const worldName = sanitizeSegment(String(rawName), 50);
    const worldDir = path.join(worldsRoot, worldName);
    await ensureDir(worldDir);

    const written: string[] = [];
    for (const [relPath, content] of Object.entries(bundleFiles)) {
      try {
        const { abs, normRel } = resolveCardWritablePath(worldDir, relPath);
        await ensureDir(path.dirname(abs));
        await writeAtomic(abs, String(content ?? ''));
        written.push(normRel);
      } catch {
        // 忽略非法路径项保障沙箱安全
      }
    }
    // 顺便保留原 PNG 作为封面
    await writeAtomic(path.join(worldDir, '封面.png'), pngBuf);
    return {
      worldName,
      lossless: true,
      readyToPlay: true,
      filesWritten: written.sort(),
    };
  }

  // 走传统 ST 老卡拆包流水线（importStPngToWorld 接收 userNarramemRoot，即 worldsRoot 的父目录）
  const userNarramemRoot = path.dirname(worldsRoot);
  const unpacked = await importStPngToWorld(userNarramemRoot, pngBuf, preferredWorldName);
  const worldDir = path.join(worldsRoot, unpacked.worldName);
  await writeAtomic(path.join(worldDir, '封面.png'), pngBuf).catch(() => {});
  const entries = await fs.readdir(worldDir).catch(() => []);
  return {
    worldName: unpacked.worldName,
    lossless: false,
    readyToPlay: unpacked.readyToPlay,
    filesWritten: entries,
    report: unpacked.stats,
  };
}

/**
 * 直接从原生 SillyTavern 角色卡库 `data/<user>/characters/<fileName>` 一键导入到叙忆世界书。
 */
export async function importFromStLibraryFile(
  fileName: string,
  userDirs: StUserDirectories | undefined,
  worldsRoot: string,
  preferredWorldName?: string,
): Promise<{
  worldName: string;
  lossless: boolean;
  readyToPlay: boolean;
  filesWritten: string[];
  report?: unknown;
}> {
  if (!userDirs?.characters) throw new Error('未检测到 SillyTavern 角色卡目录');
  const cleanName = path.basename(String(fileName || ''));
  if (!cleanName.toLowerCase().endsWith('.png')) throw new Error('仅支持导入 PNG 角色卡');
  const full = path.resolve(userDirs.characters, cleanName);
  const root = path.resolve(userDirs.characters);
  if (!full.startsWith(root + path.sep) || !(await exists(full))) {
    throw new Error(`在酒馆角色卡库中未找到：${cleanName}`);
  }
  const pngBuf = await fs.readFile(full);
  return importPngBufferSmart(pngBuf, worldsRoot, preferredWorldName);
}
