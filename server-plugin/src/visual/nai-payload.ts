import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../kernel/storage-adapter.js';

export const NAI_MODEL_V45_FULL = 'nai-diffusion-4-5-full';
export const NAI_MODEL_V45_CURATED = 'nai-diffusion-4-5-curated';
export const NAI_MODEL_V5_FULL = 'nai-diffusion-5-full';
export const NAI_MODEL_V5_MEDIUM = 'nai-diffusion-5-full-medium';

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

export const DEFAULT_NAI_CONFIG: NaiConfig = {
  endpoint: 'https://image.novelai.net/ai/generate-image',
  token: '',
  model: NAI_MODEL_V45_FULL,
  width: 832,
  height: 1216,
  steps: 28,
  scale: 6.5,
  cfg_rescale: 0.1,
  sampler: 'k_euler_ancestral',
  noise_schedule: 'karras',
  ucPreset: 0,
  qualityToggle: true,
  dynamic_thresholding: false,
  sm: false,
  sm_dyn: false,
  prefer_brownian: true,
  image_format: 'png',
  transparentBackground: false,
  artistPrefix: 'masterpiece, best quality, very aesthetic, absurdres',
  suffixPrompt: '',
  negativePrompt:
    'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, jpeg artifacts, signature, watermark, username, blurry',
};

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

const POSITION_MAP: Record<string, [number, number]> = {
  left: [0.25, 0.52],
  center: [0.5, 0.52],
  middle: [0.5, 0.52],
  right: [0.75, 0.52],
  'upper left': [0.25, 0.3],
  'upper center': [0.5, 0.3],
  'upper right': [0.75, 0.3],
  'lower left': [0.25, 0.72],
  'lower center': [0.5, 0.72],
  'lower right': [0.75, 0.72],
  左: [0.25, 0.52],
  中: [0.5, 0.52],
  中间: [0.5, 0.52],
  右: [0.75, 0.52],
  左上: [0.25, 0.3],
  中上: [0.5, 0.3],
  右上: [0.75, 0.3],
  左下: [0.25, 0.72],
  中下: [0.5, 0.72],
  右下: [0.75, 0.72],
};

export function isNaiV5(model: string): boolean {
  return String(model || '').toLowerCase().includes('diffusion-5');
}

export function resolveGridCenter(position?: string): { x: number; y: number } {
  const key = String(position || '').trim().toLowerCase();
  const hit = POSITION_MAP[key] || [0.5, 0.52];
  return { x: hit[0], y: hit[1] };
}

export function validateCardDrawSize(width: unknown, height: unknown): { width: number; height: number } {
  const w = Number.parseInt(String(width), 10);
  const h = Number.parseInt(String(height), 10);
  if (Number.isNaN(w) || Number.isNaN(h)) {
    throw new Error(`卡图尺寸必须为整数，收到 ${String(width)} × ${String(height)}`);
  }
  for (const v of [w, h]) {
    if (v < 256 || v > 2048 || v % 64 !== 0) {
      throw new Error(`卡图尺寸 ${w} × ${h} 不合法：每边须在 256~2048 之间且为 64 的倍数`);
    }
  }
  return { width: w, height: h };
}

export function checkNaiFreeTierWarning(conf: NaiConfig): string {
  const pixels = conf.width * conf.height;
  if (pixels > 1024 * 1024) {
    return `当前分辨率 ${conf.width}×${conf.height} 超过 1024×1024 免费档像素上限，可能消耗 Anlas`;
  }
  if (!isNaiV5(conf.model) && conf.steps > 28) {
    return `当前步数 ${conf.steps} 超过 28 步免费档上限，可能消耗 Anlas`;
  }
  return '';
}

function unquote(s: string): string {
  const t = String(s || '').trim();
  const m = /^"(.*)"$|^'(.*)'$/s.exec(t);
  return (m ? m[1] ?? m[2] ?? '' : t).trim();
}

