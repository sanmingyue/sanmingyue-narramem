export type PromptRole = 'system' | 'user' | 'assistant';

export type PromptPostProcessingMode =
  | 'auto'
  | 'none'
  | 'merge'
  | 'semi'
  | 'strict'
  | 'single'
  | 'noass';

export interface PromptMessage {
  role: PromptRole;
  content: string;
}

export interface StPresetPromptEntry {
  identifier: string;
  name?: string;
  role?: string;
  content?: string;
  enabled?: boolean;
  marker?: boolean;
  system_prompt?: boolean;
  injection_position?: number; // 0 = relative, 1 = in-chat depth
  injection_depth?: number;
  injection_order?: number;
  forbid_overrides?: boolean;
}

export interface StPresetOrderGroup {
  character_id: number;
  order: Array<{ identifier: string; enabled: boolean }>;
}

export interface StPresetJson {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  openai_max_tokens?: number;
  seed?: number;
  reasoning_effort?: string;
  prompts?: StPresetPromptEntry[];
  prompt_order?: StPresetOrderGroup[];
  [key: string]: unknown;
}

export interface ExtractedSampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  max_tokens?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  seed?: number;
  reasoning_effort?: string;
}

export interface RecentTurn {
  userInput: string;
  assistantBody: string;
}

/**
 * 叙忆引擎装配给前台写手的四大高密度血肉插槽：
 */
export interface NarramemFeedSlots {
  /** 稳定前缀（每轮字节不变）：常驻 <世界观> + 无路径角色名册 */
  worldStaticPrefix: string;
  /** 玩家身份卡（两段式）+ <梦呓> 表达画像 */
  personaWithDream: string;
  /** 近 K 轮真对话（默认 K=2） */
  recentTurns: RecentTurn[];
  /** 本轮全量动态 <本局> 喂料（场景/日期表/变量/暗账/时间线/连锁/知情/人设与样子/命中世界书/挑出记忆/性爱/提醒） */
  dynamicSituationFeed: string;
  /** 本轮玩家最新发言 */
  currentUserInput: string;
  /** 基础宏替换上下文 */
  macros: {
    user: string;
    char: string;
  };
}

export interface PresetConflict {
  identifier: string;
  name: string;
  category: 'mvu' | 'ejs' | 'legacy-status' | 'manual-summary' | 'legacy-memory' | 'format-override';
  reason: string;
}

export type PromptSegmentSource =
  | 'st-preset'
  | 'st-inchat'
  | 'narramem-static'
  | 'narramem-persona'
  | 'narramem-history'
  | 'narramem-dynamic'
  | 'user-input';

export interface PromptSegmentInfo {
  index: number;
  role: PromptRole;
  source: PromptSegmentSource;
  label: string;
  chars: number;
  estTokens: number;
  preview: string;
}

export interface StPresetAssembleOptions {
  /** 用户在叙忆中额外静音的单条预设 identifier（绝不修改原预设文件） */
  mutedIdentifiers?: string[];
  /** 用户明确解除自动静音的冲突条目 identifier（允许手动恢复） */
  unmutedIdentifiers?: string[];
  /** 叙忆预设页逐条开关无损覆盖表（true=强制开启原禁用条目，false=关闭条目，优先级高于自动静音） */
  enabledOverrides?: Record<string, boolean>;
  /** 叙忆预设页采样参数无损微调覆盖 */
  samplingOverrides?: Partial<ExtractedSampling>;
  /** 是否自动预静音检测到的冲突条目（默认 true，防止第三方预设旧状态栏/MVU 破坏叙忆） */
  autoMuteConflicts?: boolean;
  /** 是否自动合并相邻同 role 消息（默认 false，保持玩家预设原始消息边界） */
  mergeAdjacentSameRole?: boolean;
  /** 出站消息后处理模式（默认 'auto' 自动跟随预设的 squash_system_messages / custom_prompt_post_processing） */
  postProcessing?: PromptPostProcessingMode;
  /** 可选自定义时间戳（方便单测稳定复现 {{time}}/{{date}}） */
  now?: Date;
}

export interface InspectedPresetEntry {
  identifier: string;
  name: string;
  role: PromptRole;
  marker: boolean;
  injectionPosition: number;
  injectionDepth: number;
  defaultEnabled: boolean;
  effectiveEnabled: boolean;
  isOverridden: boolean;
  autoMuted: boolean;
  contentPreview: string;
  resolvedContent: string;
  conflict?: PresetConflict;
}

export interface StPresetAssembleResult {
  messages: PromptMessage[];
  segments: PromptSegmentInfo[];
  sampling: ExtractedSampling;
  conflicts: PresetConflict[];
  autoMutedIdentifiers: string[];
  macroVarsResolved: Record<string, string>;
  injectedSlots: {
    worldStatic: boolean;
    persona: boolean;
    history: boolean;
    dynamicFeed: boolean;
  };
  usedEntriesCount: number;
  mutedCount: number;
}
