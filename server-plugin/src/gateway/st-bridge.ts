import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FOLLOW_STATE_AGENTS, type AgentId } from '@narramem/shared';
import type { StUserDirectories } from '../kernel/paths.js';
import { readJsonSafe, writeJsonAtomic } from '../kernel/storage-adapter.js';
import type {
  AgentTarget,
  CacheBudgetReport,
  ChatMessage,
  EngineConfigFile,
  TokenCountResult,
} from './types.js';

const SOURCE_TO_BASE_URL: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  claude: 'https://api.anthropic.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com/v1',
  xai: 'https://api.x.ai/v1',
  groq: 'https://api.groq.com/openai/v1',
  mistralai: 'https://api.mistral.ai/v1',
  moonshot: 'https://api.moonshot.ai/v1',
  siliconflow: 'https://api.siliconflow.cn/v1',
  fireworks: 'https://api.fireworks.ai/inference/v1',
  makersuite: 'https://generativelanguage.googleapis.com/v1beta/openai',
};

const SOURCE_TO_SECRET_KEY: Record<string, string> = {
  openai: 'api_key_openai',
  claude: 'api_key_claude',
  openrouter: 'api_key_openrouter',
  deepseek: 'api_key_deepseek',
  xai: 'api_key_xai',
  groq: 'api_key_groq',
  mistralai: 'api_key_mistralai',
  moonshot: 'api_key_moonshot',
  siliconflow: 'api_key_siliconflow',
  fireworks: 'api_key_fireworks',
  makersuite: 'api_key_makersuite',
  custom: 'api_key_custom',
  novel: 'api_key_novel',
};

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

let cachedSecretsMod: any = null;
let cachedTokenizersMod: any = null;

async function loadStModule(stRoot: string, relPath: string): Promise<any | null> {
  try {
    const abs = path.join(stRoot, relPath);
    return await import(pathToFileURL(abs).href);
  } catch {
    return null;
  }
}

export async function getStSecretsModule(stRoot = process.cwd()): Promise<any | null> {
  if (!cachedSecretsMod) {
    cachedSecretsMod = await loadStModule(stRoot, path.join('src', 'endpoints', 'secrets.js'));
  }
  return cachedSecretsMod;
}

export async function getStTokenizersModule(stRoot = process.cwd()): Promise<any | null> {
  if (!cachedTokenizersMod) {
    cachedTokenizersMod = await loadStModule(stRoot, path.join('src', 'endpoints', 'tokenizers.js'));
  }
  return cachedTokenizersMod;
}

export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    const h = u.hostname.toLowerCase();
    return (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    );
  } catch {
    return false;
  }
}

export function isAnthropicEndpoint(source: string, baseUrl: string): boolean {
  return source === 'claude' || baseUrl.toLowerCase().includes('api.anthropic.com');
}

