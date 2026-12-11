import { type StUserDirectories } from '../kernel/paths.js';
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
    source: string;
}
export declare function readDefaultPersonaName(userNarramemRoot: string): Promise<string>;
export declare function setDefaultPersonaName(userNarramemRoot: string, name: string): Promise<string>;
export declare function listNarramemPersonas(userNarramemRoot: string): Promise<{
    roles: NarramemPersonaCard[];
    defaultRole: string;
}>;
export declare function readNarramemPersona(userNarramemRoot: string, name: string): Promise<NarramemPersonaCard | null>;
export declare function saveNarramemPersona(userNarramemRoot: string, params: {
    name: string;
    mode?: PersonaMode;
    summary?: string;
    body: string;
    overwrite?: boolean;
    renameFrom?: string;
    setDefault?: boolean;
}): Promise<NarramemPersonaCard>;
export declare function deleteNarramemPersona(userNarramemRoot: string, name: string): Promise<boolean>;
/**
 * 只读同步原版 SillyTavern 用户人设（power_user.personas + persona_descriptions），绝不修改原版 settings.json。
 */
export declare function listStNativePersonas(userDirs?: StUserDirectories): Promise<StNativePersona[]>;
/**
 * 写入指定存档的独立人设快照 `<saveDir>/玩家人设.md`，并可选更新 `config.md` 里的 user_role / user_role_source。
 */
export declare function writeSaveUserPersona(saveDir: string, persona: {
    userRole: string;
    mode?: PersonaMode;
    summary?: string;
    body: string;
    source?: string;
}): Promise<SaveUserPersona>;
/**
 * 读取当前存档生效的用户人设：
 * 1. 优先读 `<saveDir>/玩家人设.md`（本局独立快照，随时可局内微调）；
 * 2. 若本局未存快照，尝试按 `roleSource` 或 `userRole` 从叙忆身份卡库或 ST 原版人设解析；
 * 3. 若均无正文，返回仅含 `userRole` 的空壳对象。
 */
export declare function resolveSaveUserPersona(opts: {
    saveDir: string;
    userNarramemRoot: string;
    userDirs?: StUserDirectories;
    userRole: string;
    roleSource?: string;
}): Promise<SaveUserPersona>;
/**
 * 将生效的用户人设与后台演进的梦呓（用户画像）拼成标准 `<用户角色>` 提示词块。
 */
export declare function formatUserPersonaBlock(persona: SaveUserPersona, dreamMd?: string): string;
//# sourceMappingURL=persona-store.d.ts.map