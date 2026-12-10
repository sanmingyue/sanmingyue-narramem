/**
 * 叙忆（Narramem）正则与用户脚本独立存储管理层：
 * - 无损读取原版 SillyTavern 全局正则（settings.json → extension_settings.regex）与当前预设正则（extensions.regex_scripts），
 *   开关状态存进 `regex-overrides.json`，绝不写坏原版酒馆配置文件；
 * - 独立管理叙忆自建/导入正则（`regex-scripts.json`）与叙忆用户脚本（`user-scripts.json`），
 *   为玩家提供清晰、可控、隔离的脚本位置，不再与原版酒馆助手互相踩踏。
 */
import crypto from 'node:crypto';
import path from 'node:path';
import {
  normalizeStRegexScript,
  type ManagedRegexScript,
  type StPresetJson,
  type StRegexScript,
} from '@narramem/prompt-core';
import type { StUserDirectories } from '../kernel/paths.js';
import { exists, readJsonSafe, writeJsonAtomic } from '../kernel/storage-adapter.js';

export type UserScriptHook = 'outbound-messages' | 'render-latest' | 'pre-send' | 'post-display';

export interface LegacyPresetHelperScript {
  name: string;
  enabled: boolean;
}

export interface NarramemUserScript {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  hook: UserScriptHook;
  code: string;
  updatedAt: string;
}

const REGEX_CUSTOM_FILE = 'regex-scripts.json';
const REGEX_OVERRIDES_FILE = 'regex-overrides.json';
const USER_SCRIPTS_FILE = 'user-scripts.json';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

export async function readRegexOverrides(userRoot: string): Promise<Record<string, boolean>> {
  return readJsonSafe<Record<string, boolean>>(path.join(userRoot, REGEX_OVERRIDES_FILE), {});
}

export async function writeRegexOverrides(userRoot: string, overrides: Record<string, boolean>): Promise<void> {
  await writeJsonAtomic(path.join(userRoot, REGEX_OVERRIDES_FILE), overrides);
}

export async function readCustomRegexScripts(userRoot: string): Promise<StRegexScript[]> {
  const raw = await readJsonSafe<unknown[]>(path.join(userRoot, REGEX_CUSTOM_FILE), []);
  if (!Array.isArray(raw)) return [];
  const out: StRegexScript[] = [];
  raw.forEach((item, idx) => {
    const n = normalizeStRegexScript(item, idx);
    if (n) out.push(n);
  });
  return out;
}

export async function writeCustomRegexScripts(userRoot: string, scripts: StRegexScript[]): Promise<void> {
  await writeJsonAtomic(path.join(userRoot, REGEX_CUSTOM_FILE), scripts);
}

export async function readStGlobalRegexScripts(userDirs?: StUserDirectories): Promise<StRegexScript[]> {
  const stUserRoot = userDirs?.root || path.join(process.cwd(), 'data', 'default-user');
  const settingsPath = path.join(stUserRoot, 'settings.json');
  if (!(await exists(settingsPath))) return [];
  const settings = await readJsonSafe<Record<string, any>>(settingsPath, {});
  const arr = settings?.extension_settings?.regex;
  if (!Array.isArray(arr)) return [];
  const out: StRegexScript[] = [];
  arr.forEach((item: unknown, idx: number) => {
    const n = normalizeStRegexScript(item, idx);
    if (n) out.push(n);
  });
  return out;
}

export function extractPresetRegexScripts(preset?: StPresetJson): StRegexScript[] {
  const arr = (preset as any)?.extensions?.regex_scripts;
  if (!Array.isArray(arr)) return [];
  const out: StRegexScript[] = [];
  arr.forEach((item: unknown, idx: number) => {
    const n = normalizeStRegexScript(item, idx);
    if (n) out.push(n);
  });
  return out;
}

/**
 * 仅做只读检测：识别原版 ST 预设内是否打包了旧酒馆助手（tavern_helper）脚本，
 * 供前端展示透明迁移提示，绝不直接执行原版 DOM 寄生脚本。
 */
