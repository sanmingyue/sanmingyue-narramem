import { type AgentId } from '@narramem/shared';
import type { StUserDirectories } from '../kernel/paths.js';
import type { AgentTarget, CacheBudgetReport, ChatMessage, CustomEndpointConfig, EngineConfigFile, ResolvedSlotSummary, StCurrentSummary, StReverseProxySummary, TokenCountResult } from './types.js';
export interface StProfileSummary {
    id: string;
    name: string;
    mode: string;
    api: string;
    model: string;
    apiUrl: string;
    secretId?: string;
    proxy?: string;
}
export declare function getStSecretsModule(stRoot?: string): Promise<any | null>;
export declare function getStTokenizersModule(stRoot?: string): Promise<any | null>;
export declare function isLocalBaseUrl(baseUrl: string): boolean;
export declare function isAnthropicEndpoint(source: string, baseUrl: string): boolean;
export declare function maskSecret(key: string): string;
export declare function maskSecretTail(key: string): string;
/** 归一化单个自定义出处的全部有效密钥列表（兼容旧单 key 字段 apiKey 与新多 key 字段 apiKeys） */
export declare function getEndpointKeys(ep: Pick<CustomEndpointConfig, 'apiKey' | 'apiKeys'>): string[];
export declare function pickEndpointKey(ep: CustomEndpointConfig): string;
export declare function resetEndpointKeyCursors(): void;
export declare function listStReverseProxies(userDirs?: StUserDirectories): Promise<StReverseProxySummary[]>;
export declare function readStCurrentSummary(userDirs?: StUserDirectories, stRoot?: string): Promise<StCurrentSummary>;
/**
 * 读取 ST 用户 settings.json（只读安全解析）。
 */
export declare function readStSettings(userDirs?: StUserDirectories): Promise<Record<string, any>>;
/**
 * 列出用户在 SillyTavern 中配好的所有 Connection Profiles（脱敏，不含明文 Key）。
 */
export declare function listStConnectionProfiles(userDirs?: StUserDirectories): Promise<StProfileSummary[]>;
/**
 * 后端安全读取 ST secrets.json 里的真实明文 Key（同进程直调 ST secrets.js，绝不外泄给前端）。
 */
export declare function readStSecretValue(userDirs: StUserDirectories | undefined, source: string, secretId?: string, stRoot?: string): Promise<string>;
/**
 * 在叙忆新前端中直接写入/新增 SillyTavern 原生 Secret（写回 ST secrets.json，切回旧酒馆照常生效）。
 */
export declare function writeStSecretValue(userDirs: StUserDirectories, source: string, value: string, label?: string, stRoot?: string): Promise<{
    id: string;
    label: string;
    masked: string;
}>;
export declare function readEngineConfig(userNarramemRoot: string): Promise<EngineConfigFile>;
export declare function writeEngineConfig(userNarramemRoot: string, cfg: EngineConfigFile): Promise<void>;
/**
 * 解析显式目标（用于「测试连通」或选模前「拉取模型列表」，无需先落盘保存槽位）。
 */
export declare function resolveExplicitTarget(spec: {
    mode: 'st-current' | 'st-profile' | 'custom-endpoint' | 'raw';
    profileId?: string;
    endpointName?: string;
    model?: string;
    reasoningEffort?: string;
    baseUrl?: string;
    apiKey?: string;
}, userDirs?: StUserDirectories, userNarramemRoot?: string, stRoot?: string, agentId?: AgentId): Promise<AgentTarget>;
/**
 * 解析指定 Agent 槽位的真实执行目标（支持 14 槽位、`FOLLOW_STATE_AGENTS` 继承、多 Key 轮询与 ST 原生渠道回退）。
 */
export declare function resolveAgentTarget(agentId: AgentId, userDirs?: StUserDirectories, userNarramemRoot?: string, stRoot?: string): Promise<AgentTarget>;
/**
 * 一次性计算全部 14 槽位的脱敏生效摘要（供前端设置页直观展示每格走哪个出处、是否继承自叙忆/正文）。
 */
export declare function resolveAllSlotSummaries(userDirs?: StUserDirectories, userNarramemRoot?: string, stRoot?: string): Promise<Record<AgentId, ResolvedSlotSummary>>;
export declare function countTextTokens(text: string, model?: string, stRoot?: string): Promise<TokenCountResult>;
export declare function countMessagesTokens(messages: ChatMessage[], model?: string, stRoot?: string): Promise<TokenCountResult>;
export declare function measurePromptCacheBudget(prefixMsgs: ChatMessage[], historyMsgs: ChatMessage[], dynamicMsgs: ChatMessage[], ruleMsgs: ChatMessage[], model?: string, stRoot?: string): Promise<CacheBudgetReport>;
//# sourceMappingURL=st-bridge.d.ts.map