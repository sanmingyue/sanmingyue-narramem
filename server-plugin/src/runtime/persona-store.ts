/**
 * 叙忆（Narramem）用户人设 / 我的身份卡存储层：
 * - 承接新酒馆「我的身份卡」逻辑：独立保存在 `data/<user>/narramem/roles/<名称>.md`（YAML frontmatter + 正文）；
 * - 优化升级：
 *   1. 支持「设为默认身份卡」（开新局自动预选，无需反复重填）；
 *   2. 只读同步原版 SillyTavern 的 `power_user.personas` + `persona_descriptions`，可直接选用或一键导入为叙忆身份卡；
 *   3. 存档级快照 `<saveDir>/玩家人设.md`：每局存档独立保存当前人设并支持局内随时切换/微调，不互相污染。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { NarramemError } from '@narramem/shared';
import { splitFront, subUser } from '@narramem/world-core';
import { sanitizeSegment, type StUserDirectories } from '../kernel/paths.js';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { readStSettings } from '../gateway/st-bridge.js';

export type PersonaMode = 'character' | 'narrator';

export interface NarramemPersonaCard {
  name: string;
  mode: PersonaMode;
  summary: string;
  body: string;
  isDefault: boolean;
  updatedAt: string;
}

export interface StNativePersona {
  avatarKey: string;
  name: string;
  description: string;
  isDefault: boolean;
  avatarUrl: string;
}

export interface SaveUserPersona {
  userRole: string;
  mode: PersonaMode;
  summary: string;
  body: string;
  source: string; // 'narramem:<name>' | 'st:<avatarKey>' | 'custom' | ''
}

interface RolesMetaFile {
  defaultRole?: string;
}

const ROLES_DIR = 'roles';
const ROLES_META = '_meta.json';
const SAVE_PERSONA_FILE = '玩家人设.md';

function rolesDirOf(userNarramemRoot: string): string {
  return path.join(userNarramemRoot, ROLES_DIR);
}

function rolePathOf(userNarramemRoot: string, name: string): string {
  const safe = sanitizeSegment(name, 40);
  return path.join(rolesDirOf(userNarramemRoot), `${safe}.md`);
}

function serializePersonaMd(data: {
  name: string;
  mode: PersonaMode;
  summary?: string;
  source?: string;
  updatedAt?: string;
  body: string;
}): string {
  const esc = (v: string) => String(v || '').replace(/\r?\n/g, ' ').trim();
  const lines = [
    '---',
    `name: ${esc(data.name)}`,
    `mode: ${data.mode === 'narrator' ? 'narrator' : 'character'}`,
    ...(data.summary ? [`summary: ${esc(data.summary)}`] : []),
    ...(data.source ? [`source: ${esc(data.source)}`] : []),
    `updatedAt: ${data.updatedAt || new Date().toISOString()}`,
    '---',
    '',
    String(data.body || '').trim(),
    '',
  ];
  return lines.join('\n');
}

function parsePersonaMd(raw: string, fallbackName: string): Omit<NarramemPersonaCard, 'isDefault'> {
  const { meta, body } = splitFront(raw);
  const mode: PersonaMode = String(meta.mode || '').trim() === 'narrator' ? 'narrator' : 'character';
  return {
    name: String(meta.name || fallbackName).trim() || fallbackName,
    mode,
    summary: String(meta.summary || '').trim(),
    body: body.trim(),
    updatedAt: String(meta.updatedAt || ''),
  };
}

export async function readDefaultPersonaName(userNarramemRoot: string): Promise<string> {
  const meta = await readJsonSafe<RolesMetaFile>(path.join(rolesDirOf(userNarramemRoot), ROLES_META), {});
  return String(meta.defaultRole || '').trim();
}

export async function setDefaultPersonaName(userNarramemRoot: string, name: string): Promise<string> {
  const clean = String(name || '').trim();
  const dir = rolesDirOf(userNarramemRoot);
  await ensureDir(dir);
  if (clean && !(await exists(rolePathOf(userNarramemRoot, clean)))) {
    throw new NarramemError('NOT_FOUND', `找不到身份卡「${clean}」`, 404);
  }
  await writeJsonAtomic(path.join(dir, ROLES_META), { defaultRole: clean });
  return clean;
}

export async function listNarramemPersonas(userNarramemRoot: string): Promise<{
  roles: NarramemPersonaCard[];
  defaultRole: string;
}> {
  const dir = rolesDirOf(userNarramemRoot);
  const defaultRole = await readDefaultPersonaName(userNarramemRoot);
  if (!(await exists(dir))) {
    return { roles: [], defaultRole: '' };
  }
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.md') && !f.startsWith('_'));
  const roles: NarramemPersonaCard[] = [];
  for (const f of files) {
    const stem = f.replace(/\.md$/i, '');
    const raw = await readTextSafe(path.join(dir, f));
    const parsed = parsePersonaMd(raw, stem);
    roles.push({
      ...parsed,
      name: stem,
      isDefault: defaultRole === stem,
    });
  }
  roles.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    return a.name.localeCompare(b.name, 'zh-CN');
  });
  const effectiveDefault = roles.some((r) => r.name === defaultRole) ? defaultRole : '';
  return { roles, defaultRole: effectiveDefault };
}

export async function readNarramemPersona(
  userNarramemRoot: string,
  name: string,
): Promise<NarramemPersonaCard | null> {
  const p = rolePathOf(userNarramemRoot, name);
  if (!(await exists(p))) return null;
  const raw = await readTextSafe(p);
  const defaultRole = await readDefaultPersonaName(userNarramemRoot);
  const stem = sanitizeSegment(name, 40);
  const parsed = parsePersonaMd(raw, stem);
  return {
    ...parsed,
    name: stem,
    isDefault: defaultRole === stem,
  };
}

export async function saveNarramemPersona(
  userNarramemRoot: string,
  params: {
    name: string;
    mode?: PersonaMode;
    summary?: string;
    body: string;
    overwrite?: boolean;
    renameFrom?: string;
    setDefault?: boolean;
  },
): Promise<NarramemPersonaCard> {
  const safeName = sanitizeSegment(params.name, 40);
  const body = String(params.body || '').trim();
  if (!body) {
    throw new NarramemError('INVALID_INPUT', '请填写完整人设正文', 400);
  }
  const dir = rolesDirOf(userNarramemRoot);
  await ensureDir(dir);

  const targetPath = rolePathOf(userNarramemRoot, safeName);
  const renameFrom = params.renameFrom ? sanitizeSegment(params.renameFrom, 40) : '';
  const isRename = Boolean(renameFrom && renameFrom !== safeName);

  if ((!params.overwrite || isRename) && (await exists(targetPath))) {
    throw new NarramemError('CONFLICT', `已存在同名身份卡「${safeName}」`, 409);
  }

  const now = new Date().toISOString();
  const mode: PersonaMode = params.mode === 'narrator' ? 'narrator' : 'character';
  const summary = String(params.summary || '').trim();

  await writeAtomic(
    targetPath,
    serializePersonaMd({
      name: safeName,
      mode,
      summary,
      updatedAt: now,
      body,
    }),
  );

  let defaultRole = await readDefaultPersonaName(userNarramemRoot);
  if (isRename) {
    const oldPath = rolePathOf(userNarramemRoot, renameFrom);
    if (await exists(oldPath)) {
      await fs.rm(oldPath, { force: true });
    }
    if (defaultRole === renameFrom) {
      defaultRole = await setDefaultPersonaName(userNarramemRoot, safeName);
    }
  }

  if (params.setDefault) {
    defaultRole = await setDefaultPersonaName(userNarramemRoot, safeName);
  }

  return {
    name: safeName,
    mode,
    summary,
    body,
    isDefault: defaultRole === safeName,
    updatedAt: now,
  };
}

export async function deleteNarramemPersona(userNarramemRoot: string, name: string): Promise<boolean> {
  const safe = sanitizeSegment(name, 40);
  const p = rolePathOf(userNarramemRoot, safe);
  if (!(await exists(p))) return false;
  await fs.rm(p, { force: true });
  const defaultRole = await readDefaultPersonaName(userNarramemRoot);
  if (defaultRole === safe) {
    await setDefaultPersonaName(userNarramemRoot, '');
  }
  return true;
}

/**
 * 只读同步原版 SillyTavern 用户人设（power_user.personas + persona_descriptions），绝不修改原版 settings.json。
 */