export function extractLegacyPresetHelperScripts(preset?: StPresetJson): LegacyPresetHelperScript[] {
  const ext = (preset as any)?.extensions;
  const rawList =
    ext?.tavern_helper?.scripts ??
    ext?.JS_Slash_Runner?.scripts ??
    (Array.isArray(ext?.tavern_helper) ? ext.tavern_helper : null);
  if (!Array.isArray(rawList)) return [];
  const out: LegacyPresetHelperScript[] = [];
  rawList.forEach((item: any, idx: number) => {
    if (!item || typeof item !== 'object') return;
    const name = String(item.name || item.scriptName || item.title || `未命名旧脚本 #${idx + 1}`).trim();
    const enabled = item.enabled !== false && item.disabled !== true;
    out.push({ name, enabled });
  });
  return out;
}

export async function readCardLocalRegexScripts(worldDir?: string): Promise<StRegexScript[]> {
  if (!worldDir) return [];
  const p = path.join(worldDir, '正则.json');
  if (!(await exists(p))) return [];
  const raw = await readJsonSafe<unknown>(p, []);
  const arr = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.regex_scripts) ? (raw as any).regex_scripts : [];
  const out: StRegexScript[] = [];
  arr.forEach((item: unknown, idx: number) => {
    const n = normalizeStRegexScript(item, idx);
    if (n) out.push(n);
  });
  return out;
}

/**
 * 汇总当前生效的全部正则（顺序对齐 ST：ST全局 → 叙忆自建 → 当前预设 → 角色卡局部），并叠加上无损开关覆盖。
 */
export async function collectManagedRegexScripts(opts: {
  userRoot: string;
  userDirs?: StUserDirectories;
  preset?: StPresetJson;
  presetName?: string;
  worldDir?: string;
  worldName?: string;
}): Promise<ManagedRegexScript[]> {
  const [stGlobals, customList, cardList, overrides] = await Promise.all([
    readStGlobalRegexScripts(opts.userDirs),
    readCustomRegexScripts(opts.userRoot),
    readCardLocalRegexScripts(opts.worldDir),
    readRegexOverrides(opts.userRoot),
  ]);
  const presetList = extractPresetRegexScripts(opts.preset);

  const decorate = (
    list: StRegexScript[],
    source: ManagedRegexScript['source'],
    sourceLabel: string,
  ): ManagedRegexScript[] =>
    list.map((s) => {
      const overrideKey = `${source}::${s.id}`;
      const hasOv = Object.prototype.hasOwnProperty.call(overrides, overrideKey);
      const defaultEnabled = !s.disabled;
      const effectiveEnabled = hasOv ? Boolean(overrides[overrideKey]) : defaultEnabled;
      return {
        ...s,
        source,
        sourceLabel,
        defaultDisabled: Boolean(s.disabled),
        effectiveEnabled,
        isOverridden: hasOv,
      };
    });

  return [
    ...decorate(stGlobals, 'st-global', '酒馆全局正则'),
    ...decorate(customList, 'narramem-user', '叙忆自建正则'),
    ...decorate(presetList, 'st-preset', opts.presetName ? `预设：${opts.presetName}` : '当前预设正则'),
    ...decorate(cardList, 'card-local', opts.worldName ? `角色卡：${opts.worldName}` : '当前卡正则'),
  ];
}

export async function setRegexOverride(
  userRoot: string,
  source: ManagedRegexScript['source'],
  id: string,
  enabled: boolean | null,
): Promise<Record<string, boolean>> {
  const overrides = await readRegexOverrides(userRoot);
  const key = `${source}::${id}`;
  if (enabled === null) {
    delete overrides[key];
  } else {
    overrides[key] = enabled;
  }
  await writeRegexOverrides(userRoot, overrides);
  return overrides;
}

export async function addOrImportCustomRegex(
  userRoot: string,
  payload: unknown,
): Promise<{ added: StRegexScript[]; total: number }> {
  const incoming = Array.isArray(payload) ? payload : [payload];
  const existing = await readCustomRegexScripts(userRoot);
  const added: StRegexScript[] = [];
  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i] as any;
    const norm = normalizeStRegexScript(
      {
        ...raw,
        id: raw?.id && !existing.some((x) => x.id === String(raw.id)) ? String(raw.id) : makeId('nmrx'),
      },
      existing.length + i,
    );
    if (norm) {
      existing.push(norm);
      added.push(norm);
    }
  }
  if (added.length > 0) {
    await writeCustomRegexScripts(userRoot, existing);
  }
  return { added, total: existing.length };
}