export function extractIllusPlanNote(rawBody: string): string {
  const comments = String(rawBody || '').match(/<!--[\s\S]*?-->/g) || [];
  if (comments.length === 0) return '';
  const picked: Record<string, string> = {};
  for (const c of comments) {
    for (const rawLn of c.split(/\r?\n/)) {
      const t = rawLn.trim();
      if (!t || t.startsWith('<!--') || t.startsWith('-->')) continue;
      const i1 = t.indexOf(':');
      const i2 = t.indexOf('：');
      const sep = i1 >= 0 && i2 >= 0 ? Math.min(i1, i2) : Math.max(i1, i2);
      if (sep <= 0) continue;
      const k = t.slice(0, sep).trim().toLowerCase();
      const v = unquote(t.slice(sep + 1));
      if (v && ['moment', 'cast', 'layout', '画面', '场景'].includes(k) && !picked[k]) {
        picked[k] = v;
      }
    }
  }
  const parts = ['moment', '画面', '场景', 'cast', 'layout'].map((k) => picked[k]).filter(Boolean);
  return parts.join('｜').slice(0, 180);
}

/**
 * 1:1 移植 `parse_illus`：容错解析模型交出的【插画】块（剥除 `<!--plan ...-->` 构图便签）。
 */
export function parseIllusBlock(rawBody: string, defaultSeed?: number): IllusBlock | null {
  const planNote = extractIllusPlanNote(rawBody);
  const cleaned = String(rawBody || '').replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!cleaned) return null;

  const out: Record<string, any> = {};
  const chars: IllusCharacterPrompt[] = [];
  let curChar: IllusCharacterPrompt | null = null;
  let inChars = false;

  for (const rawLn of cleaned.split(/\r?\n/)) {
    if (!rawLn.trim()) continue;
    const indent = rawLn.length - rawLn.trimStart().length;
    let t = rawLn.trim();

    if (t.startsWith('- ')) {
      if (!inChars) continue;
      curChar = { prompt: '' };
      chars.push(curChar);
      t = t.slice(2).trim();
      if (!t) continue;
    }

    const i1 = t.indexOf(':');
    const i2 = t.indexOf('：');
    const sep = i1 >= 0 && i2 >= 0 ? Math.min(i1, i2) : Math.max(i1, i2);
    if (sep <= 0) continue;

    const k = t.slice(0, sep).trim();
    const v = unquote(t.slice(sep + 1));

    if (indent === 0 && !rawLn.trim().startsWith('- ')) {
      curChar = null;
      inChars = k === 'characters';
      if (inChars) continue;
      out[k] = v;
    } else if (curChar) {
      (curChar as any)[k] = v;
    }
  }

  const validChars = chars.filter((c) => c.prompt && c.prompt.trim());
  const positive = String(out.positive || '').trim();
  if (!positive) return null;

  const para = Math.max(1, Number.parseInt(String(out['段'] || '1'), 10) || 1);
  const seed =
    defaultSeed !== undefined
      ? defaultSeed
      : Math.floor(Math.random() * 4_294_967_295);

  return {
    positive,
    negative_prompt: String(out.negative_prompt || '').trim() || undefined,
    characters: validChars.length > 0 ? validChars : undefined,
    段: para,
    seed,
    caption: String(out['说明'] || out.caption || planNote || '').trim() || undefined,
    mode: String(out.mode || '').trim() || undefined,
  };
}

/**
 * 1:1 移植 `nai_payload`：完整兼容 NAI v4.5、NAI v5 Full（params_version: 4）与 v5 Full Medium（14 步蒸馏档）。
 */
