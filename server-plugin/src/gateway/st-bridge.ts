import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AGENT_IDS, FOLLOW_STATE_AGENTS, type AgentId } from '@narramem/shared';
import type { StUserDirectories } from '../kernel/paths.js';
import { readJsonSafe, writeJsonAtomic } from '../kernel/storage-adapter.js';
import type {
  AgentSlotBinding,
  AgentTarget,
  CacheBudgetReport,
  ChatMessage,
  CustomEndpointConfig,
  EngineConfigFile,
  ResolvedSlotSummary,
  StCurrentSummary,
  StReverseProxySummary,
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

export function maskSecretTail(key: string): string {
  const s = String(key || '').trim();
  if (!s) return '';
  return s.length <= 4 ? '****' : s.slice(-4);
}

/** 归一化单个自定义出处的全部有效密钥列表（兼容旧单 key 字段 apiKey 与新多 key 字段 apiKeys） */
export function getEndpointKeys(ep: Pick<CustomEndpointConfig, 'apiKey' | 'apiKeys'>): string[] {
  const list: string[] = [];
  if (Array.isArray(ep.apiKeys)) {
    for (const k of ep.apiKeys) {
      const clean = String(k || '').trim();
      if (clean && !list.includes(clean)) list.push(clean);
    }
  }
  const single = String(ep.apiKey || '').trim();
  if (single && !list.includes(single)) list.unshift(single);
  return list;
}

/** 每个自定义出处的进程内轮询指针，让并发分片自动错开使用不同密钥，防单 Key 429 */
const endpointKeyCursor = new Map<string, number>();

export function pickEndpointKey(ep: CustomEndpointConfig): string {
  const keys = getEndpointKeys(ep);
  if (keys.length === 0) return '';
  if (keys.length === 1) return keys[0]!;
  const cur = endpointKeyCursor.get(ep.name) || 0;
  endpointKeyCursor.set(ep.name, (cur + 1) % keys.length);
  return keys[cur % keys.length]!;
}

export function resetEndpointKeyCursors(): void {
  endpointKeyCursor.clear();
}

export async function listStReverseProxies(userDirs?: StUserDirectories): Promise<StReverseProxySummary[]> {
  const settings = await readStSettings(userDirs);
  const raw = settings?.oai_settings?.proxies;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, any> => Boolean(p && typeof p === 'object' && p.name && p.url))
    .map((p) => ({
      name: String(p.name).trim(),
      url: String(p.url).trim(),
    }));
}

export async function readStCurrentSummary(
  userDirs?: StUserDirectories,
  stRoot = process.cwd(),
): Promise<StCurrentSummary> {
  const settings = await readStSettings(userDirs);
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
  const model = String(oai[modelField] || oai.custom_model || oai.openai_model || '');
  const apiKey = await readStSecretValue(userDirs, source, undefined, stRoot);
  return {
    source,
    baseUrl,
    model,
    hasKey: Boolean(apiKey),
    isLocal: isLocalBaseUrl(baseUrl),
  };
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
  const raw = await readJsonSafe<EngineConfigFile>(path.join(userNarramemRoot, 'engines.json'), {
    slots: {},
    endpoints: [],
  });
  const scribeLimit = Number(raw?.concurrency?.scribe);
  return {
    slots: raw?.slots && typeof raw.slots === 'object' ? raw.slots : {},
    endpoints: Array.isArray(raw?.endpoints) ? raw.endpoints : [],
    concurrency: {
      scribe: Number.isFinite(scribeLimit) ? Math.max(1, Math.min(8, Math.floor(scribeLimit))) : 4,
    },
  };
}

export async function writeEngineConfig(userNarramemRoot: string, cfg: EngineConfigFile): Promise<void> {
  await writeJsonAtomic(path.join(userNarramemRoot, 'engines.json'), cfg);
}

/**
 * 解析显式目标（用于「测试连通」或选模前「拉取模型列表」，无需先落盘保存槽位）。
 */