export async function updateCustomRegex(
  userRoot: string,
  id: string,
  patch: Partial<StRegexScript>,
): Promise<StRegexScript | null> {
  const existing = await readCustomRegexScripts(userRoot);
  const idx = existing.findIndex((x) => x.id === id);
  if (idx < 0) return null;
  const merged = normalizeStRegexScript({ ...existing[idx], ...patch, id }, idx);
  if (!merged) return null;
  existing[idx] = merged;
  await writeCustomRegexScripts(userRoot, existing);
  return merged;
}

export async function deleteCustomRegex(userRoot: string, id: string): Promise<boolean> {
  const existing = await readCustomRegexScripts(userRoot);
  const next = existing.filter((x) => x.id !== id);
  if (next.length === existing.length) return false;
  await writeCustomRegexScripts(userRoot, next);
  return true;
}

// ============================================================================
// 叙忆用户脚本存储（对标酒馆助手脚本区，但纯血隔离、清晰可控）
// ============================================================================

export async function readUserScripts(userRoot: string): Promise<NarramemUserScript[]> {
  const raw = await readJsonSafe<unknown[]>(path.join(userRoot, USER_SCRIPTS_FILE), []);
  if (!Array.isArray(raw)) return [];
  const validHooks = new Set<UserScriptHook>(['outbound-messages', 'render-latest', 'pre-send', 'post-display']);
  return raw
    .filter((x): x is Record<string, any> => Boolean(x && typeof x === 'object'))
    .map((x, idx) => ({
      id: String(x.id || `nmsc_${idx}`),
      name: String(x.name || `未命名脚本 #${idx + 1}`).trim(),
      description: String(x.description || '').trim(),
      enabled: x.enabled !== false,
      hook: validHooks.has(x.hook) ? (x.hook as UserScriptHook) : 'render-latest',
      code: String(x.code || ''),
      updatedAt: String(x.updatedAt || new Date().toISOString()),
    }));
}

export async function writeUserScripts(userRoot: string, list: NarramemUserScript[]): Promise<void> {
  await writeJsonAtomic(path.join(userRoot, USER_SCRIPTS_FILE), list);
}

export async function createOrImportUserScripts(
  userRoot: string,
  payload: unknown,
): Promise<{ added: NarramemUserScript[]; total: number }> {
  const incoming = Array.isArray(payload) ? payload : [payload];
  const existing = await readUserScripts(userRoot);
  const validHooks = new Set<UserScriptHook>(['outbound-messages', 'render-latest', 'pre-send', 'post-display']);
  const added: NarramemUserScript[] = [];

  for (const item of incoming) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, any>;
    const name = String(raw.name || raw.scriptName || '').trim();
    const code = String(raw.code || raw.content || '');
    if (!name && !code.trim()) continue;
    const script: NarramemUserScript = {
      id: makeId('nmsc'),
      name: name || `导入脚本 #${existing.length + 1}`,
      description: String(raw.description || raw.info || '').trim(),
      enabled: raw.enabled !== false,
      hook: validHooks.has(raw.hook) ? (raw.hook as UserScriptHook) : 'render-latest',
      code,
      updatedAt: new Date().toISOString(),
    };
    existing.push(script);
    added.push(script);
  }
  if (added.length > 0) {
    await writeUserScripts(userRoot, existing);
  }
  return { added, total: existing.length };
}

export async function updateUserScript(
  userRoot: string,
  id: string,
  patch: Partial<NarramemUserScript>,
): Promise<NarramemUserScript | null> {
  const existing = await readUserScripts(userRoot);
  const idx = existing.findIndex((x) => x.id === id);
  if (idx < 0) return null;
  const validHooks = new Set<UserScriptHook>(['outbound-messages', 'render-latest', 'pre-send', 'post-display']);
  const cur = existing[idx]!;
  const updated: NarramemUserScript = {
    ...cur,
    ...(patch.name !== undefined ? { name: String(patch.name).trim() || cur.name } : {}),
    ...(patch.description !== undefined ? { description: String(patch.description).trim() } : {}),
    ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
    ...(patch.hook && validHooks.has(patch.hook) ? { hook: patch.hook } : {}),
    ...(patch.code !== undefined ? { code: String(patch.code) } : {}),
    updatedAt: new Date().toISOString(),
  };
  existing[idx] = updated;
  await writeUserScripts(userRoot, existing);
  return updated;
}

export async function deleteUserScript(userRoot: string, id: string): Promise<boolean> {
  const existing = await readUserScripts(userRoot);
  const next = existing.filter((x) => x.id !== id);
  if (next.length === existing.length) return false;
  await writeUserScripts(userRoot, next);
  return true;
}