export function buildNaiPayload(conf: NaiConfig, block: Pick<IllusBlock, 'positive' | 'negative_prompt' | 'characters' | 'seed'>, seedOverride?: number): Record<string, any> {
  const v5 = isNaiV5(conf.model);
  const transparent = v5 && Boolean(conf.transparentBackground);

  const positive = [
    conf.artistPrefix,
    block.positive,
    transparent ? 'transparent background' : '',
    conf.suffixPrompt,
  ]
    .map((x) => String(x || '').trim())
    .filter(Boolean)
    .join(', ');

  const negative = [conf.negativePrompt, block.negative_prompt]
    .map((x) => String(x || '').trim())
    .filter(Boolean)
    .join(', ');

  const chars = Array.isArray(block.characters) ? block.characters : [];
  const posChars = chars
    .filter((c) => c.prompt && c.prompt.trim())
    .map((c) => ({
      char_caption: c.prompt.trim(),
      centers: [resolveGridCenter(c.position)],
    }));

  const negChars = chars
    .filter((c) => c.negative_prompt && c.negative_prompt.trim())
    .map((c) => ({
      char_caption: c.negative_prompt!.trim(),
      centers: [resolveGridCenter(c.position)],
    }));

  const finalSeed =
    seedOverride !== undefined
      ? seedOverride
      : block.seed !== undefined
        ? block.seed
        : Math.floor(Math.random() * 4_294_967_295);

  const parameters: Record<string, any> = {
    params_version: 3,
    width: Math.floor(conf.width),
    height: Math.floor(conf.height),
    scale: conf.scale,
    sampler: conf.sampler,
    steps: Math.floor(conf.steps),
    n_samples: 1,
    ucPreset: conf.ucPreset,
    qualityToggle: conf.qualityToggle,
    dynamic_thresholding: conf.dynamic_thresholding,
    cfg_rescale: conf.cfg_rescale,
    noise_schedule: conf.noise_schedule,
    sm: conf.sm,
    sm_dyn: conf.sm_dyn,
    seed: finalSeed,
    image_format: conf.image_format,
    negative_prompt: negative,
    characterPrompts: [],
    v4_prompt: {
      caption: { base_caption: positive, char_captions: posChars },
      use_coords: posChars.length > 0,
      use_order: true,
    },
    v4_negative_prompt: {
      caption: { base_caption: negative, char_captions: negChars },
      legacy_uc: false,
    },
    prefer_brownian: conf.prefer_brownian,
    deliberate_euler_ancestral_bug: false,
  };

  if (v5) {
    delete parameters.sm;
    delete parameters.sm_dyn;
    delete parameters.ucPreset;
    delete parameters.qualityToggle;
    Object.assign(parameters, {
      params_version: 4,
      ucPresetId: 'none',
      qualityPresetId: 'none',
      skip_cfg_above_sigma: null,
      noise_schedule: 'karras',
      straight_alpha: true,
    });
    if (transparent) {
      parameters.tag_hint_transparent_background = true;
    }
    if (conf.model === NAI_MODEL_V5_MEDIUM) {
      Object.assign(parameters, {
        steps: 14,
        sampler: 'k_euler_ancestral',
        ucPresetId: 'heavy',
        tag_hint_uc_preset: 2,
      });
      delete parameters.cfg_rescale;
    }
  }

  return {
    action: 'generate',
    input: positive,
    model: conf.model,
    parameters,
  };
}

export async function readNaiConfig(userNarramemRoot: string): Promise<NaiConfig> {
  const saved = await readJsonSafe<Partial<NaiConfig>>(path.join(userNarramemRoot, 'nai.json'), {});
  return { ...DEFAULT_NAI_CONFIG, ...saved };
}

export async function writeNaiConfig(userNarramemRoot: string, patch: Partial<NaiConfig>): Promise<NaiConfig> {
  const prev = await readNaiConfig(userNarramemRoot);
  const next: NaiConfig = {
    ...prev,
    ...patch,
    // 空字符串不覆盖已有 token（前端脱敏回传）
    token: typeof patch.token === 'string' && patch.token.trim() ? patch.token.trim() : prev.token,
  };
  await writeJsonAtomic(path.join(userNarramemRoot, 'nai.json'), next);
  return next;
}
