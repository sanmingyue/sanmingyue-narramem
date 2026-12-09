/**
 * 叙忆（Narramem）精准 MRU 游玩活动账本（play-activity.json）
 * - 独立于文件系统目录 mtime，精确记录「玩了卡 1 再玩卡 2 → 卡 2 排第 1、卡 1 排第 2」的游玩记忆顺序；
 * - 统一管理存档置顶、自定义显示名、最后游玩时间/楼层摘要，以及角色卡收藏与置顶状态；
 * - 供日常对话左栏「正在玩的卡 → 下挂已有存档」与角色卡页「最近在玩」共享同一真相源。
 */
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../kernel/storage-adapter.js';

export interface SaveActivityEntry {
  worldBook: string;
  lastPlayedAt: string;
  lastTurn?: number;
  lastPreview?: string;
  pinned?: boolean;
  displayName?: string;
}

export interface WorldActivityEntry {
  lastPlayedAt?: string;
  lastSaveId?: string;
  pinned?: boolean;
  favorite?: boolean;
}

export interface PlayActivityStore {
  version: 1;
  saves: Record<string, SaveActivityEntry>;
  worlds: Record<string, WorldActivityEntry>;
}

const EMPTY_ACTIVITY: PlayActivityStore = { version: 1, saves: {}, worlds: {} };

export function playActivityPath(userNarramemRoot: string): string {
  return path.join(userNarramemRoot, 'play-activity.json');
}

export async function readPlayActivity(userNarramemRoot: string): Promise<PlayActivityStore> {
  const raw = await readJsonSafe<Partial<PlayActivityStore>>(playActivityPath(userNarramemRoot), {});
  return {
    version: 1,
    saves: raw?.saves && typeof raw.saves === 'object' ? { ...raw.saves } : {},
    worlds: raw?.worlds && typeof raw.worlds === 'object' ? { ...raw.worlds } : {},
  };
}

export async function writePlayActivity(userNarramemRoot: string, store: PlayActivityStore): Promise<void> {
  await writeJsonAtomic(playActivityPath(userNarramemRoot), store);
}

/**
 * 登记一次游玩活动（建档 / 打开切换 / 发出回合），同时刷新该存档与所属角色卡的 MRU 时间戳。
 */
export async function touchSaveActivity(
  userNarramemRoot: string,
  params: {
    saveId: string;
    worldBook: string;
    lastTurn?: number;
    lastPreview?: string;
    nowIso?: string;
  },
): Promise<PlayActivityStore> {
  const store = await readPlayActivity(userNarramemRoot);
  const now = params.nowIso || new Date().toISOString();
  const prevSave = store.saves[params.saveId] || { worldBook: params.worldBook, lastPlayedAt: now };

  store.saves[params.saveId] = {
    ...prevSave,
    worldBook: params.worldBook || prevSave.worldBook,
    lastPlayedAt: now,
    lastTurn: params.lastTurn !== undefined ? params.lastTurn : prevSave.lastTurn,
    lastPreview: params.lastPreview !== undefined ? params.lastPreview.slice(0, 80) : prevSave.lastPreview,
  };

  if (params.worldBook) {
    const prevWorld = store.worlds[params.worldBook] || {};
    store.worlds[params.worldBook] = {
      ...prevWorld,
      lastPlayedAt: now,
      lastSaveId: params.saveId,
    };
  }

  await writePlayActivity(userNarramemRoot, store);
  return store;
}

export async function updateSaveActivityMeta(
  userNarramemRoot: string,
  saveId: string,
  patch: { worldBook?: string; pinned?: boolean; displayName?: string },
): Promise<SaveActivityEntry> {
  const store = await readPlayActivity(userNarramemRoot);
  const prev = store.saves[saveId] || {
    worldBook: patch.worldBook || '',
    lastPlayedAt: new Date().toISOString(),
  };
  const next: SaveActivityEntry = {
    ...prev,
    worldBook: patch.worldBook || prev.worldBook,
    pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : prev.pinned,
    displayName: patch.displayName !== undefined ? String(patch.displayName).trim().slice(0, 50) : prev.displayName,
  };
  store.saves[saveId] = next;
  await writePlayActivity(userNarramemRoot, store);
  return next;
}

export async function removeSaveActivity(userNarramemRoot: string, saveId: string): Promise<void> {
  const store = await readPlayActivity(userNarramemRoot);
  const removed = store.saves[saveId];
  delete store.saves[saveId];
  if (removed?.worldBook) {
    const wb = removed.worldBook;
    const remaining = Object.entries(store.saves)
      .filter(([, v]) => v.worldBook === wb)
      .sort((a, b) => b[1].lastPlayedAt.localeCompare(a[1].lastPlayedAt));
    const curW = store.worlds[wb];
    if (curW) {
      if (remaining.length > 0) {
        curW.lastSaveId = remaining[0]![0];
        curW.lastPlayedAt = remaining[0]![1].lastPlayedAt;
      } else {
        delete curW.lastSaveId;
      }
    }
  }
  await writePlayActivity(userNarramemRoot, store);
}

export async function updateWorldActivityMeta(
  userNarramemRoot: string,
  worldName: string,
  patch: { favorite?: boolean; pinned?: boolean },
): Promise<WorldActivityEntry> {
  const store = await readPlayActivity(userNarramemRoot);
  const prev = store.worlds[worldName] || {};
  const next: WorldActivityEntry = {
    ...prev,
    favorite: patch.favorite !== undefined ? Boolean(patch.favorite) : prev.favorite,
    pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : prev.pinned,
  };
  store.worlds[worldName] = next;
  await writePlayActivity(userNarramemRoot, store);
  return next;
}
