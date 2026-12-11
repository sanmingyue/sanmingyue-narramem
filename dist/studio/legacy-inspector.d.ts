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
export declare function estimateTokens(text: string): number;
export declare function readLegacyProgress(worldDir: string): Promise<LegacyProgressState>;
export declare function saveLegacyStageState(worldDir: string, patch: {
    skippedStages?: Partial<Record<LegacyStageId, boolean>>;
    completedStages?: Partial<Record<LegacyStageId, boolean>>;
    addConvertedLoreIndices?: number[];
}): Promise<LegacyProgressState>;
/**
 * 0-Token 全面拆解旧酒馆 `_原卡.json` 与当前工作区状态，生成 5 步可视化移植计划。
 */
export declare function inspectLegacyCard(worldDir: string, worldName: string): Promise<LegacyMigrationPlan | null>;
/**
 * 0-Token 确定性直转基础设定与勾选的开场白。
 */
export declare function applyLegacyBasics(worldDir: string, worldName: string, opts?: {
    writeScenario?: boolean;
    writeCharacter?: boolean;
    openingIndices?: number[];
}): Promise<{
    written: string[];
}>;
/**
 * 0-Token 确定性批量导入所选世界书条目（支持指定目标类型：auto / world / lore / character）。
 */
export declare function applyLegacyLorebook(worldDir: string, opts: {
    indices: number[];
    mode?: 'auto' | 'world' | 'lore' | 'character';
}): Promise<{
    written: string[];
    convertedIndices: number[];
}>;
/**
 * 0-Token 将选中的原卡 `regex_scripts` 直接迁入卡内 `正则.json`，由叙忆正则沙箱原生渲染。
 */
export declare function applyLegacyRegexToCard(worldDir: string, regexIndices: number[]): Promise<{
    imported: number;
    totalCardRegex: number;
    file: string;
}>;
/**
 * 清理 `_待转化/` 遗留目录与临时移植进度（保留 `_原卡.json` 供日后查阅或可选一并移除）。
 */
export declare function cleanupLegacyPending(worldDir: string, opts?: {
    removeRawJson?: boolean;
}): Promise<{
    removed: string[];
}>;
//# sourceMappingURL=legacy-inspector.d.ts.map