export async function listStNativePersonas(userDirs?: StUserDirectories): Promise<StNativePersona[]> {
  const settings = await readStSettings(userDirs);
  const pu = settings?.power_user;
  if (!pu || typeof pu !== 'object') return [];
  const personasMap = pu.personas && typeof pu.personas === 'object' ? pu.personas : {};
  const descMap = pu.persona_descriptions && typeof pu.persona_descriptions === 'object' ? pu.persona_descriptions : {};
  const defKey = String(pu.default_persona || '').trim();

  const out: StNativePersona[] = [];
  for (const [avatarKey, rawName] of Object.entries(personasMap)) {
    const name = String(rawName || '').trim();
    if (!name) continue;
    const descEntry = (descMap as Record<string, any>)[avatarKey];
    const description =
      typeof descEntry === 'string'
        ? descEntry.trim()
        : typeof descEntry?.description === 'string'
          ? descEntry.description.trim()
          : '';
    out.push({
      avatarKey,
      name,
      description,
      isDefault: defKey === avatarKey,
      avatarUrl: `/User Avatars/${encodeURIComponent(avatarKey)}`,
    });
  }
  out.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
  return out;
}

/**
 * 写入指定存档的独立人设快照 `<saveDir>/玩家人设.md`，并可选更新 `config.md` 里的 user_role / user_role_source。
 */
