import type { StUserDirectories } from '../kernel/paths.js';
import { type IllusBlock, type NaiConfig } from './nai-payload.js';
export interface ImageGenerateRequest {
    cacheKey: string;
    config: NaiConfig;
    token: string;
    block: Pick<IllusBlock, 'positive' | 'negative_prompt' | 'characters' | 'seed'>;
    seedOverride?: number;
    useCache?: boolean;
}
export interface ImageGenerateResult {
    buffer: Buffer;
    contentType: string;
    seed: number;
    cached: boolean;
}
export interface ImageBackendAdapter {
    readonly id: string;
    generate(req: ImageGenerateRequest): Promise<ImageGenerateResult>;
    queryQuota?(endpoint: string, token: string): Promise<Record<string, unknown>>;
}
/**
 * 零外部依赖 ZIP / 裸图提取器：
 * - 若为裸 PNG 或 WebP（RIFF）直接返回；
 * - 若为 NAI 标准 ZIP 回包，解析 Central Directory / Local File Header 并支持 method=0(store) 与 method=8(deflate) 提取首张图片。
 */
export declare function extractImageFromResponse(buf: Buffer): {
    buffer: Buffer;
    contentType: string;
};
/**
 * 默认 NAI 生图后端：
 * - 同 Token 严格串行锁（防止 NAI 并发 429 拒单）；
 * - 内存 24 张 / 30 分钟 LRU 缓存（零图片字节落盘）；
 * - 可通过 `fetchImpl` 注入 Mock 进行单元测试。
 */
export declare class NaiImageBackend implements ImageBackendAdapter {
    private readonly fetchImpl;
    readonly id = "nai";
    private readonly tokenLock;
    private readonly cache;
    private readonly maxItems;
    private readonly ttlMs;
    constructor(fetchImpl?: typeof fetch);
    private getCached;
    private setCached;
    generate(req: ImageGenerateRequest): Promise<ImageGenerateResult>;
    queryQuota(endpoint: string, token: string): Promise<Record<string, unknown>>;
}
/**
 * 双密钥源解析：优先读叙忆自身 `nai.json` 中的 Token，若为空则自动无缝复用 ST 原生 `SECRET_KEYS.NOVEL`！
 */
export declare function resolveEffectiveNaiToken(conf: NaiConfig, userDirs?: StUserDirectories, stRoot?: string): Promise<{
    token: string;
    source: 'narramem' | 'st-novel' | 'none';
}>;
//# sourceMappingURL=image-gateway.d.ts.map