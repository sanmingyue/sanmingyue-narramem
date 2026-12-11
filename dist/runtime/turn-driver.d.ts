import { TypedEventBus } from '@narramem/shared';
import { type PromptPostProcessingMode, type StPresetJson } from '@narramem/prompt-core';
import type { StUserDirectories } from '../kernel/paths.js';
import type { AgentTarget } from '../gateway/types.js';
import { RunBuffer } from './run-buffer.js';
export interface PresetRuntimeConfig {
    mode: 'st-preset' | 'narramem-native';
    presetName?: string;
    stPreset?: StPresetJson;
    mutedIdentifiers?: string[];
    unmutedIdentifiers?: string[];
    enabledOverrides?: Record<string, boolean>;
    samplingOverrides?: Record<string, number | string>;
    autoMuteConflicts?: boolean;
    /** 出站消息后处理模式（默认 auto 跟随预设 squash_system_messages / custom_prompt_post_processing） */
    postProcessing?: PromptPostProcessingMode;
    /** 是否挂载叙忆回想工具（内置 Agent 预设默认开，玩家 ST 预设默认关以防破坏尾部 assistant Prefill 破限） */
    enableRecallTools?: boolean;
    /** 叙忆原生模式是否启用 OAI 伪 JSON 壳与 turn_body 工具 */
    usePseudoJson?: boolean;
    useTurnBodyTool?: boolean;
    recentTurnsKeep?: number;
}
export interface DriveTurnParams {
    userHandle: string;
    userNarramemRoot: string;
    userDirs?: StUserDirectories;
    saveId: string;
    inputText: string;
    tier?: number;
    note?: string;
    redoTurn?: number;
    redoAsk?: string;
    narr?: string;
    presetConfig?: PresetRuntimeConfig;
    /** 可选覆盖写手/叙忆目标（便于单测与冒烟脚本直注） */
    writerTargetOverride?: Omit<AgentTarget, 'agentId'>;
    scribeTargetOverride?: Omit<AgentTarget, 'agentId'>;
}
/**
 * 叙忆单人核心运行时编排器（M06）：
 * 管理三轨异步状态（Run 缓冲、叙忆主轨 Promise、EventBus 派发轨 2/轨 3）与存档级互斥写锁。
 */
export interface DriveLensParams {
    userHandle: string;
    userNarramemRoot: string;
    userDirs?: StUserDirectories;
    saveId: string;
    turn: number;
    lensMode: 'hold' | 'zoom' | 'her';
    words?: number;
    quote?: string;
    targetChar?: string;
    appendToTurn?: boolean;
    presetConfig?: PresetRuntimeConfig;
    writerTargetOverride?: Omit<AgentTarget, 'agentId'>;
}
export declare class TurnOrchestrator {
    readonly eventBus: TypedEventBus;
    private readonly mutex;
    private readonly activeRuns;
    private readonly stateTasks;
    constructor(eventBus: TypedEventBus);
    getRun(saveKey: string): RunBuffer | undefined;
    stopWriter(saveKey: string): boolean;
    stopBackground(saveKey: string): boolean;
    waitStateIdle(saveKey: string, timeoutMs?: number): Promise<void>;
    /**
     * 后台轨 1：并发分工叙忆与单锁原子落盘（支持局部补算 `onlySliceNames`）。
     */
    runScribeForTurn(opts: {
        saveKey: string;
        saveDir: string;
        worldDir: string;
        userHandle: string;
        userNarramemRoot: string;
        userDirs?: StUserDirectories;
        turn: number;
        tier: number;
        userRole: string;
        seenWorldFiles: string[];
        onlySliceNames?: string[];
        signal?: AbortSignal;
        scribeTargetOverride?: Omit<AgentTarget, 'agentId'>;
    }): Promise<{
        landed: string[];
        failedSlices: string[];
    }>;
    /**
     * 发起单轮完整执行（创建 RunBuffer 后台运行，返回 RunBuffer 供 HTTP NDJSON 订阅）。
     */
    startTurn(params: DriveTurnParams): RunBuffer;
    private executeDrive;
    /**
     * M09 加写三镜头（hold 停在这儿 / zoom 挑一句展开 / her 换到某人视角）：
     * 走 `lens` 槽位、绝不推进时间、不触动主时间线或叙忆；可选追加至当前楼层末尾。
     */
    startLens(params: DriveLensParams): RunBuffer;
    private executeLens;
    /**
     * 0 Token 提示词组装透视镜（Dry-Run）：
     * 复用与实跑完全一致的喂料与 ST 预设两阶段宏组装逻辑，不调用 LLM，供玩家核验任何第三方预设是否按叙忆逻辑安全运行。
     */
    previewPrompt(params: {
        userNarramemRoot: string;
        userDirs?: StUserDirectories;
        saveId: string;
        inputText?: string;
        tier?: number;
        presetConfig?: PresetRuntimeConfig;
    }): Promise<{
        mode: 'st-preset' | 'narramem-native';
        totalMessages: number;
        totalChars: number;
        estTokens: number;
        segments: Array<{
            index: number;
            role: string;
            source: string;
            label: string;
            chars: number;
            estTokens: number;
            preview: string;
        }>;
        conflicts: Array<{
            identifier: string;
            name: string;
            category: string;
            reason: string;
        }>;
        autoMutedIdentifiers: string[];
        macroVarsResolved: Record<string, string>;
        injectedSlots: {
            worldStatic: boolean;
            persona: boolean;
            history: boolean;
            dynamicFeed: boolean;
        };
        sampling?: Record<string, unknown>;
        appliedOutboundScripts?: string[];
        outboundScriptErrors?: Array<{
            name: string;
            error: string;
        }>;
    }>;
}
//# sourceMappingURL=turn-driver.d.ts.map