export async function writeSaveUserPersona(
  saveDir: string,
  persona: {
    userRole: string;
    mode?: PersonaMode;
    summary?: string;
    body: string;
    source?: string;
  },
): Promise<SaveUserPersona> {
  const mode: PersonaMode = persona.mode === 'narrator' ? 'narrator' : 'character';
  const summary = String(persona.summary || '').trim();
  const body = String(persona.body || '').trim();
  const source = String(persona.source || '').trim();
  const userRole = String(persona.userRole || '').trim();
  if (/\{\{\s*user\s*\}\}/i.test(userRole)) {
    throw new NarramemError('INVALID_INPUT', '玩家称呼中严禁包含 {{user}} 占位符', 400);
  }

  if (body || mode === 'narrator') {
    await writeAtomic(
      path.join(saveDir, SAVE_PERSONA_FILE),
      serializePersonaMd({
        name: userRole || '玩家',
        mode,
        summary,
        source,
        body,
      }),
    );
  } else {
    const p = path.join(saveDir, SAVE_PERSONA_FILE);
    if (await exists(p)) await fs.rm(p, { force: true });
  }

  // 同步更新 config.md 中的 user_role 与 user_role_source（保持其余字段原样）
  const cfgPath = path.join(saveDir, 'config.md');
  if (userRole && (await exists(cfgPath))) {
    const rawCfg = await readTextSafe(cfgPath);
    const { meta, body: cfgBody } = splitFront(rawCfg);
    const nextMeta: Record<string, string> = {};
    for (const [k, v] of Object.entries(meta)) {
      if (v !== undefined && v !== null) nextMeta[k] = String(v);
    }
    nextMeta.user_role = userRole;
    if (source) nextMeta.user_role_source = source;
    const lines = [
      '---',
      ...Object.entries(nextMeta).map(([k, v]) => `${k}: ${v}`),
      '---',
      '',
      ...(cfgBody.trim() ? [cfgBody.trim(), ''] : []),
    ];
    await writeAtomic(cfgPath, lines.join('\n'));
  }

  return { userRole, mode, summary, body, source };
}

