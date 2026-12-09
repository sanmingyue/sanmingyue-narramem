import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { KeyedMutex } from '@narramem/shared';
import { readStSecretValue } from '../gateway/st-bridge.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { buildNaiPayload, type IllusBlock, type NaiConfig } from './nai-payload.js';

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

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ZIP_LOCAL_SIG = 0x04034b50;

/**
 * 零外部依赖 ZIP / 裸图提取器：
 * - 若为裸 PNG 或 WebP（RIFF）直接返回；
 * - 若为 NAI 标准 ZIP 回包，解析 Central Directory / Local File Header 并支持 method=0(store) 与 method=8(deflate) 提取首张图片。
 */
export function extractImageFromResponse(buf: Buffer): { buffer: Buffer; contentType: string } {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG)) {
    return { buffer: buf, contentType: 'image/png' };
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { buffer: buf, contentType: 'image/webp' };
  }

  // 解析 ZIP End of Central Directory (0x06054b50) 以避免 data descriptor (size=0) 坑
  let eocdOffset = -1;
  for (let i = Math.max(0, buf.length - 65557); i <= buf.length - 22; i++) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
    }
  }

  if (eocdOffset >= 0) {
    const cdSize = buf.readUInt32LE(eocdOffset + 12);
    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    let pos = cdOffset;
    const end = Math.min(buf.length, cdOffset + cdSize);

    while (pos + 46 <= end && buf.readUInt32LE(pos) === 0x02014b50) {
      const method = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const localHeaderOffset = buf.readUInt32LE(pos + 42);
      const fileName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').toLowerCase();

      if (fileName.endsWith('.png') || fileName.endsWith('.webp')) {
        if (localHeaderOffset + 30 <= buf.length && buf.readUInt32LE(localHeaderOffset) === ZIP_LOCAL_SIG) {
          const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
          const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
          const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
          const compressed = buf.subarray(dataStart, dataStart + compSize);
          const extracted = method === 0 ? compressed : method === 8 ? zlib.inflateRawSync(compressed) : null;
          if (extracted && extracted.length > 0) {
            return {
              buffer: Buffer.from(extracted),
              contentType: fileName.endsWith('.webp') ? 'image/webp' : 'image/png',
            };
          }
        }
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }
  }

  throw new Error(`生图回包既不是 PNG/WebP 也不是有效 ZIP（${buf.length} 字节）`);
}

function translateNaiError(status: number, bodyText: string): string {
  if (status === 401) return 'NAI Token 无效或已过期，请检查生图设置或 ST 原生 NovelAI 密钥';
  if (status === 402) return 'NAI 账号 Anlas 额度不足或当前参数超出免费档';
  if (status === 429) return 'NAI 请求过于频繁或同账号存在并发生成（429），请稍候重试';
  if (status >= 500) return `NAI 服务端暂时异常（HTTP ${status}），请稍候重试`;
  return `NAI 返回 HTTP ${status}：${bodyText.slice(0, 200)}`;
}

interface LruEntry {
  ts: number;
  buffer: Buffer;
  contentType: string;
  seed: number;
}

/**
 * 默认 NAI 生图后端：
 * - 同 Token 严格串行锁（防止 NAI 并发 429 拒单）；
 * - 内存 24 张 / 30 分钟 LRU 缓存（零图片字节落盘）；
 * - 可通过 `fetchImpl` 注入 Mock 进行单元测试。
 */
export class NaiImageBackend implements ImageBackendAdapter {
  readonly id = 'nai';
  private readonly tokenLock = new KeyedMutex();
  private readonly cache = new Map<string, LruEntry>();
  private readonly maxItems = 24;
  private readonly ttlMs = 30 * 60 * 1000;

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  private getCached(key: string): LruEntry | null {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.ts > this.ttlMs) {
      this.cache.delete(key);
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit;
  }

  private setCached(key: string, entry: LruEntry): void {
    this.cache.delete(key);
    this.cache.set(key, entry);
    while (this.cache.size > this.maxItems) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
      else break;
    }
  }

  async generate(req: ImageGenerateRequest): Promise<ImageGenerateResult> {
    const token = req.token.trim();
    if (!token) {
      throw new Error('未配置 NAI Token（可在叙忆生图设置填写，或直接在 SillyTavern 填写 NovelAI 密钥自动复用）');
    }

    const payload = buildNaiPayload(req.config, req.block, req.seedOverride);
    const seed = Number(payload.parameters.seed);
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
    const fullCacheKey = `${req.cacheKey}::${seed}::${payloadHash}`;

    if (req.useCache !== false) {
      const hit = this.getCached(fullCacheKey);
      if (hit) {
        return { buffer: hit.buffer, contentType: hit.contentType, seed: hit.seed, cached: true };
      }
    }

    const tokenKey = crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
    return this.tokenLock.runExclusive(tokenKey, async () => {
      if (req.useCache !== false) {
        const hitAgain = this.getCached(fullCacheKey);
        if (hitAgain) {
          return { buffer: hitAgain.buffer, contentType: hitAgain.contentType, seed: hitAgain.seed, cached: true };
        }
      }

      const res = await this.fetchImpl(req.config.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(translateNaiError(res.status, errText));
      }

      const rawBuf = Buffer.from(await res.arrayBuffer());
      const { buffer, contentType } = extractImageFromResponse(rawBuf);
      if (req.useCache !== false) {
        this.setCached(fullCacheKey, { ts: Date.now(), buffer, contentType, seed });
      }
      return { buffer, contentType, seed, cached: false };
    });
  }

  async queryQuota(endpoint: string, token: string): Promise<Record<string, unknown>> {
    const clean = token.trim();
    if (!clean) return { ok: false, message: '尚未填写 NAI Token' };
    const u = new URL(endpoint);
    const res = await this.fetchImpl(`${u.protocol}//${u.host}/user/subscription`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${clean}` },
    });
    if (!res.ok) {
      return { ok: false, message: translateNaiError(res.status, await res.text().catch(() => '')) };
    }
    const raw = (await res.json()) as Record<string, any>;
    const training = raw.trainingStepsLeft || {};
    const anlas = (Number(training.fixedTrainingStepsLeft) || 0) + (Number(training.purchasedTrainingSteps) || 0);
    const tierMap: Record<number, string> = { 0: 'Free', 1: 'Tablet', 2: 'Scroll', 3: 'Opus' };
    return {
      ok: true,
      tier: tierMap[Number(raw.tier)] || String(raw.tier ?? 'Unknown'),
      active: Boolean(raw.active),
      anlas,
      raw,
    };
  }
}

/**
 * 双密钥源解析：优先读叙忆自身 `nai.json` 中的 Token，若为空则自动无缝复用 ST 原生 `SECRET_KEYS.NOVEL`！
 */
export async function resolveEffectiveNaiToken(
  conf: NaiConfig,
  userDirs?: StUserDirectories,
  stRoot = process.cwd(),
): Promise<{ token: string; source: 'narramem' | 'st-novel' | 'none' }> {
  if (conf.token && conf.token.trim()) {
    return { token: conf.token.trim(), source: 'narramem' };
  }
  if (userDirs) {
    const stNovel = await readStSecretValue(userDirs, 'novel', undefined, stRoot);
    if (stNovel && stNovel.trim()) {
      return { token: stNovel.trim(), source: 'st-novel' };
    }
  }
  return { token: '', source: 'none' };
}
