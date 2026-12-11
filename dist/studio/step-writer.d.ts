import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { auditWorldCard, type AuditIssue } from './card-auditor.js';
export type StudioStepKind = 'outline' | 'character' | 'lore' | 'vars' | 'opening' | 'autofix' | 'convert_chars' | 'convert_vars' | 'convert_opening';
export interface StudioStepMeta {
    kind: StudioStepKind;
    flow: 'scratch' | 'convert' | 'both';
    title: string;
    desc: string;
    placeholder: string;
}
export declare const STUDIO_STEPS_META: StudioStepMeta[];
export interface FileProposal {
    path: string;
    existedBefore: boolean;
    oldContent: string;
    newContent: string;
    issues: AuditIssue[];
}
export interface RunStudioStepParams {
    userNarramemRoot: string;
    userDirs?: StUserDirectories;
    worldName: string;
    stepKind: StudioStepKind;
    prompt: string;
    confirmBeforeWrite?: boolean;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}
export interface RunStudioStepResult {
    stepKind: StudioStepKind;
    reply: string;
    applied: boolean;
    proposals: FileProposal[];
    changedFiles: string[];
    turnId?: number;
    audit: Awaited<ReturnType<typeof auditWorldCard>>;
}
/**
 * 按次分步写卡执行器（1 次点击 = 1 次精准定向 LLM 请求）：
 * - 支持 `confirmBeforeWrite: true` 暂存为 Diff 提案，由作者预览后再落盘；
 * - 无论预览还是直写，均对每个文件跑单文件硬校验。
 */
export declare function runStudioStep(params: RunStudioStepParams): Promise<RunStudioStepResult>;
/**
 * 原子确认落盘提案列表，并统一写入按轮撤回快照与 30 份版本归档。
 */
export declare function applyStudioProposals(userNarramemRoot: string, worldName: string, items: Array<{
    path: string;
    content: string;
}>): Promise<{
    changedFiles: string[];
    turnId: number;
    audit: Awaited<ReturnType<typeof auditWorldCard>>;
}>;
/**
 * 0 Token 一键新建标准模板文件（像酒馆点击「+ 新条目」一样零 API 成本，直接进可视化表单填！）。
 */
export declare function createTemplateFile(worldDir: string, templateType: 'world' | 'character' | 'lore' | 'vars' | 'opening', rawName?: string): Promise<{
    path: string;
    content: string;
}>;
/**
 * 列出指定文件在 `_写卡历史/` 中归档的历史版本（最多 30 份，最新在前）。
 */
export declare function listFileVersions(worldDir: string, relPath: string): Promise<Array<{
    id: string;
    size: number;
}>>;
export declare function restoreFileVersion(userNarramemRoot: string, worldName: string, relPath: string, versionId: string): Promise<{
    path: string;
    content: string;
}>;
//# sourceMappingURL=step-writer.d.ts.map