export async function resolveExplicitTarget(
  spec: {
    mode: 'st-current' | 'st-profile' | 'custom-endpoint' | 'raw';
    profileId?: string;
    endpointName?: string;
    model?: string;
    reasoningEffort?: string;
    baseUrl?: string;
    apiKey?: string;
  },
  userDirs?: StUserDirectories,
  userNarramemRoot?: string,
  stRoot = process.cwd(),
  agentId: AgentId = 'writer',
): Promise<AgentTarget> {
  if (spec.mode === 'raw') {
    const baseUrl = String(spec.baseUrl || '').trim().replace(/\/+$/, '');
    const source = isAnthropicEndpoint('custom', baseUrl) ? 'claude' : 'custom';
    return {
      agentId,
      source,
      baseUrl,
      apiKey: String(spec.apiKey || '').trim(),
      model: String(spec.model || '').trim(),
      reasoningEffort: spec.reasoningEffort,
      isAnthropic: isAnthropicEndpoint(source, baseUrl),
      isLocal: isLocalBaseUrl(baseUrl),
    };
  }

  const cfg = userNarramemRoot
    ? await readEngineConfig(userNarramemRoot)
    : ({ slots: {}, endpoints: [] } satisfies EngineConfigFile);

  if (spec.mode === 'custom-endpoint' && spec.endpointName) {
    const ep = cfg.endpoints.find((e) => e.name === spec.endpointName);
    if (ep) {
      const baseUrl = ep.baseUrl.replace(/\/+$/, '');
      const source = isAnthropicEndpoint('custom', baseUrl) ? 'claude' : 'custom';
      return {
        agentId,
        source,
        baseUrl,
        apiKey: pickEndpointKey(ep),
        model: spec.model || ep.defaultModel || '',
        reasoningEffort: spec.reasoningEffort,
        isAnthropic: isAnthropicEndpoint(source, baseUrl),
        isLocal: isLocalBaseUrl(baseUrl),
      };
    }
  }

  const settings = await readStSettings(userDirs);
  const profiles = await listStConnectionProfiles(userDirs);
  const proxies = await listStReverseProxies(userDirs);
  if (spec.mode === 'st-profile' && spec.profileId) {
    const prof = profiles.find((p) => p.id === spec.profileId);
    if (prof) {
      const source = prof.api || 'custom';
      const proxyHit = prof.proxy && prof.proxy !== 'None' ? proxies.find((x) => x.name === prof.proxy) : undefined;
      const baseUrl = (prof.apiUrl || proxyHit?.url || SOURCE_TO_BASE_URL[source] || '').replace(/\/+$/, '');
      const apiKey = await readStSecretValue(userDirs, source, prof.secretId, stRoot);
      return {
        agentId,
        source,
        baseUrl,
        apiKey,
        model: spec.model || prof.model,
        profileId: prof.id,
        profileName: prof.name,
        reasoningEffort: spec.reasoningEffort,
        isAnthropic: isAnthropicEndpoint(source, baseUrl),
        isLocal: isLocalBaseUrl(baseUrl),
      };
    }
  }

  // 默认回退：ST 当前活跃 OAI 渠道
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
  const model = spec.model || String(oai[modelField] || oai.custom_model || oai.openai_model || '');
  const apiKey = await readStSecretValue(userDirs, source, undefined, stRoot);

  return {
    agentId,
    source,
    baseUrl,
    apiKey,
    model,
    reasoningEffort: spec.reasoningEffort || (oai.reasoning_effort ? String(oai.reasoning_effort) : undefined),
    isAnthropic: isAnthropicEndpoint(source, baseUrl),
    isLocal: isLocalBaseUrl(baseUrl),
  };
}

