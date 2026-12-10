<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { apiRequest } from '../api/client';
import NmIcon from './NmIcon.vue';
import NmAlert from './ui/NmAlert.vue';
import NmModal from './ui/NmModal.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';

interface StCurrentInfo {
  source: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  isLocal: boolean;
}

interface StProfileItem {
  id: string;
  name: string;
  mode: string;
  api: string;
  model: string;
  apiUrl: string;
  secretId?: string;
  proxy?: string;
}

interface EndpointItem {
  name: string;
  baseUrl: string;
  defaultModel: string;
  hasKey: boolean;
  keyCount: number;
  maskedKey: string;
  keyTails: string[];
}

interface ResolvedSlotItem {
  agentId: string;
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

interface EnginesPayload {
  stCurrent?: StCurrentInfo;
  stProfiles: StProfileItem[];
  endpoints: EndpointItem[];
  slots: Record<string, any>;
  resolvedSlots: Record<string, ResolvedSlotItem>;
  followStateAgents: string[];
  concurrency?: { scribe?: number };
}

const emit = defineEmits<{
  (e: 'updated', data: EnginesPayload): void;
  (e: 'toast', payload: { text: string; tone?: 'info' | 'success' | 'warning' }): void;
}>();

const activeTab = ref<'slots' | 'endpoints'>('slots');
const loading = ref(false);
const data = ref<EnginesPayload | null>(null);
const scribeConcurrency = ref(4);

const SLOT_META: Record<string, { label: string; desc: string; group: 'core' | 'bg' | 'tool' }> = {
  writer: { label: '正文写手', desc: '核心剧情与对话正文产出（建议配文笔最好的主力模型）', group: 'core' },
  state: { label: '叙忆后台', desc: '每轮并发记账：场景、时间线、变量与角色档案（中低价快模型即可）', group: 'core' },
  illus: { label: '插画导演', desc: '提炼画面构图与英文提示词供 NAI 出图；未单配时跟随叙忆', group: 'core' },
  write_card: { label: '写卡工坊', desc: '伪 IDE Agent 模式与按次模式写卡专用', group: 'core' },
  lens: { label: '慢镜头 / 换视角', desc: '停在这儿、挑句特写与角色视角补写', group: 'bg' },
  design: { label: '外观设计师', desc: '维护在场角色服饰与外貌状态；未单配时跟随叙忆', group: 'bg' },
  persona: { label: '人设补全', desc: '高频配角自动补全完整人物档案；未单配时跟随叙忆', group: 'bg' },
  compact: { label: '时间线压缩', desc: '长局时间线阶段压缩归档；未单配时跟随叙忆', group: 'bg' },
  tidy: { label: '定期整理', desc: '每 10 轮核查归并重复记录；未单配时跟随叙忆', group: 'bg' },
  dream: { label: '用户画像', desc: '提炼并维护长期玩家表达风格画像；未单配时跟随叙忆', group: 'bg' },
  advance: { label: '场外推进', desc: '离场角色后台推演；未单配时跟随叙忆', group: 'bg' },
  offwriter: { label: '场外写手', desc: '镜头外角色的独立正文支线', group: 'bg' },
  cardbg: { label: '卡后台任务', desc: '角色卡自定义脚本发起的后台查询；未单配时跟随叙忆', group: 'tool' },
  ask: { label: '快速问答', desc: '角色卡面板触发的轻交互问答', group: 'tool' },
};

const CORE_SLOTS = ['writer', 'state', 'illus', 'write_card'];
const BG_SLOTS = ['lens', 'design', 'persona', 'compact', 'tidy', 'dream', 'advance', 'offwriter'];
const TOOL_SLOTS = ['cardbg', 'ask'];

const EFFORT_OPTIONS = [
  { id: 'auto', label: '自动' },
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' },
];

const QUICK_PROVIDERS = [
  { label: 'DeepSeek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'Gemini 官方', name: 'Gemini官方', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
  { label: 'OpenRouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: '' },
  { label: 'Claude 官方', name: 'Claude官方', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6' },
  { label: 'OpenAI', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
];

const FAMILY_WORDS = [
  'claude', 'gemini', 'gemma', 'deepseek', 'glm', 'grok',
  'gpt', 'o1', 'o3', 'o4', 'qwen', 'llama', 'mistral', 'kimi', 'doubao', 'minimax',
];

function modelFamily(id: string): string {
  const s = String(id || '').toLowerCase();
  for (const w of FAMILY_WORDS) if (s.includes(w)) return w.toUpperCase();
  return '其他';
}

// ---------- 测速结果状态 ----------
const testStatus = ref<Record<string, { busy?: boolean; ok?: boolean; text?: string }>>({});

// ---------- 槽位选模弹窗状态 ----------
const pickerOpen = ref(false);
const pickerSlotId = ref('writer');
const pickerSourceKey = ref('st-current'); // 'st-current' | 'profile:<id>' | 'endpoint:<name>'
const pickerModel = ref('');
const pickerEffort = ref('auto');
const pickerSearch = ref('');
const pickerLoadingModels = ref(false);
const pickerModelError = ref('');
const modelCache = ref<Record<string, Array<{ id: string; name: string }>>>({});

// ---------- 批量套用弹窗状态 ----------
const batchOpen = ref(false);
const batchSourceKey = ref('st-current');
const batchModel = ref('');
const batchEffort = ref('low');

// ---------- 新增 / 编辑自定义出处状态 ----------
const newEpName = ref('');
const newEpUrl = ref('');
const newEpKey = ref('');
const newEpModel = ref('');

const keyModalOpen = ref(false);
const keyModalEpName = ref('');
const keyBatchInput = ref('');

const editEpModalOpen = ref(false);
const editEpOrigName = ref('');
const editEpNewName = ref('');
const editEpUrl = ref('');
const editEpModel = ref('');

const stProfiles = computed(() => data.value?.stProfiles || []);
const endpoints = computed(() => data.value?.endpoints || []);
const resolvedSlots = computed(() => data.value?.resolvedSlots || {});
const followStateSet = computed(() => new Set(data.value?.followStateAgents || []));

const bgExplicitCount = computed(() => BG_SLOTS.filter((id) => resolvedSlots.value[id]?.isExplicit).length);
const toolExplicitCount = computed(() => TOOL_SLOTS.filter((id) => resolvedSlots.value[id]?.isExplicit).length);

const keyModalEp = computed(() => endpoints.value.find((e) => e.name === keyModalEpName.value) || null);

const sourceOptions = computed(() => {
  const list: Array<{ key: string; label: string; sub: string; mode: 'st-current' | 'st-profile' | 'custom-endpoint'; id?: string }> = [
    {
      key: 'st-current',
      label: '酒馆当前连接',
      sub: data.value?.stCurrent?.model ? `${data.value.stCurrent.source} · ${data.value.stCurrent.model}` : '跟随原版 SillyTavern',
      mode: 'st-current',
    },
  ];
  for (const p of stProfiles.value) {
    list.push({
      key: `profile:${p.id}`,
      label: `酒馆配置：${p.name}`,
      sub: `${p.api || 'custom'} · ${p.model || '未选模型'}`,
      mode: 'st-profile',
      id: p.id,
    });
  }
  for (const e of endpoints.value) {
    list.push({
      key: `endpoint:${e.name}`,
      label: `自定义：${e.name}`,
      sub: `${e.keyCount > 1 ? `${e.keyCount}把Key轮询` : e.hasKey ? '已配Key' : '未填Key'} · ${e.defaultModel || e.baseUrl}`,
      mode: 'custom-endpoint',
      id: e.name,
    });
  }
  return list;
});

function parseSourceKey(key: string): { mode: 'st-current' | 'st-profile' | 'custom-endpoint'; profileId?: string; endpointName?: string } {
  if (key.startsWith('profile:')) return { mode: 'st-profile', profileId: key.slice('profile:'.length) };
  if (key.startsWith('endpoint:')) return { mode: 'custom-endpoint', endpointName: key.slice('endpoint:'.length) };
  return { mode: 'st-current' };
}

function makeSourceKeyFromSlot(slot?: ResolvedSlotItem): string {
  if (!slot) return 'st-current';
  if (slot.mode === 'st-profile' && slot.profileId) return `profile:${slot.profileId}`;
  if (slot.mode === 'custom-endpoint' && slot.endpointName) return `endpoint:${slot.endpointName}`;
  return 'st-current';
}

const activePickerModels = computed(() => {
  const list = modelCache.value[pickerSourceKey.value] || [];
  const q = pickerSearch.value.trim().toLowerCase();
  return q ? list.filter((m) => m.id.toLowerCase().includes(q)) : list;
});

const groupedPickerModels = computed(() => {
  const map = new Map<string, Array<{ id: string; name: string }>>();
  for (const m of activePickerModels.value.slice(0, 160)) {
    const fam = modelFamily(m.id);
    if (!map.has(fam)) map.set(fam, []);
    map.get(fam)!.push(m);
  }
  return [...map.entries()];
});

function applyServerPayload(res: EnginesPayload) {
  data.value = res;
  scribeConcurrency.value = Number(res.concurrency?.scribe || 4);
  emit('updated', res);
}

async function loadEngines() {
  loading.value = true;
  try {
    const res = await apiRequest<EnginesPayload>('/gateway/engines');
    applyServerPayload(res);
  } catch (err: any) {
    emit('toast', { text: `读取渠道配置失败：${err?.message || String(err)}`, tone: 'warning' });
  } finally {
    loading.value = false;
  }
}

async function fetchModelsForSource(sourceKey: string, force = false) {
  if (!force && modelCache.value[sourceKey]) return;
  pickerLoadingModels.value = true;
  pickerModelError.value = '';
  try {
    const spec = parseSourceKey(sourceKey);
    const res = await apiRequest<{ models: Array<{ id: string; name: string }> }>('/gateway/models', {
      method: 'POST',
      body: spec,
    });
    modelCache.value = { ...modelCache.value, [sourceKey]: res.models || [] };
  } catch (err: any) {
    pickerModelError.value = err?.message || '拉取模型列表失败（可直接在上方手动填写模型 ID）';
  } finally {
    pickerLoadingModels.value = false;
  }
}

function openSlotPicker(slotId: string) {
  pickerSlotId.value = slotId;
  const cur = resolvedSlots.value[slotId];
  pickerSourceKey.value = makeSourceKeyFromSlot(cur);
  pickerModel.value = cur?.model || '';
  pickerEffort.value = cur?.reasoningEffort || 'auto';
  pickerSearch.value = '';
  pickerModelError.value = '';
  pickerOpen.value = true;
  void fetchModelsForSource(pickerSourceKey.value, false);
}

function onSelectPickerSource(key: string) {
  pickerSourceKey.value = key;
  // 切换出处时自动带入该出处的默认模型（若存在）
  const spec = parseSourceKey(key);
  if (spec.mode === 'st-profile' && spec.profileId) {
    const p = stProfiles.value.find((x) => x.id === spec.profileId);
    if (p?.model) pickerModel.value = p.model;
  } else if (spec.mode === 'custom-endpoint' && spec.endpointName) {
    const e = endpoints.value.find((x) => x.name === spec.endpointName);
    if (e?.defaultModel) pickerModel.value = e.defaultModel;
  } else if (spec.mode === 'st-current' && data.value?.stCurrent?.model) {
    pickerModel.value = data.value.stCurrent.model;
  }
  void fetchModelsForSource(key, false);
}

async function savePickerSlot() {
  const spec = parseSourceKey(pickerSourceKey.value);
  try {
    const res = await apiRequest<EnginesPayload>('/gateway/engines/slot', {
      method: 'POST',
      body: {
        agentId: pickerSlotId.value,
        binding: {
          ...spec,
          model: pickerModel.value.trim() || undefined,
          reasoningEffort: pickerEffort.value,
        },
      },
    });
    applyServerPayload(res);
    pickerOpen.value = false;
    emit('toast', { text: `已保存「${SLOT_META[pickerSlotId.value]?.label || pickerSlotId.value}」模型策略`, tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `保存失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function quickSetEffort(slotId: string, effort: string) {
  const cur = resolvedSlots.value[slotId];
  const spec = parseSourceKey(makeSourceKeyFromSlot(cur));
  try {
    const res = await apiRequest<EnginesPayload>('/gateway/engines/slot', {
      method: 'POST',
      body: {
        agentId: slotId,
        binding: {
          ...spec,
          model: cur?.model || undefined,
          reasoningEffort: effort,
        },
      },
    });
    applyServerPayload(res);
    emit('toast', {
      text: `${SLOT_META[slotId]?.label || slotId} 思考深度 → ${EFFORT_OPTIONS.find((x) => x.id === effort)?.label || effort}`,
      tone: 'success',
    });
  } catch (err: any) {
    emit('toast', { text: `切换失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function clearSlotOverride(slotId: string) {
  try {
    const res = await apiRequest<EnginesPayload>('/gateway/engines/slot', {
      method: 'POST',
      body: { agentId: slotId, clear: true },
    });
    applyServerPayload(res);
    pickerOpen.value = false;
    emit('toast', { text: `${SLOT_META[slotId]?.label || slotId} 已恢复默认继承`, tone: 'info' });
  } catch (err: any) {
    emit('toast', { text: `重置失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

function openBatchModal() {
  const st = resolvedSlots.value.state || resolvedSlots.value.writer;
  batchSourceKey.value = makeSourceKeyFromSlot(st);
  batchModel.value = st?.model || '';
  batchEffort.value = 'low';
  batchOpen.value = true;
  void fetchModelsForSource(batchSourceKey.value, false);
}

async function applyBatchGroup(agentIds: string[], label: string, clear = false) {
  try {
    const spec = parseSourceKey(batchSourceKey.value);
    const res = await apiRequest<EnginesPayload>('/gateway/engines/batch', {
      method: 'POST',
      body: clear
        ? { agentIds, clear: true }
        : {
            agentIds,
            binding: {
              ...spec,
              model: batchModel.value.trim() || undefined,
              reasoningEffort: batchEffort.value,
            },
          },
    });
    applyServerPayload(res);
    batchOpen.value = false;
    emit('toast', { text: `已批量处理「${label}」（共 ${agentIds.length} 格）`, tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `批量套用失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function saveConcurrency(nextVal: number) {
  scribeConcurrency.value = nextVal;
  try {
    const res = await apiRequest<EnginesPayload>('/gateway/engines/concurrency', {
      method: 'POST',
      body: { scribe: nextVal },
    });
    applyServerPayload(res);
    emit('toast', { text: `后台叙忆最大并发已设为 ${nextVal}`, tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `保存并发设置失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function testSource(key: string) {
  const spec = parseSourceKey(key);
  testStatus.value = { ...testStatus.value, [key]: { busy: true, text: '正在连通测速…' } };
  try {
    const r = await apiRequest<{ ok: boolean; ms: number; count: number; models?: Array<{ id: string; name: string }>; error?: string }>(
      '/gateway/test-target',
      { method: 'POST', body: spec },
    );
    if (r.ok) {
      if (r.models && r.models.length > 0) {
        modelCache.value = { ...modelCache.value, [key]: r.models };
      }
      testStatus.value = {
        ...testStatus.value,
        [key]: { ok: true, text: `连通成功 · ${r.ms}ms · 返回 ${r.count} 个模型` },
      };
    } else {
      testStatus.value = {
        ...testStatus.value,
        [key]: { ok: false, text: `连通失败 (${r.ms}ms)：${r.error || '未知错误'}` },
      };
    }
  } catch (err: any) {
    testStatus.value = {
      ...testStatus.value,
      [key]: { ok: false, text: `测速异常：${err?.message || String(err)}` },
    };
  }
}

function fillQuickProvider(p: (typeof QUICK_PROVIDERS)[number]) {
  newEpName.value = p.name;
  newEpUrl.value = p.baseUrl;
  newEpModel.value = p.model;
}

async function addCustomEndpoint() {
  const name = newEpName.value.trim();
  const baseUrl = newEpUrl.value.trim();
  if (!name || !baseUrl) {
    emit('toast', { text: '请填写接口名称与 Base URL', tone: 'warning' });
    return;
  }
  const keys = newEpKey.value
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  try {
    const res = await apiRequest<EnginesPayload>('/gateway/engines/endpoint', {
      method: 'POST',
      body: {
        name,
        baseUrl,
        apiKeys: keys,
        apiKey: keys[0] || '',
        defaultModel: newEpModel.value.trim(),
      },
    });
    applyServerPayload(res);
    newEpName.value = '';
    newEpUrl.value = '';
    newEpKey.value = '';
    newEpModel.value = '';
    emit('toast', { text: `已添加接口出处「${name}」`, tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `添加失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

function openKeyModal(epName: string) {
  keyModalEpName.value = epName;
  keyBatchInput.value = '';
  keyModalOpen.value = true;
}

async function appendKeysToEndpoint() {
  const keys = keyBatchInput.value
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (keys.length === 0) {
    emit('toast', { text: '请输入至少一把 API Key', tone: 'warning' });
    return;
  }
  try {
    let lastRes: EnginesPayload | null = null;
    for (const k of keys) {
      lastRes = await apiRequest<EnginesPayload>('/gateway/engines/endpoint', {
        method: 'POST',
        body: { name: keyModalEpName.value, addKey: k },
      });
    }
    if (lastRes) applyServerPayload(lastRes);
    keyBatchInput.value = '';
    emit('toast', { text: `已追加 ${keys.length} 把轮询密钥`, tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `添加密钥失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function removeKeyFromEndpoint(index: number) {
  try {
    const res = await apiRequest<EnginesPayload>('/gateway/engines/endpoint', {
      method: 'POST',
      body: { name: keyModalEpName.value, removeKeyIndex: index },
    });
    applyServerPayload(res);
    emit('toast', { text: '已移除该密钥', tone: 'info' });
  } catch (err: any) {
    emit('toast', { text: `移除失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

function openEditEndpoint(ep: EndpointItem) {
  editEpOrigName.value = ep.name;
  editEpNewName.value = ep.name;
  editEpUrl.value = ep.baseUrl;
  editEpModel.value = ep.defaultModel || '';
  editEpModalOpen.value = true;
}

async function saveEditEndpoint() {
  if (!editEpNewName.value.trim() || !editEpUrl.value.trim()) {
    emit('toast', { text: '名称与地址不能为空', tone: 'warning' });
    return;
  }
  try {
    const res = await apiRequest<EnginesPayload>('/gateway/engines/endpoint', {
      method: 'POST',
      body: {
        name: editEpOrigName.value,
        renameTo: editEpNewName.value.trim(),
        baseUrl: editEpUrl.value.trim(),
        defaultModel: editEpModel.value.trim(),
      },
    });
    applyServerPayload(res);
    editEpModalOpen.value = false;
    emit('toast', { text: '接口出处已更新（关联槽位已同步）', tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `修改失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function deleteEndpoint(name: string) {
  try {
    const res = await apiRequest<EnginesPayload>(`/gateway/engines/endpoint/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
    applyServerPayload(res);
    emit('toast', { text: `已删除接口出处「${name}」`, tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `删除失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

onMounted(() => void loadEngines());
</script>

<template>
  <section data-testid="channel-manager" class="nm-surface border rounded-2xl p-5 space-y-4 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="text-sm font-bold" style="color: var(--fg-strong)">多渠道 API 与分槽位并发策略</h2>
        <p class="text-[11.5px] mt-0.5" style="color: var(--fg-muted)">
          正文写手、叙忆后台、插画导演、设计师、整理与写卡工坊均可独立指定不同 API（复用酒馆连接或自定义多 Key 轮询接口）。
        </p>
      </div>
      <div class="flex items-center gap-1.5">
        <button
          data-testid="btn-channel-batch"
          class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
          style="border-color: var(--accent-line); color: var(--accent)"
          @click="openBatchModal"
        >
          <NmIcon name="sparkles" :size="12" />
          <span>批量套用</span>
        </button>
        <button
          class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
          style="border-color: var(--border); color: var(--fg-muted)"
          :disabled="loading"
          @click="loadEngines"
        >
          <NmIcon name="refresh" :size="12" />
          <span>刷新</span>
        </button>
      </div>
    </div>

    <!-- 两个清晰子页签：分槽位策略 / 接口出处管理 -->
    <div class="flex items-center gap-1.5 p-1 rounded-xl border nm-soft w-fit" style="border-color: var(--border)">
      <button
        data-testid="tab-channel-slots"
        class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg cursor-pointer transition"
        :style="activeTab === 'slots' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
        @click="activeTab = 'slots'"
      >
        <NmIcon name="sliders" :size="12" />
        <span>分槽位模型与并发</span>
      </button>
      <button
        data-testid="tab-channel-endpoints"
        class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg cursor-pointer transition"
        :style="activeTab === 'endpoints' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
        @click="activeTab = 'endpoints'"
      >
        <NmIcon name="layers" :size="12" />
        <span>接口出处与酒馆连接（{{ stProfiles.length + endpoints.length }}）</span>
      </button>
    </div>

    <!-- ==================== 页签 1：分槽位模型策略与并发 ==================== -->
    <div v-if="activeTab === 'slots'" class="space-y-4">
      <!-- 后台并发控制条 -->
      <div class="nm-soft border rounded-xl p-3 flex flex-wrap items-center justify-between gap-3" style="border-color: var(--border)">
        <div class="space-y-0.5 min-w-0">
          <div class="font-semibold" style="color: var(--fg-strong)">后台叙忆最大并发数</div>
          <div class="text-[11px]" style="color: var(--fg-muted)">
            每轮正文结束后，叙忆会自动拆分「记事 / 记数 / 人物」并发落盘；若后台 API 容易 429 限流，调低至 1~2 或给后台接口多加几把轮询 Key。
          </div>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button
            v-for="n in [1, 2, 3, 4, 6, 8]"
            :key="n"
            :data-testid="`btn-concurrency-${n}`"
            class="w-7 h-7 rounded-lg border text-xs font-mono cursor-pointer transition"
            :style="
              scribeConcurrency === n
                ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent); font-weight: 700'
                : 'border-color: var(--border); color: var(--fg-muted)'
            "
            @click="saveConcurrency(n)"
          >
            {{ n }}
          </button>
        </div>
      </div>

      <!-- 组 1：核心常用（4 格常开） -->
      <div class="space-y-2">
        <div class="text-[11px] font-semibold tracking-wide" style="color: var(--fg-muted)">
          核心常用（正文 / 叙忆 / 插画 / 写卡 —— 日常只配这 4 格就够）
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <div
            v-for="id in CORE_SLOTS"
            :key="id"
            :data-testid="`slot-card-${id}`"
            class="nm-soft border rounded-xl p-3 space-y-2"
            style="border-color: var(--border)"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-semibold text-[13px]" style="color: var(--fg-strong)">{{ SLOT_META[id]?.label }}</span>
                  <span
                    v-if="resolvedSlots[id]?.inheritedFrom === 'state'"
                    class="px-1.5 py-0.5 rounded text-[10px]"
                    style="background: var(--accent-soft); color: var(--accent)"
                  >
                    跟随叙忆
                  </span>
                  <span
                    v-else-if="resolvedSlots[id]?.inheritedFrom === 'writer'"
                    class="px-1.5 py-0.5 rounded text-[10px]"
                    style="background: var(--bg-elev); color: var(--fg-muted)"
                  >
                    跟随正文
                  </span>
                  <span
                    v-else-if="resolvedSlots[id]?.isExplicit"
                    class="px-1.5 py-0.5 rounded text-[10px]"
                    style="background: var(--bg-elev); color: var(--ok)"
                  >
                    已独立配置
                  </span>
                </div>
                <div class="text-[11px] mt-0.5 leading-snug" style="color: var(--fg-muted)">{{ SLOT_META[id]?.desc }}</div>
              </div>
              <button
                :data-testid="`btn-pick-slot-${id}`"
                class="px-2.5 py-1 rounded-lg border shrink-0 cursor-pointer hover:opacity-85"
                style="border-color: var(--accent-line); color: var(--accent)"
                @click="openSlotPicker(id)"
              >
                换模型
              </button>
            </div>

            <div class="px-2.5 py-1.5 rounded-lg border text-[11.5px] font-mono truncate" style="background: var(--bg-elev); border-color: var(--border)">
              <span style="color: var(--accent)">{{ resolvedSlots[id]?.sourceLabel || '酒馆当前连接' }}</span>
              <span class="mx-1.5 opacity-40">/</span>
              <span :style="{ color: resolvedSlots[id]?.model ? 'var(--fg-strong)' : 'var(--danger)' }">
                {{ resolvedSlots[id]?.model || '未指定模型' }}
              </span>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div class="inline-flex items-center gap-1">
                <span class="text-[10.5px] mr-0.5" style="color: var(--fg-muted)">思考：</span>
                <button
                  v-for="ef in EFFORT_OPTIONS"
                  :key="ef.id"
                  class="px-1.5 py-0.5 rounded text-[10.5px] border cursor-pointer"
                  :style="
                    (resolvedSlots[id]?.reasoningEffort || 'auto') === ef.id
                      ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent); font-weight: 600'
                      : 'border-color: var(--border); color: var(--fg-muted)'
                  "
                  @click="quickSetEffort(id, ef.id)"
                >
                  {{ ef.label }}
                </button>
              </div>
              <button
                v-if="resolvedSlots[id]?.isExplicit && (followStateSet.has(id) || id !== 'writer')"
                class="text-[11px] underline cursor-pointer"
                style="color: var(--fg-muted)"
                @click="clearSlotOverride(id)"
              >
                {{ followStateSet.has(id) ? '恢复跟随叙忆' : '恢复跟随默认' }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 组 2：剧情后台与镜头（折叠） -->
      <details class="nm-soft border rounded-xl overflow-hidden" style="border-color: var(--border)">
        <summary class="px-3.5 py-2.5 cursor-pointer flex items-center justify-between gap-2 select-none">
          <span class="font-semibold" style="color: var(--fg-strong)">剧情后台与镜头（设计师 / 整理 / 压缩 / 画像 / 慢镜头等）</span>
          <span class="text-[11px]" style="color: var(--fg-muted)">{{ BG_SLOTS.length }} 格 · 已单独配 {{ bgExplicitCount }} 格</span>
        </summary>
        <div class="p-3 pt-1 grid grid-cols-1 md:grid-cols-2 gap-2.5 border-t" style="border-color: var(--border)">
          <div
            v-for="id in BG_SLOTS"
            :key="id"
            class="border rounded-xl p-2.5 space-y-1.5"
            style="background: var(--bg-elev); border-color: var(--border)"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="font-semibold" style="color: var(--fg-strong)">{{ SLOT_META[id]?.label }}</span>
                  <span
                    v-if="resolvedSlots[id]?.inheritedFrom === 'state'"
                    class="px-1.5 py-0.5 rounded text-[10px]"
                    style="background: var(--accent-soft); color: var(--accent)"
                  >
                    跟随叙忆
                  </span>
                  <span
                    v-else-if="resolvedSlots[id]?.isExplicit"
                    class="px-1.5 py-0.5 rounded text-[10px]"
                    style="background: var(--bg-soft); color: var(--ok)"
                  >
                    独立
                  </span>
                </div>
                <div class="text-[11px] mt-0.5" style="color: var(--fg-muted)">{{ SLOT_META[id]?.desc }}</div>
              </div>
              <button
                class="px-2 py-0.5 rounded-lg border shrink-0 cursor-pointer text-[11px]"
                style="border-color: var(--accent-line); color: var(--accent)"
                @click="openSlotPicker(id)"
              >
                换模型
              </button>
            </div>
            <div class="text-[11px] font-mono truncate" style="color: var(--fg-muted)">
              {{ resolvedSlots[id]?.sourceLabel }} / <span style="color: var(--fg)">{{ resolvedSlots[id]?.model || '未指定' }}</span>
            </div>
            <div class="flex items-center justify-between gap-2">
              <div class="inline-flex items-center gap-1">
                <button
                  v-for="ef in EFFORT_OPTIONS"
                  :key="ef.id"
                  class="px-1.5 py-0.5 rounded text-[10px] border cursor-pointer"
                  :style="
                    (resolvedSlots[id]?.reasoningEffort || 'auto') === ef.id
                      ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent)'
                      : 'border-color: var(--border); color: var(--fg-muted)'
                  "
                  @click="quickSetEffort(id, ef.id)"
                >
                  {{ ef.label }}
                </button>
              </div>
              <button
                v-if="resolvedSlots[id]?.isExplicit"
                class="text-[10.5px] underline cursor-pointer"
                style="color: var(--fg-muted)"
                @click="clearSlotOverride(id)"
              >
                {{ followStateSet.has(id) ? '恢复跟随叙忆' : '恢复默认' }}
              </button>
            </div>
          </div>
        </div>
      </details>

      <!-- 组 3：卡脚本与问答（折叠） -->
      <details class="nm-soft border rounded-xl overflow-hidden" style="border-color: var(--border)">
        <summary class="px-3.5 py-2.5 cursor-pointer flex items-center justify-between gap-2 select-none">
          <span class="font-semibold" style="color: var(--fg-strong)">角色卡脚本与快速问答槽位</span>
          <span class="text-[11px]" style="color: var(--fg-muted)">{{ TOOL_SLOTS.length }} 格 · 已单独配 {{ toolExplicitCount }} 格</span>
        </summary>
        <div class="p-3 pt-1 grid grid-cols-1 md:grid-cols-2 gap-2.5 border-t" style="border-color: var(--border)">
          <div
            v-for="id in TOOL_SLOTS"
            :key="id"
            class="border rounded-xl p-2.5 space-y-1.5"
            style="background: var(--bg-elev); border-color: var(--border)"
          >
            <div class="flex items-start justify-between gap-2">
              <div>
                <span class="font-semibold" style="color: var(--fg-strong)">{{ SLOT_META[id]?.label }}</span>
                <div class="text-[11px] mt-0.5" style="color: var(--fg-muted)">{{ SLOT_META[id]?.desc }}</div>
              </div>
              <button
                class="px-2 py-0.5 rounded-lg border shrink-0 cursor-pointer text-[11px]"
                style="border-color: var(--accent-line); color: var(--accent)"
                @click="openSlotPicker(id)"
              >
                换模型
              </button>
            </div>
            <div class="text-[11px] font-mono truncate" style="color: var(--fg-muted)">
              {{ resolvedSlots[id]?.sourceLabel }} / <span style="color: var(--fg)">{{ resolvedSlots[id]?.model || '未指定' }}</span>
            </div>
          </div>
        </div>
      </details>
    </div>

    <!-- ==================== 页签 2：接口出处与酒馆连接 ==================== -->
    <div v-else class="space-y-4">
      <!-- 区块 A：原版 SillyTavern 连接（自动同步，零重填 Key） -->
      <div class="space-y-2">
        <div class="text-[11px] font-semibold" style="color: var(--fg-muted)">
          原版 SillyTavern 连接（自动复用密钥，可在左侧「分槽位模型」直接指派给任意后台或正文）
        </div>
        <div class="space-y-2">
          <!-- 酒馆当前活跃连接 -->
          <div class="nm-soft border rounded-xl p-3 flex flex-wrap items-center justify-between gap-2" style="border-color: var(--border)">
            <div class="min-w-0 space-y-0.5">
              <div class="flex items-center gap-1.5">
                <span class="font-semibold" style="color: var(--fg-strong)">酒馆当前活跃连接</span>
                <span
                  class="px-1.5 py-0.5 rounded text-[10px]"
                  :style="data?.stCurrent?.hasKey || data?.stCurrent?.isLocal ? 'background: var(--bg-elev); color: var(--ok)' : 'background: var(--bg-elev); color: var(--danger)'"
                >
                  {{ data?.stCurrent?.hasKey ? '已有密钥' : data?.stCurrent?.isLocal ? '本地端点' : '未配密钥' }}
                </span>
              </div>
              <div class="text-[11px] font-mono truncate" style="color: var(--fg-muted)">
                {{ data?.stCurrent?.source || 'custom' }} · {{ data?.stCurrent?.baseUrl || '未设置地址' }} · {{ data?.stCurrent?.model || '未选模型' }}
              </div>
              <div
                v-if="testStatus['st-current']?.text"
                class="text-[11px]"
                :style="{ color: testStatus['st-current']?.ok ? 'var(--ok)' : 'var(--danger)' }"
              >
                {{ testStatus['st-current']?.text }}
              </div>
            </div>
            <button
              class="px-2.5 py-1 rounded-lg border cursor-pointer shrink-0"
              style="border-color: var(--border)"
              :disabled="testStatus['st-current']?.busy"
              @click="testSource('st-current')"
            >
              {{ testStatus['st-current']?.busy ? '测速中…' : '测试连通' }}
            </button>
          </div>

          <!-- ST Connection Profiles 列表 -->
          <div
            v-for="p in stProfiles"
            :key="p.id"
            class="nm-soft border rounded-xl p-3 flex flex-wrap items-center justify-between gap-2"
            style="border-color: var(--border)"
          >
            <div class="min-w-0 space-y-0.5">
              <div class="flex items-center gap-1.5">
                <span class="font-semibold" style="color: var(--fg-strong)">酒馆配置：{{ p.name }}</span>
                <span class="px-1.5 py-0.5 rounded text-[10px]" style="background: var(--bg-elev); color: var(--accent)">
                  {{ p.api || 'custom' }}
                </span>
              </div>
              <div class="text-[11px] font-mono truncate" style="color: var(--fg-muted)">
                {{ p.apiUrl || '默认官方地址' }} · {{ p.model || '未指定模型' }}
              </div>
              <div
                v-if="testStatus[`profile:${p.id}`]?.text"
                class="text-[11px]"
                :style="{ color: testStatus[`profile:${p.id}`]?.ok ? 'var(--ok)' : 'var(--danger)' }"
              >
                {{ testStatus[`profile:${p.id}`]?.text }}
              </div>
            </div>
            <button
              class="px-2.5 py-1 rounded-lg border cursor-pointer shrink-0"
              style="border-color: var(--border)"
              :disabled="testStatus[`profile:${p.id}`]?.busy"
              @click="testSource(`profile:${p.id}`)"
            >
              {{ testStatus[`profile:${p.id}`]?.busy ? '测速中…' : '测试连通' }}
            </button>
          </div>

          <div v-if="stProfiles.length === 0" class="text-[11px] px-1" style="color: var(--fg-muted)">
            未检测到额外的酒馆 Connection Profiles（你在原版酒馆「连接配置」新建的多套配置会自动同步到这里，也可直接在下方添加叙忆自定义出处）。
          </div>
        </div>
      </div>

      <!-- 区块 B：叙忆自定义多接口出处（多把 Key 自动轮询并发） -->
      <div class="space-y-2">
        <div class="text-[11px] font-semibold" style="color: var(--fg-muted)">
          叙忆自定义接口出处（支持添加多条不同中转/官方接口，且每个出处可配多把 API Key 自动轮询并发）
        </div>

        <div v-if="endpoints.length > 0" class="space-y-2">
          <div
            v-for="ep in endpoints"
            :key="ep.name"
            :data-testid="`endpoint-card-${ep.name}`"
            class="nm-soft border rounded-xl p-3 space-y-2"
            style="border-color: var(--border)"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0 space-y-0.5">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-semibold text-[13px]" style="color: var(--fg-strong)">{{ ep.name }}</span>
                  <span
                    class="px-1.5 py-0.5 rounded text-[10px]"
                    :style="ep.keyCount > 0 ? 'background: var(--bg-elev); color: var(--ok)' : 'background: var(--bg-elev); color: var(--danger)'"
                  >
                    {{ ep.keyCount > 1 ? `已填 ${ep.keyCount} 把 Key（并发轮询）` : ep.keyCount === 1 ? '已填 1 把 Key' : '未填 Key' }}
                  </span>
                </div>
                <div class="text-[11px] font-mono break-all" style="color: var(--fg-muted)">
                  {{ ep.baseUrl }}<span v-if="ep.defaultModel"> · 默认模型：{{ ep.defaultModel }}</span>
                </div>
                <div v-if="ep.keyTails.length > 0" class="text-[10.5px] font-mono" style="color: var(--fg-muted)">
                  密钥尾号：{{ ep.keyTails.map((t) => `****${t}`).join(' · ') }}
                </div>
                <div
                  v-if="testStatus[`endpoint:${ep.name}`]?.text"
                  class="text-[11px]"
                  :style="{ color: testStatus[`endpoint:${ep.name}`]?.ok ? 'var(--ok)' : 'var(--danger)' }"
                >
                  {{ testStatus[`endpoint:${ep.name}`]?.text }}
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                <button class="px-2.5 py-1 rounded-lg border cursor-pointer" style="border-color: var(--border)" @click="openKeyModal(ep.name)">
                  管理密钥
                </button>
                <button
                  class="px-2.5 py-1 rounded-lg border cursor-pointer"
                  style="border-color: var(--border)"
                  :disabled="testStatus[`endpoint:${ep.name}`]?.busy"
                  @click="testSource(`endpoint:${ep.name}`)"
                >
                  {{ testStatus[`endpoint:${ep.name}`]?.busy ? '测速中…' : '测试连通' }}
                </button>
                <button class="px-2.5 py-1 rounded-lg border cursor-pointer" style="border-color: var(--border)" @click="openEditEndpoint(ep)">
                  编辑
                </button>
                <NmPopconfirm
                  :title="`删除接口出处「${ep.name}」？`"
                  desc="指向它的槽位将自动恢复默认继承，不影响其他出处。"
                  confirm-text="删除"
                  danger
                  @confirm="deleteEndpoint(ep.name)"
                >
                  <button class="p-1.5 rounded-lg border cursor-pointer" style="border-color: var(--border); color: var(--danger)">
                    <NmIcon name="trash" :size="12" />
                  </button>
                </NmPopconfirm>
              </div>
            </div>
          </div>
        </div>

        <!-- 添加新出处表单 -->
        <div class="nm-soft border rounded-xl p-3.5 space-y-2.5" style="border-color: var(--border)">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-semibold" style="color: var(--fg-strong)">添加新的 API 接口出处（支持 OpenAI 兼容与原生 Claude）</span>
            <div class="flex flex-wrap items-center gap-1">
              <button
                v-for="qp in QUICK_PROVIDERS"
                :key="qp.name"
                class="px-2 py-0.5 rounded-md border text-[10.5px] cursor-pointer hover:opacity-85"
                style="border-color: var(--border); color: var(--accent)"
                @click="fillQuickProvider(qp)"
              >
                {{ qp.label }}
              </button>
            </div>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
            <input
              v-model="newEpName"
              data-testid="input-new-ep-name"
              placeholder="出处名称（如：正文高配站 / 后台DeepSeek）"
              class="nm-surface border rounded-lg px-3 py-2"
            />
            <input
              v-model="newEpUrl"
              data-testid="input-new-ep-url"
              placeholder="接口 Base URL（如 https://api.deepseek.com/v1）"
              class="nm-surface border rounded-lg px-3 py-2"
            />
            <input
              v-model="newEpModel"
              data-testid="input-new-ep-model"
              placeholder="默认模型名（选填，也可在选模时拉列表）"
              class="nm-surface border rounded-lg px-3 py-2"
            />
            <input
              v-model="newEpKey"
              data-testid="input-new-ep-key"
              type="password"
              placeholder="API Key（多把可用逗号分隔，自动轮询防 429）"
              class="nm-surface border rounded-lg px-3 py-2"
            />
          </div>
          <button
            data-testid="btn-add-endpoint"
            class="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg font-semibold cursor-pointer"
            style="background: var(--accent); color: var(--accent-ink)"
            @click="addCustomEndpoint"
          >
            <NmIcon name="plus" :size="13" />
            <span>添加接口出处</span>
          </button>
        </div>
      </div>
    </div>

    <!-- ==================== 弹窗 1：单槽位选模 ==================== -->
    <NmModal
      :open="pickerOpen"
      :title="`配置「${SLOT_META[pickerSlotId]?.label || pickerSlotId}」渠道与模型`"
      :subtitle="SLOT_META[pickerSlotId]?.desc"
      max-width="lg"
      @close="pickerOpen = false"
    >
      <div class="space-y-3 text-xs">
        <div class="space-y-1.5">
          <div class="font-semibold" style="color: var(--fg-strong)">1. 选择接口出处（支持酒馆原连接与叙忆自定义出处）</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-1">
            <button
              v-for="opt in sourceOptions"
              :key="opt.key"
              class="text-left p-2 rounded-lg border cursor-pointer transition"
              :style="
                pickerSourceKey === opt.key
                  ? 'background: var(--accent-soft); border-color: var(--accent-line)'
                  : 'background: var(--bg-soft); border-color: var(--border)'
              "
              @click="onSelectPickerSource(opt.key)"
            >
              <div class="font-semibold truncate" :style="{ color: pickerSourceKey === opt.key ? 'var(--accent)' : 'var(--fg-strong)' }">
                {{ opt.label }}
              </div>
              <div class="text-[10.5px] font-mono truncate" style="color: var(--fg-muted)">{{ opt.sub }}</div>
            </button>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold" style="color: var(--fg-strong)">2. 模型 ID（支持手填或从下方列表点选）</span>
            <button
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] cursor-pointer"
              style="border-color: var(--border); color: var(--fg-muted)"
              :disabled="pickerLoadingModels"
              @click="fetchModelsForSource(pickerSourceKey, true)"
            >
              <NmIcon name="refresh" :size="11" />
              <span>{{ pickerLoadingModels ? '拉取中…' : '刷新模型列表' }}</span>
            </button>
          </div>
          <input
            v-model="pickerModel"
            data-testid="input-picker-model"
            placeholder="例如：claude-sonnet-4-6 / deepseek-chat / gemini-2.5-flash"
            class="w-full nm-soft border rounded-lg px-3 py-2 font-mono"
          />

          <NmAlert v-if="pickerModelError" tone="warning">{{ pickerModelError }}</NmAlert>

          <div v-if="(modelCache[pickerSourceKey] || []).length > 0" class="space-y-2 pt-1">
            <input
              v-model="pickerSearch"
              :placeholder="`搜索 ${(modelCache[pickerSourceKey] || []).length} 个可用模型…`"
              class="w-full nm-soft border rounded-lg px-3 py-1.5 text-xs"
            />
            <div class="max-h-48 overflow-y-auto space-y-2 pr-1">
              <div v-for="[fam, items] in groupedPickerModels" :key="fam" class="space-y-1">
                <div class="text-[10px] font-bold tracking-wider" style="color: var(--fg-muted)">{{ fam }}</div>
                <div class="flex flex-wrap gap-1">
                  <button
                    v-for="m in items"
                    :key="m.id"
                    class="px-2 py-0.5 rounded-md border font-mono text-[11px] cursor-pointer"
                    :style="
                      pickerModel === m.id
                        ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)'
                        : 'background: var(--bg-soft); border-color: var(--border); color: var(--fg)'
                    "
                    @click="pickerModel = m.id"
                  >
                    {{ m.id }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="space-y-1">
          <div class="font-semibold" style="color: var(--fg-strong)">3. 思考深度</div>
          <div class="flex items-center gap-1.5">
            <button
              v-for="ef in EFFORT_OPTIONS"
              :key="ef.id"
              class="px-3 py-1 rounded-lg border cursor-pointer"
              :style="
                pickerEffort === ef.id
                  ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent); font-weight: 600'
                  : 'border-color: var(--border); color: var(--fg-muted)'
              "
              @click="pickerEffort = ef.id"
            >
              {{ ef.label }}
            </button>
          </div>
        </div>
      </div>

      <template #footer>
        <button
          v-if="resolvedSlots[pickerSlotId]?.isExplicit && (followStateSet.has(pickerSlotId) || pickerSlotId !== 'writer')"
          class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer mr-auto"
          style="border-color: var(--border); color: var(--fg-muted)"
          @click="clearSlotOverride(pickerSlotId)"
        >
          {{ followStateSet.has(pickerSlotId) ? '恢复跟随叙忆' : '恢复默认' }}
        </button>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="pickerOpen = false">取消</button>
        <button
          data-testid="btn-save-picker-slot"
          class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
          style="background: var(--accent); color: var(--accent-ink)"
          @click="savePickerSlot"
        >
          保存这一格
        </button>
      </template>
    </NmModal>

    <!-- ==================== 弹窗 2：一键批量套用 ==================== -->
    <NmModal
      :open="batchOpen"
      title="一键批量套用模型策略"
      subtitle="把同一套出处与模型一次写入多个后台或核心槽位，省去逐格配置"
      max-width="md"
      @close="batchOpen = false"
    >
      <div class="space-y-3 text-xs">
        <label class="block space-y-1">
          <span class="font-semibold" style="color: var(--fg-strong)">选择要套用的接口出处</span>
          <select v-model="batchSourceKey" class="w-full nm-soft border rounded-lg px-3 py-2" @change="fetchModelsForSource(batchSourceKey, false)">
            <option v-for="opt in sourceOptions" :key="opt.key" :value="opt.key">{{ opt.label }}（{{ opt.sub }}）</option>
          </select>
        </label>
        <label class="block space-y-1">
          <span class="font-semibold" style="color: var(--fg-strong)">模型 ID（留空则用该出处默认模型）</span>
          <input v-model="batchModel" placeholder="例如：deepseek-chat / gemini-2.5-flash" class="w-full nm-soft border rounded-lg px-3 py-2 font-mono" />
        </label>
        <div class="space-y-1.5 pt-1">
          <div class="font-semibold" style="color: var(--fg-strong)">点下方目标分组立即套用：</div>
          <button
            class="w-full text-left px-3 py-2 rounded-xl border nm-soft cursor-pointer hover:opacity-85"
            style="border-color: var(--accent-line); color: var(--accent)"
            @click="applyBatchGroup(['state', 'design', 'illus', 'persona', 'compact', 'tidy', 'dream', 'advance', 'cardbg'], '全部后台槽位')"
          >
            全部后台槽位（叙忆 + 设计师 + 插画导演 + 整理 + 压缩 + 画像 + 卡后台）
          </button>
          <button
            class="w-full text-left px-3 py-2 rounded-xl border nm-soft cursor-pointer hover:opacity-85"
            style="border-color: var(--border)"
            @click="applyBatchGroup(['design', 'illus'], '视觉后台')"
          >
            仅视觉后台（外观设计师 + 插画导演）
          </button>
          <button
            class="w-full text-left px-3 py-2 rounded-xl border nm-soft cursor-pointer hover:opacity-85"
            style="border-color: var(--border)"
            @click="applyBatchGroup(['writer', 'state', 'illus', 'write_card'], '全部核心常用')"
          >
            全部核心常用（正文 + 叙忆 + 插画 + 写卡）
          </button>
          <button
            class="w-full text-left px-3 py-2 rounded-xl border cursor-pointer hover:opacity-85"
            style="border-color: var(--border); color: var(--fg-muted)"
            @click="applyBatchGroup([...BG_SLOTS, 'illus', 'cardbg'], '全部后台恢复跟随叙忆', true)"
          >
            将全部后台辅助槽位恢复为「跟随叙忆」
          </button>
        </div>
      </div>
    </NmModal>

    <!-- ==================== 弹窗 3：多密钥轮询管理 ==================== -->
    <NmModal
      :open="keyModalOpen"
      :title="`${keyModalEpName} · 多密钥轮询管理`"
      subtitle="配置多把 API Key 时，叙忆并发请求会自动轮询错开使用，有效降低后台并发触发 429 限流概率"
      max-width="md"
      @close="keyModalOpen = false"
    >
      <div class="space-y-3 text-xs">
        <div v-if="keyModalEp && keyModalEp.keyTails.length > 0" class="space-y-1.5">
          <div style="color: var(--fg-muted)">当前已保存 {{ keyModalEp.keyTails.length }} 把密钥：</div>
          <div
            v-for="(tail, idx) in keyModalEp.keyTails"
            :key="idx"
            class="nm-soft border rounded-lg px-3 py-2 flex items-center justify-between"
            style="border-color: var(--border)"
          >
            <span class="font-mono">第 {{ idx + 1 }} 把 · ****{{ tail }}</span>
            <button class="text-[11px] cursor-pointer" style="color: var(--danger)" @click="removeKeyFromEndpoint(idx)">移除</button>
          </div>
        </div>
        <div v-else class="text-[11.5px]" style="color: var(--fg-muted)">当前尚未添加密钥（本地 Ollama/vLLM 等免密接口可留空）。</div>

        <label class="block space-y-1">
          <span class="font-semibold" style="color: var(--fg-strong)">追加新密钥（一行一把，支持批量粘贴）</span>
          <textarea
            v-model="keyBatchInput"
            rows="3"
            placeholder="sk-xxxx&#10;sk-yyyy"
            class="w-full nm-soft border rounded-lg p-2.5 font-mono text-[11.5px]"
          ></textarea>
        </label>
      </div>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="keyModalOpen = false">关闭</button>
        <button class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="appendKeysToEndpoint">
          追加密钥
        </button>
      </template>
    </NmModal>

    <!-- ==================== 弹窗 4：编辑/改名接口出处 ==================== -->
    <NmModal
      :open="editEpModalOpen"
      :title="`编辑接口出处「${editEpOrigName}」`"
      subtitle="修改名称会自动同步更新所有指向该出处的槽位"
      max-width="md"
      @close="editEpModalOpen = false"
    >
      <div class="space-y-2.5 text-xs">
        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">出处名称</span>
          <input v-model="editEpNewName" class="w-full nm-soft border rounded-lg px-3 py-2" />
        </label>
        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">接口 Base URL</span>
          <input v-model="editEpUrl" class="w-full nm-soft border rounded-lg px-3 py-2 font-mono" />
        </label>
        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">默认模型（选填）</span>
          <input v-model="editEpModel" class="w-full nm-soft border rounded-lg px-3 py-2 font-mono" />
        </label>
      </div>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="editEpModalOpen = false">取消</button>
        <button class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="saveEditEndpoint">
          保存修改
        </button>
      </template>
    </NmModal>
  </section>
</template>
