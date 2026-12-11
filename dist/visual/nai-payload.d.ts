export declare const NAI_MODEL_V45_FULL = "nai-diffusion-4-5-full";
export declare const NAI_MODEL_V45_CURATED = "nai-diffusion-4-5-curated";
export declare const NAI_MODEL_V5_FULL = "nai-diffusion-5-full";
export declare const NAI_MODEL_V5_MEDIUM = "nai-diffusion-5-full-medium";
export interface NaiConfig {
    endpoint: string;
    token: string;
    model: string;
    width: number;
    height: number;
    steps: number;
    scale: number;
    cfg_rescale: number;
    sampler: string;
    noise_schedule: string;
    ucPreset: number;
    qualityToggle: boolean;
    dynamic_thresholding: boolean;
    sm: boolean;
    sm_dyn: boolean;
    prefer_brownian: boolean;
    image_format: 'png' | 'webp';
    transparentBackground: boolean;
    artistPrefix: string;
    suffixPrompt: string;
    negativePrompt: string;
}
export declare const DEFAULT_NAI_CONFIG: NaiConfig;
export interface IllusCharacterPrompt {
    prompt: string;
    negative_prompt?: string;
    position?: string;
}
export interface IllusBlock {
    positive: string;
    negative_prompt?: string;
    characters?: IllusCharacterPrompt[];
    段: number;
    seed: number;
    caption?: string;
    mode?: string;
}
export declare function isNaiV5(model: string): boolean;
export declare function resolveGridCenter(position?: string): {
    x: number;
    y: number;
};
export declare function validateCardDrawSize(width: unknown, height: unknown): {
    width: number;
    height: number;
};
export declare function checkNaiFreeTierWarning(conf: NaiConfig): string;
export declare function extractIllusPlanNote(rawBody: string): string;
/**
 * 1:1 移植 `parse_illus`：容错解析模型交出的【插画】块（剥除 `<!--plan ...-->` 构图便签）。
 */
export declare function parseIllusBlock(rawBody: string, defaultSeed?: number): IllusBlock | null;
/**
 * 1:1 移植 `nai_payload`：完整兼容 NAI v4.5、NAI v5 Full（params_version: 4）与 v5 Full Medium（14 步蒸馏档）。
 */
export declare function buildNaiPayload(conf: NaiConfig, block: Pick<IllusBlock, 'positive' | 'negative_prompt' | 'characters' | 'seed'>, seedOverride?: number): Record<string, any>;
export declare function readNaiConfig(userNarramemRoot: string): Promise<NaiConfig>;
export declare function writeNaiConfig(userNarramemRoot: string, patch: Partial<NaiConfig>): Promise<NaiConfig>;
//# sourceMappingURL=nai-payload.d.ts.map