/**
 * 读取当前存档生效的用户人设：
 * 1. 优先读 `<saveDir>/玩家人设.md`（本局独立快照，随时可局内微调）；
 * 2. 若本局未存快照，尝试按 `roleSource` 或 `userRole` 从叙忆身份卡库或 ST 原版人设解析；
 * 3. 若均无正文，返回仅含 `userRole` 的空壳对象。
 */
export async function resolveSaveUserPersona(opts: {
  saveDir: string;
  userNarramemRoot: string;
  userDirs?: StUserDirectories;
  userRole: string;
  roleSource?: string;
}): Promise<SaveUserPersona> {
  const snapPath = path.join(opts.saveDir, SAVE_PERSONA_FILE);
  if (await exists(snapPath)) {
    const raw = await readTextSafe(snapPath);
    const { meta, body } = splitFront(raw);
    return {
      userRole: String(meta.name || opts.userRole || '玩家').trim(),
      mode: String(meta.mode || '') === 'narrator' ? 'narrator' : 'character',
      summary: String(meta.summary || '').trim(),
      body: body.trim(),
      source: String(meta.source || opts.roleSource || '').trim(),
    };
  }

  const src = String(opts.roleSource || '').trim();
  if (src.startsWith('narramem:')) {
    const nmName = src.slice('narramem:'.length).trim();
    if (nmName) {
      const card = await readNarramemPersona(opts.userNarramemRoot, nmName).catch(() => null);
      if (card) {
        return {
          userRole: opts.userRole || card.name,
          mode: card.mode,
          summary: card.summary,
          body: card.body,
          source: src,
        };
      }
    }
  } else if (src.startsWith('st:')) {
    const key = src.slice('st:'.length).trim();
    const stList = await listStNativePersonas(opts.userDirs).catch(() => []);
    const hit = stList.find((x) => x.avatarKey === key);
    if (hit) {
      return {
        userRole: opts.userRole || hit.name,
        mode: 'character',
        summary: '',
        body: hit.description,
        source: src,
      };
    }
  }

  // 自动按名字匹配同名叙忆身份卡（兼容老存档升级后自动生效）
  if (opts.userRole) {
    const byName = await readNarramemPersona(opts.userNarramemRoot, opts.userRole).catch(() => null);
    if (byName) {
      return {
        userRole: opts.userRole,
        mode: byName.mode,
        summary: byName.summary,
        body: byName.body,
        source: `narramem:${byName.name}`,
      };
    }
  }

  return {
    userRole: opts.userRole || '玩家',
    mode: 'character',
    summary: '',
    body: '',
    source: src,
  };
}

/**
 * 将生效的用户人设与后台演进的梦呓（用户画像）拼成标准 `<用户角色>` 提示词块。
 */
export function formatUserPersonaBlock(persona: SaveUserPersona, dreamMd = ''): string {
  const safeName = String(persona.userRole || '玩家').trim() || '玩家';
  const expand = (s: string) => (/\{\{\s*user\s*\}\}/i.test(safeName) ? s : subUser(s, safeName));
  const parts: string[] = [];
  if (persona.mode === 'narrator') {
    parts.push(`当前玩家身份：${safeName}（旁白 / 观察者模式：不作为实体角色强行入场，仅以镜头观察与引导剧情推进）`);
  } else {
    parts.push(`当前玩家角色名：${safeName}`);
  }
  if (persona.summary) {
    parts.push(`身份简介：${expand(persona.summary)}`);
  }
  if (persona.body) {
    parts.push(expand(persona.body));
  }
  const cleanDream = String(dreamMd || '').trim();
  if (cleanDream) {
    parts.push(`<他怎么表达>\n${expand(cleanDream)}\n</他怎么表达>`);
  }
  return `<用户角色>\n${parts.join('\n\n')}\n</用户角色>`;
}
