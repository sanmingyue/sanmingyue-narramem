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
export declare function playActivityPath(userNarramemRoot: string): string;
export declare function readPlayActivity(userNarramemRoot: string): Promise<PlayActivityStore>;
export declare function writePlayActivity(userNarramemRoot: string, store: PlayActivityStore): Promise<void>;
/**
 * 登记一次游玩活动（建档 / 打开切换 / 发出回合），同时刷新该存档与所属角色卡的 MRU 时间戳。
 */
export declare function touchSaveActivity(userNarramemRoot: string, params: {
    saveId: string;
    worldBook: string;
    lastTurn?: number;
    lastPreview?: string;
    nowIso?: string;
}): Promise<PlayActivityStore>;
export declare function updateSaveActivityMeta(userNarramemRoot: string, saveId: string, patch: {
    worldBook?: string;
    pinned?: boolean;
    displayName?: string;
}): Promise<SaveActivityEntry>;
export declare function removeSaveActivity(userNarramemRoot: string, saveId: string): Promise<void>;
export declare function updateWorldActivityMeta(userNarramemRoot: string, worldName: string, patch: {
    favorite?: boolean;
    pinned?: boolean;
}): Promise<WorldActivityEntry>;
//# sourceMappingURL=play-activity.d.ts.map