/**
 * 解析指定 Agent 槽位的真实执行目标（支持 14 槽位、`FOLLOW_STATE_AGENTS` 继承、多 Key 轮询与 ST 原生渠道回退）。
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

  let binding: AgentSlotBinding | undefined = cfg.slots[agentId];
  if (!binding && FOLLOW_STATE_AGENTS.has(agentId)) {
    binding = cfg.slots.state;
  }
  if (!binding && agentId !== 'writer') {
    binding = cfg.slots.writer;
  }

  return resolveExplicitTarget(
    {
      mode: binding?.mode || 'st-current',
      profileId: binding?.profileId,
      endpointName: binding?.endpointName,
      model: binding?.model,
      reasoningEffort: binding?.reasoningEffort,
    },
    userDirs,
    userNarramemRoot,
    stRoot,
    agentId,
  );
}

/**
 * 一次性计算全部 14 槽位的脱敏生效摘要（供前端设置页直观展示每格走哪个出处、是否继承自叙忆/正文）。
 */
export async function resolveAllSlotSummaries(
  userDirs?: StUserDirectories,
  userNarramemRoot?: string,
  stRoot = process.cwd(),
): Promise<Record<AgentId, ResolvedSlotSummary>> {
  const cfg = userNarramemRoot
    ? await readEngineConfig(userNarramemRoot)
    : ({ slots: {}, endpoints: [] } satisfies EngineConfigFile);
  const profiles = await listStConnectionProfiles(userDirs);
  const stCurrent = await readStCurrentSummary(userDirs, stRoot);
  const out = {} as Record<AgentId, ResolvedSlotSummary>;

  for (const agentId of AGENT_IDS) {
    const explicit = cfg.slots[agentId];
    let effective = explicit;
    let inheritedFrom: 'state' | 'writer' | null = null;
    if (!effective && FOLLOW_STATE_AGENTS.has(agentId) && cfg.slots.state) {
      effective = cfg.slots.state;
      inheritedFrom = 'state';
    }
    if (!effective && agentId !== 'writer' && cfg.slots.writer) {
      effective = cfg.slots.writer;
      inheritedFrom = 'writer';
    }

    const mode = effective?.mode || 'st-current';
    let sourceLabel = '酒馆当前连接';
    let baseUrl = stCurrent.baseUrl;
    let model = effective?.model || stCurrent.model;
    let hasKey = stCurrent.hasKey;
    let isLocal = stCurrent.isLocal;
    let profileName: string | undefined;

    if (mode === 'custom-endpoint' && effective?.endpointName) {
      const ep = cfg.endpoints.find((e) => e.name === effective!.endpointName);
      if (ep) {
        sourceLabel = `自定义：${ep.name}`;
        baseUrl = ep.baseUrl.replace(/\/+$/, '');
        model = effective.model || ep.defaultModel || '';
        hasKey = getEndpointKeys(ep).length > 0;
        isLocal = isLocalBaseUrl(baseUrl);
      } else {
        sourceLabel = `已删除出处（${effective.endpointName}）`;
        baseUrl = '';
        hasKey = false;
      }
    } else if (mode === 'st-profile' && effective?.profileId) {
      const prof = profiles.find((p) => p.id === effective!.profileId);
      if (prof) {
        profileName = prof.name;
        sourceLabel = `酒馆配置：${prof.name}`;
        baseUrl = (prof.apiUrl || SOURCE_TO_BASE_URL[prof.api || 'custom'] || '').replace(/\/+$/, '');
        model = effective.model || prof.model;
        hasKey = Boolean(await readStSecretValue(userDirs, prof.api || 'custom', prof.secretId, stRoot));
        isLocal = isLocalBaseUrl(baseUrl);
      } else {
        sourceLabel = '酒馆配置已移除（回退当前连接）';
      }
    } else {
      sourceLabel = stCurrent.source ? `酒馆当前（${stCurrent.source}）` : '酒馆当前连接';
    }

    out[agentId] = {
      agentId,
      isExplicit: Boolean(explicit),
      inheritedFrom,
      mode,
      sourceLabel,
      endpointName: effective?.endpointName,
      profileId: effective?.profileId,
      profileName,
      model,
      baseUrl,
      reasoningEffort: effective?.reasoningEffort || 'auto',
      hasKey,
      isLocal,
    };
  }
  return out;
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