export function maskSecret(key: string): string {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}***${s.slice(-4)}`;
}

/**
 * 读取 ST 用户 settings.json（只读安全解析）。
 */
export async function readStSettings(userDirs?: StUserDirectories): Promise<Record<string, any>> {
  if (!userDirs?.root) return {};
  return readJsonSafe<Record<string, any>>(path.join(userDirs.root, 'settings.json'), {});
}

/**
 * 列出用户在 SillyTavern 中配好的所有 Connection Profiles（脱敏，不含明文 Key）。
 */
export async function listStConnectionProfiles(userDirs?: StUserDirectories): Promise<StProfileSummary[]> {
  const settings = await readStSettings(userDirs);
  const profiles = settings?.extension_settings?.connectionManager?.profiles;
  if (!Array.isArray(profiles)) return [];
  return profiles
    .filter((p): p is Record<string, any> => Boolean(p && typeof p === 'object' && p.id))
    .map((p) => ({
      id: String(p.id),
      name: String(p.name || p.id),
      mode: String(p.mode || 'cc'),
      api: String(p.api || 'custom'),
      model: String(p.model || ''),
      apiUrl: String(p['api-url'] || ''),
      secretId: p['secret-id'] ? String(p['secret-id']) : undefined,
      proxy: p.proxy ? String(p.proxy) : undefined,
    }));
}

/**
 * 后端安全读取 ST secrets.json 里的真实明文 Key（同进程直调 ST secrets.js，绝不外泄给前端）。
 */
export async function readStSecretValue(
  userDirs: StUserDirectories | undefined,
  source: string,
  secretId?: string,
  stRoot = process.cwd(),
): Promise<string> {
  if (!userDirs) return '';
  const secretKey = SOURCE_TO_SECRET_KEY[source] || SOURCE_TO_SECRET_KEY.custom!;
  const mod = await getStSecretsModule(stRoot);
  if (mod && typeof mod.readSecret === 'function') {
    try {
      const val = mod.readSecret(userDirs, secretKey, secretId);
      if (typeof val === 'string') return val;
    } catch {
      // fall through to direct file read
    }
  }
  // 离线单测或非 ST 进程回退读取
  const raw = await readJsonSafe<Record<string, any>>(path.join(userDirs.root, 'secrets.json'), {});
  const entry = raw[secretKey];
  if (typeof entry === 'string') return entry;
  if (Array.isArray(entry)) {
    const matched = secretId
      ? entry.find((x) => x && x.id === secretId)
      : entry.find((x) => x && x.active) || entry[0];
    return typeof matched?.value === 'string' ? matched.value : '';
  }
  return '';
}

/**
 * 在叙忆新前端中直接写入/新增 SillyTavern 原生 Secret（写回 ST secrets.json，切回旧酒馆照常生效）。
 */
export async function writeStSecretValue(
  userDirs: StUserDirectories,
  source: string,
  value: string,
  label = 'Narramem',
  stRoot = process.cwd(),
): Promise<{ id: string; label: string; masked: string }> {
  const secretKey = SOURCE_TO_SECRET_KEY[source] || SOURCE_TO_SECRET_KEY.custom!;
  const mod = await getStSecretsModule(stRoot);
  if (mod && typeof mod.writeSecret === 'function') {
    const id = mod.writeSecret(userDirs, secretKey, value, label);
    return { id: String(id || 'default'), label, masked: maskSecret(value) };
  }
  // 回退写入标准 ST 数组格式
  const secretsPath = path.join(userDirs.root, 'secrets.json');
  const raw = await readJsonSafe<Record<string, any>>(secretsPath, {});
  const arr = Array.isArray(raw[secretKey]) ? raw[secretKey] : [];
  for (const item of arr) {
    if (item && typeof item === 'object') item.active = false;
  }
  const id = `nm_${Date.now().toString(36)}`;
  arr.push({ id, value, label, active: true });
  raw[secretKey] = arr;
  await writeJsonAtomic(secretsPath, raw);
  return { id, label, masked: maskSecret(value) };
}

export async function readEngineConfig(userNarramemRoot: string): Promise<EngineConfigFile> {
  return readJsonSafe<EngineConfigFile>(path.join(userNarramemRoot, 'engines.json'), {
    slots: {},
    endpoints: [],
  });
}

export async function writeEngineConfig(userNarramemRoot: string, cfg: EngineConfigFile): Promise<void> {
  await writeJsonAtomic(path.join(userNarramemRoot, 'engines.json'), cfg);
}

/**
 * 解析指定 Agent 槽位的真实执行目标（支持 13+1 槽位、`FOLLOW_STATE_AGENTS` 继承与 ST 原生渠道回退）。
 */
export async function resolveAgentTarget(
  agentId: AgentId,
  userDirs?: StUserDirectories,
  userNarramemRoot?: string,
  stRoot = process.cwd(),
): Promise<AgentTarget> {
  const cfg = userNarramemRoot
    ? await readEngineConfig(userNarramemRoot)
    : ({ slots: {}, endpoints: [] } satisfies EngineConfigFile);

  let binding = cfg.slots[agentId];
  if (!binding && FOLLOW_STATE_AGENTS.has(agentId)) {
    binding = cfg.slots.state;
  }
  if (!binding && agentId !== 'writer') {
    binding = cfg.slots.writer;
  }

  // 模式 1：叙忆自定义独立出处
  if (binding?.mode === 'custom-endpoint' && binding.endpointName) {
    const ep = cfg.endpoints.find((e) => e.name === binding!.endpointName);
    if (ep) {
      const baseUrl = ep.baseUrl.replace(/\/+$/, '');
      const source = isAnthropicEndpoint('custom', baseUrl) ? 'claude' : 'custom';
      return {
        agentId,
        source,
        baseUrl,
        apiKey: ep.apiKey,
        model: binding.model || ep.defaultModel || '',
        reasoningEffort: binding.reasoningEffort,
        isAnthropic: isAnthropicEndpoint(source, baseUrl),
        isLocal: isLocalBaseUrl(baseUrl),
      };
    }
  }

  // 模式 2：绑定 ST Connection Profile
  const settings = await readStSettings(userDirs);
  const profiles = await listStConnectionProfiles(userDirs);
  if (binding?.mode === 'st-profile' && binding.profileId) {
    const prof = profiles.find((p) => p.id === binding!.profileId);
    if (prof) {
      const source = prof.api || 'custom';
      const baseUrl = (prof.apiUrl || SOURCE_TO_BASE_URL[source] || '').replace(/\/+$/, '');
      const apiKey = await readStSecretValue(userDirs, source, prof.secretId, stRoot);
      return {
        agentId,
        source,
        baseUrl,
        apiKey,
        model: binding.model || prof.model,
        profileId: prof.id,
        profileName: prof.name,
        reasoningEffort: binding.reasoningEffort,
        isAnthropic: isAnthropicEndpoint(source, baseUrl),
        isLocal: isLocalBaseUrl(baseUrl),
      };
    }
  }

  // 模式 3（默认兜底）：直接复用 ST 当前活跃 OAI 渠道配置
  const oai = settings?.oai_settings || {};
  const source = String(oai.chat_completion_source || 'custom');
  const rawUrl =
    source === 'custom'
      ? String(oai.custom_url || oai.reverse_proxy || '')
      : String(oai.reverse_proxy || SOURCE_TO_BASE_URL[source] || '');
  const baseUrl = rawUrl.replace(/\/+$/, '');
  const modelKeyMap: Record<string, string> = {
    openai: 'openai_model',
    claude: 'claude_model',
    openrouter: 'openrouter_model',
    deepseek: 'deepseek_model',
    makersuite: 'google_model',
    custom: 'custom_model',
  };
  const modelField = modelKeyMap[source] || `${source}_model`;
  const model = binding?.model || String(oai[modelField] || oai.custom_model || oai.openai_model || '');
  const apiKey = await readStSecretValue(userDirs, source, undefined, stRoot);

  return {
    agentId,
    source,
    baseUrl,
    apiKey,
    model,
    reasoningEffort: binding?.reasoningEffort || (oai.reasoning_effort ? String(oai.reasoning_effort) : undefined),
    isAnthropic: isAnthropicEndpoint(source, baseUrl),
    isLocal: isLocalBaseUrl(baseUrl),
  };
}

// ============================================================================
// 原生分词器桥接（同进程直导 ST tokenizers.js，离线环境优雅降级）
// ============================================================================

const BYTES_PER_TOKEN = 3.35;

function guesstimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(Buffer.byteLength(text, 'utf8') / BYTES_PER_TOKEN);
}

export async function countTextTokens(
  text: string,
  model = 'gpt-4o',
  stRoot = process.cwd(),
): Promise<TokenCountResult> {
  const mod = await getStTokenizersModule(stRoot);
  if (mod && typeof mod.getTokenizerModel === 'function' && typeof mod.getTiktokenTokenizer === 'function') {
    try {
      const tokModel = String(mod.getTokenizerModel(model) || 'gpt-4o');
      const tik = mod.getTiktokenTokenizer(tokModel);
      if (tik && typeof tik.encode === 'function') {
        const ids = tik.encode(text || '');
        return { count: ids.length, tokenizer: `st-tiktoken:${tokModel}`, estimated: false };
      }
    } catch {
      // 某些模型需在线下载分词文件，失败时安全退回估算
    }
  }
  return { count: guesstimateTokens(text), tokenizer: 'utf8-guesstimate', estimated: true };
}

export async function countMessagesTokens(
  messages: ChatMessage[],
  model = 'gpt-4o',
  stRoot = process.cwd(),
): Promise<TokenCountResult> {
  let total = 0;
  let tokenizer = 'utf8-guesstimate';
  let estimated = true;
  for (const m of messages) {
    const r = await countTextTokens(m.content || '', model, stRoot);
    total += r.count + 4; // 每条消息角色与分隔开销
    tokenizer = r.tokenizer;
    estimated = r.estimated;
  }
  return { count: total + 2, tokenizer, estimated };
}

export async function measurePromptCacheBudget(
  prefixMsgs: ChatMessage[],
  historyMsgs: ChatMessage[],
  dynamicMsgs: ChatMessage[],
  ruleMsgs: ChatMessage[],
  model = 'gpt-4o',
  stRoot = process.cwd(),
): Promise<CacheBudgetReport> {
  const [p, h, d, r] = await Promise.all([
    countMessagesTokens(prefixMsgs, model, stRoot),
    countMessagesTokens(historyMsgs, model, stRoot),
    countMessagesTokens(dynamicMsgs, model, stRoot),
    countMessagesTokens(ruleMsgs, model, stRoot),
  ]);
  const total = p.count + h.count + d.count + r.count;
  return {
    prefix: p.count,
    history: h.count,
    dynamic: d.count,
    rules: r.count,
    total,
    cacheRatio: total > 0 ? Number((p.count / total).toFixed(3)) : 0,
    tokenizer: p.tokenizer,
    estimated: p.estimated,
  };
}
