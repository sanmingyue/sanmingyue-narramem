import type { AgentId } from '@narramem/shared';
import type { StUserDirectories } from '../kernel/paths.js';
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';
export interface ToolCall {
    id: string;
    type: 'function';
    function: {
        name: string;
        arguments: string;
    };
    /** 透传厂商扩展字段（如 Google Gemini 3 官方 OpenAI 兼容端点必需的 extra_content.google.thought_signature） */
    extra_content?: Record<string, unknown>;
}
export interface ChatMessage {
    role: ChatRole;
    content: string;
    tool_calls?: ToolCall[];
    tool_call_id?: string;
    name?: string;
    /** 原生 Anthropic 思考块透传（仅工具循环内临时使用） */
    _anthropicBlocks?: unknown[];
}
export interface ToolDef {
    type: 'function';
    function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
    };
}
export interface SamplingParams {
    temperature?: number;
    top_p?: number;
    top_k?: number;
    max_tokens?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
    seed?: number;
    reasoning_effort?: string;
    stop?: string[];
}
export interface AgentTarget {
    agentId: AgentId;
    source: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    profileId?: string;
    profileName?: string;
    reasoningEffort?: string;
    isAnthropic: boolean;
    isLocal: boolean;
}
export interface AgentSlotBinding {
    mode: 'st-current' | 'st-profile' | 'custom-endpoint';
    profileId?: string;
    endpointName?: string;
    model?: string;
    reasoningEffort?: string;
}
export interface CustomEndpointConfig {
    name: string;
    baseUrl: string;
    apiKey: string;
    /** 可选多把密钥（并发请求自动轮询分流，防单 Key 触发 429）；留空时退回 apiKey */
    apiKeys?: string[];
    defaultModel?: string;
}
export interface ConcurrencyConfig {
    /** 后台叙忆分片最大并发数（1 ~ 8，默认 4） */
    scribe?: number;
}
export interface EngineConfigFile {
    slots: Partial<Record<AgentId, AgentSlotBinding>>;
    endpoints: CustomEndpointConfig[];
    concurrency?: ConcurrencyConfig;
}
export interface StCurrentSummary {
    source: string;
    baseUrl: string;
    model: string;
    hasKey: boolean;
    isLocal: boolean;
}
export interface StReverseProxySummary {
    name: string;
    url: string;
}
export interface ResolvedSlotSummary {
    agentId: AgentId;
    isExplicit: boolean;
    inheritedFrom: 'state' | 'writer' | null;
    mode: 'st-current' | 'st-profile' | 'custom-endpoint';
    sourceLabel: string;
    endpointName?: string;
    profileId?: string;
    profileName?: string;
    model: string;
    baseUrl: string;
    reasoningEffort: string;
    hasKey: boolean;
    isLocal: boolean;
}
export type GatewayEvent = {
    type: 'phase';
    text: string;
} | {
    type: 'think';
    text: string;
} | {
    type: 'tool';
    name: string;
    label: string;
    args: Record<string, unknown>;
} | {
    type: 'delta';
    text: string;
} | {
    type: 'say';
    text: string;
} | {
    type: 'result';
    body: string;
    rawContent: string;
    toolCalls: ToolCall[];
    finishReason: string;
    stopDiagnosis: string;
    truncated: boolean;
    usage: TokenUsage;
    elapsedMs: number;
    model: string;
    source: string;
} | {
    type: 'error';
    text: string;
    status?: number;
};
export interface TokenUsage {
    prompt_tokens: number;
    completion_tokens: number;
    cache_read_tokens?: number;
    reasoning_tokens?: number;
}
export interface RunAgentOptions {
    agentId: AgentId;
    userDirs?: StUserDirectories;
    userDataRoot?: string;
    /** 可选直接覆盖目标（单测、Mock Server 或显式临时调用） */
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    messages: ChatMessage[];
    tools?: ToolDef[];
    onToolCall?: (name: string, args: Record<string, unknown>) => Promise<string> | string;
    toolLabeler?: (name: string, args: Record<string, unknown>) => string;
    toolRounds?: number;
    /** 交活工具名（如 turn_body）：模型调用后立即收工退出工具循环 */
    deliverToolName?: string;
    /** 若调用了列表中任一工具，执行完即收工 */
    stopOnTools?: string[];
    sampling?: SamplingParams;
    signal?: AbortSignal;
    timeoutMs?: number;
}
export interface TokenCountResult {
    count: number;
    tokenizer: string;
    estimated: boolean;
}
export interface CacheBudgetReport {
    prefix: number;
    history: number;
    dynamic: number;
    rules: number;
    total: number;
    cacheRatio: number;
    tokenizer: string;
    estimated: boolean;
}
//# sourceMappingURL=types.d.ts.map