import type { BodyStyleRule, WriterReminderRule } from '@narramem/vars-core';
import { type WorldCardDoc } from '@narramem/world-core';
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
    roles: Array<{
        name: string;
        file: string;
        summary: string;
        holder: boolean;
    }>;
    hasVars: boolean;
    summary: string;
    tags: string[];
    updated: string;
}
export declare function readCardMeta(worldDir: string): Promise<CardMetaJson>;
export declare function scanWorldCardFiles(worldDir: string): Promise<WorldCardDoc[]>;
export declare function listWorlds(userNarramemRoot: string): Promise<WorldSummary[]>;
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
export declare function bootstrapSave(userNarramemRoot: string, params: BootstrapSaveParams): Promise<{
    saveId: string;
    saveDir: string;
    turn0Body: string;
    landed: string[];
}>;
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
export declare function importStPngToWorld(userNarramemRoot: string, pngBuffer: Buffer, targetWorldName?: string): Promise<StImportSummary>;
export declare function readSaveConfig(saveDir: string): Promise<{
    name: string;
    worldBook: string;
    userRole: string;
    roleSource: string;
}>;
//# sourceMappingURL=world-service.d.ts.map