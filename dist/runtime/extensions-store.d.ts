import { type ManagedRegexScript, type StPresetJson, type StRegexScript } from '@narramem/prompt-core';
import type { StUserDirectories } from '../kernel/paths.js';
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
export declare function readRegexOverrides(userRoot: string): Promise<Record<string, boolean>>;
export declare function writeRegexOverrides(userRoot: string, overrides: Record<string, boolean>): Promise<void>;
export declare function readCustomRegexScripts(userRoot: string): Promise<StRegexScript[]>;
export declare function writeCustomRegexScripts(userRoot: string, scripts: StRegexScript[]): Promise<void>;
export declare function readStGlobalRegexScripts(userDirs?: StUserDirectories): Promise<StRegexScript[]>;
export declare function extractPresetRegexScripts(preset?: StPresetJson): StRegexScript[];
/**
 * 仅做只读检测：识别原版 ST 预设内是否打包了旧酒馆助手（tavern_helper）脚本，
 * 供前端展示透明迁移提示，绝不直接执行原版 DOM 寄生脚本。
 */
export declare function extractLegacyPresetHelperScripts(preset?: StPresetJson): LegacyPresetHelperScript[];
export declare function readCardLocalRegexScripts(worldDir?: string): Promise<StRegexScript[]>;
/**
 * 汇总当前生效的全部正则（顺序对齐 ST：ST全局 → 叙忆自建 → 当前预设 → 角色卡局部），并叠加上无损开关覆盖。
 */
export declare function collectManagedRegexScripts(opts: {
    userRoot: string;
    userDirs?: StUserDirectories;
    preset?: StPresetJson;
    presetName?: string;
    worldDir?: string;
    worldName?: string;
}): Promise<ManagedRegexScript[]>;
export declare function setRegexOverride(userRoot: string, source: ManagedRegexScript['source'], id: string, enabled: boolean | null): Promise<Record<string, boolean>>;
export declare function addOrImportCustomRegex(userRoot: string, payload: unknown): Promise<{
    added: StRegexScript[];
    total: number;
}>;
export declare function updateCustomRegex(userRoot: string, id: string, patch: Partial<StRegexScript>): Promise<StRegexScript | null>;
export declare function deleteCustomRegex(userRoot: string, id: string): Promise<boolean>;
export declare function readUserScripts(userRoot: string): Promise<NarramemUserScript[]>;
export declare function writeUserScripts(userRoot: string, list: NarramemUserScript[]): Promise<void>;
export declare function createOrImportUserScripts(userRoot: string, payload: unknown): Promise<{
    added: NarramemUserScript[];
    total: number;
}>;
export declare function updateUserScript(userRoot: string, id: string, patch: Partial<NarramemUserScript>): Promise<NarramemUserScript | null>;
export declare function deleteUserScript(userRoot: string, id: string): Promise<boolean>;
//# sourceMappingURL=extensions-store.d.ts.map