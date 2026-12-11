<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { apiRequest } from '../api/client';
import NmIcon from './NmIcon.vue';
import RegexManager from './RegexManager.vue';
import ScriptManager from './ScriptManager.vue';
import NmAlert from './ui/NmAlert.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';
import NmTooltip from './ui/NmTooltip.vue';

export interface PresetSummaryItem {
  name: string;
  isBuiltin?: boolean;
  promptCount: number;
  overrideCount?: number;
  sampling: Record<string, unknown>;
  conflicts: Array<{ identifier: string; name: string; category?: string; reason: string }>;
}

interface PresetEntryRow {
  identifier: string;
  name: string;
  role: string;
  marker: boolean;
  injectionPosition: number;
  injectionDepth: number;
  defaultEnabled: boolean;
  effectiveEnabled: boolean;
  isOverridden: boolean;
  autoMuted: boolean;
  contentPreview: string;
  resolvedContent: string;
  conflict?: { identifier: string; name: string; category: string; reason: string };
}

const props = defineProps<{
  presets: PresetSummaryItem[];
  selectedPreset: string;
  hasActiveSave: boolean;
  activeWorld?: string;
}>();

const emit = defineEmits<{
  (e: 'update:selectedPreset', name: string): void;
  (e: 'refresh-presets'): void;
  (e: 'extensions-changed'): void;
  (e: 'open-studio', worldName: string): void;
  (e: 'open-preview'): void;
  (e: 'toast', payload: { text: string; tone?: 'info' | 'success' | 'warning' }): void;
}>();

const activeSubTab = ref<'entries' | 'regex' | 'scripts'>('entries');
const loading = ref(false);
const saving = ref(false);
const isBuiltin = ref(false);
const entries = ref<PresetEntryRow[]>([]);
const defaultPostProcessing = ref('none');
const postProcessing = ref<'auto' | 'none' | 'merge' | 'semi' | 'strict' | 'single' | 'noass'>('auto');
const enableRecallTools = ref(false);
const presetRegexCount = ref(0);
const defaultSampling = ref<Record<string, number>>({});
const samplingDraft = ref<{
  temperature: number;
  max_tokens: number;
  top_p: number;
  frequency_penalty: number;
  presence_penalty: number;
}>({
  temperature: 0.9,
  max_tokens: 4096,
  top_p: 0.95,
  frequency_penalty: 0,
  presence_penalty: 0,
});
const enabledOverrides = ref<Record<string, boolean>>({});
const search = ref('');
const filterTab = ref<'all' | 'enabled' | 'conflict' | 'marker'>('all');
const expandedId = ref('');

const conflictCount = computed(() => entries.value.filter((e) => Boolean(e.conflict)).length);
const enabledCount = computed(() => entries.value.filter((e) => e.effectiveEnabled && !e.marker).length);
const overrideCount = computed(() => Object.keys(enabledOverrides.value).length);

const filteredEntries = computed(() => {
  const q = search.value.trim().toLowerCase();
  return entries.value.filter((e) => {
    if (filterTab.value === 'enabled' && !e.effectiveEnabled) return false;
    if (filterTab.value === 'conflict' && !e.conflict) return false;
    if (filterTab.value === 'marker' && !e.marker) return false;
    if (!q) return true;
    return (
      e.name.toLowerCase().includes(q) ||
      e.identifier.toLowerCase().includes(q) ||
      e.contentPreview.toLowerCase().includes(q)
    );
  });
});

let presetLoadSeq = 0;

async function loadPresetDetail(name: string) {
  if (!name) return;
  const seq = ++presetLoadSeq;
  loading.value = true;
  expandedId.value = '';
  try {
    const res = await apiRequest<any>(`/st-presets/${encodeURIComponent(name)}/detail`);
    if (seq !== presetLoadSeq) return;
    isBuiltin.value = Boolean(res.isBuiltin);
    entries.value = res.entries || [];
    defaultSampling.value = res.defaultSampling || {};
    enabledOverrides.value = { ...(res.enabledOverrides || {}) };
    defaultPostProcessing.value = String(res.defaultPostProcessing || 'none');
    postProcessing.value = (res.postProcessing || 'auto') as any;
    enableRecallTools.value = Boolean(res.enableRecallTools);
    presetRegexCount.value = Number(res.presetRegexCount || 0);
    const merged = { ...(res.defaultSampling || {}), ...(res.samplingOverrides || {}) };
    samplingDraft.value = {
      temperature: Number(merged.temperature ?? 0.9),
      max_tokens: Number(merged.max_tokens ?? 4096),
      top_p: Number(merged.top_p ?? 0.95),
      frequency_penalty: Number(merged.frequency_penalty ?? 0),
      presence_penalty: Number(merged.presence_penalty ?? 0),
    };
  } catch (err: any) {
    emit('toast', { text: `加载预设失败：${err?.message || String(err)}`, tone: 'warning' });
  } finally {
    loading.value = false;
  }
}

async function toggleEntry(row: PresetEntryRow) {
  if (!props.selectedPreset) return;
  const nextVal = !row.effectiveEnabled;
  const nextOverrides = { ...enabledOverrides.value };
  // 如果切回原默认值且非冲突自动停用，则清理冗余覆盖键
  if (nextVal === row.defaultEnabled && !row.conflict) {
    delete nextOverrides[row.identifier];
  } else {
    nextOverrides[row.identifier] = nextVal;
  }
  enabledOverrides.value = nextOverrides;
  row.effectiveEnabled = nextVal;
  row.isOverridden = Object.prototype.hasOwnProperty.call(nextOverrides, row.identifier);
  row.autoMuted = Boolean(row.conflict && !row.isOverridden && !nextVal);

  try {
    await apiRequest(`/st-presets/${encodeURIComponent(props.selectedPreset)}/overrides`, {
      method: 'PUT',
      body: { enabledOverrides: nextOverrides },
    });
    emit('refresh-presets');
    emit('toast', {
      text: `${nextVal ? '已开启' : '已关闭'}「${row.name}」（未改动原版酒馆预设文件）`,
      tone: 'success',
    });
  } catch (err: any) {
    emit('toast', { text: `保存开关失败：${err?.message || String(err)}`, tone: 'warning' });
    await loadPresetDetail(props.selectedPreset);
  }
}

async function saveSampling() {
  if (!props.selectedPreset || saving.value) return;
  saving.value = true;
  try {
    await apiRequest(`/st-presets/${encodeURIComponent(props.selectedPreset)}/overrides`, {
      method: 'PUT',
      body: {
        samplingOverrides: samplingDraft.value,
        postProcessing: postProcessing.value,
        enableRecallTools: enableRecallTools.value,
      },
    });
    emit('refresh-presets');
    emit('toast', { text: '采样参数与出站设置已保存', tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `保存失败：${err?.message || String(err)}`, tone: 'warning' });
  } finally {
    saving.value = false;
  }
}

async function resetOverrides() {
  if (!props.selectedPreset) return;
  try {
    await apiRequest(`/st-presets/${encodeURIComponent(props.selectedPreset)}/overrides`, {
      method: 'DELETE',
    });
    await loadPresetDetail(props.selectedPreset);
    emit('refresh-presets');
    emit('toast', { text: '已恢复原预设的默认开关与采样参数', tone: 'info' });
  } catch (err: any) {
    emit('toast', { text: `恢复默认失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

watch(
  () => props.selectedPreset,
  (name) => {
    if (name) void loadPresetDetail(name);
  },
  { immediate: true },
);
</script>

<template>
  <main class="flex-1 overflow-y-auto p-4 sm:p-7 pb-24 lg:pb-10 nm-safe-top nm-reading-stage">
    <div class="max-w-5xl mx-auto space-y-5">
      <!-- 顶部预设切换栏 -->
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-lg font-bold tracking-wide" style="color: var(--fg-strong); font-family: var(--font-prose)">
            聊天预设
          </h1>
          <p class="text-xs mt-0.5" style="color: var(--fg-muted)">
            支持使用内置「叙忆 Agent 预设」，或直接选用并逐条开关你在原版酒馆配好的任意预设（所有调整仅保存在叙忆侧，绝不改动原文件）。
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2 text-xs">
          <select
            data-testid="preset-manager-select"
            :value="selectedPreset"
            class="nm-surface border rounded-xl px-3 py-2 max-w-[260px]"
            @change="emit('update:selectedPreset', ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="p in presets" :key="p.name" :value="p.name">
              {{ p.name }}（{{ p.promptCount }} 条）
            </option>
          </select>

          <button
            v-if="hasActiveSave"
            data-testid="btn-preset-open-preview"
            class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border cursor-pointer nm-surface"
            style="border-color: var(--accent-line); color: var(--accent)"
            @click="emit('open-preview')"
          >
            <NmIcon name="eye" :size="14" />
            <span>提示词预览</span>
          </button>

          <NmPopconfirm
            title="恢复原预设默认配置？"
            desc="将清空你在叙忆里对当前预设做的逐条开关和采样微调，还原为原预设默认状态。"
            confirm-text="恢复默认"
            :danger="false"
            @confirm="resetOverrides"
          >
            <button
              data-testid="btn-preset-reset"
              class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border cursor-pointer nm-surface"
              style="color: var(--fg-muted)"
            >
              <NmIcon name="undo" :size="13" />
              <span>恢复默认</span>
            </button>
          </NmPopconfirm>
        </div>
      </div>

      <!-- 三大子工作区切换：预设条目 / 正则美化 / 脚本扩展 -->
      <div class="flex flex-wrap items-center gap-1.5 p-1 rounded-xl border nm-surface w-fit text-xs" style="border-color: var(--border)">
        <button
          data-testid="preset-tab-entries"
          class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg cursor-pointer transition"
          :style="activeSubTab === 'entries' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
          @click="activeSubTab = 'entries'"
        >
          <NmIcon name="layers" :size="13" />
          <span>预设条目</span>
        </button>
        <button
          data-testid="preset-tab-regex"
          class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg cursor-pointer transition"
          :style="activeSubTab === 'regex' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
          @click="activeSubTab = 'regex'"
        >
          <NmIcon name="brush" :size="13" />
          <span>正则美化</span>
          <span v-if="presetRegexCount > 0" class="px-1.5 py-0.5 rounded-full text-[10px]" style="background: var(--bg-soft)">
            +{{ presetRegexCount }}
          </span>
        </button>
        <button
          data-testid="preset-tab-scripts"
          class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg cursor-pointer transition"
          :style="activeSubTab === 'scripts' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
          @click="activeSubTab = 'scripts'"
        >
          <NmIcon name="code" :size="13" />
          <span>脚本扩展</span>
        </button>
      </div>

      <!-- 子页签 2：正则美化 -->
      <RegexManager
        v-if="activeSubTab === 'regex'"
        :selected-preset="selectedPreset"
        :active-world="activeWorld"
        @changed="emit('extensions-changed')"
        @toast="emit('toast', $event)"
      />

      <!-- 子页签 3：叙忆脚本扩展位 -->
      <ScriptManager
        v-else-if="activeSubTab === 'scripts'"
        :selected-preset="selectedPreset"
        :active-world="activeWorld"
        @changed="emit('extensions-changed')"
        @open-studio="emit('open-studio', $event)"
        @toast="emit('toast', $event)"
      />

      <!-- 子页签 1：预设条目与采样/出站打包 -->
      <template v-else>
      <!-- 温和提示条 -->
      <NmAlert v-if="isBuiltin" tone="info" title="当前使用：叙忆内置 Agent 预设（三明月原著）">
        已专为叙忆三轨记忆与角色卡结构优化。你可以按需开关下方条目，也可以在右上角随时切换为你在原版酒馆安装的任意个人预设以将其完整替换。
      </NmAlert>
      <NmAlert v-else-if="conflictCount > 0" tone="warning" :title="`检测到 ${conflictCount} 条与叙忆变量/记忆重叠的旧预设条目`">
        系统已默认将其关闭，避免旧式状态栏或手动总结污染正文。如需启用，可在下方列表中手动拨回开关；原版酒馆中的预设文件不会被修改。
      </NmAlert>

      <!-- 主体双栏：左条目开关表 + 右采样参数 -->
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <!-- 条目开关表（占 8 列） -->
        <section class="lg:col-span-8 nm-surface border rounded-2xl overflow-hidden">
          <div class="p-3.5 border-b flex flex-wrap items-center justify-between gap-2" style="border-color: var(--border)">
            <div class="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                v-for="tab in ([
                  { id: 'all', label: `全部 (${entries.length})` },
                  { id: 'enabled', label: `已开启 (${enabledCount})` },
                  { id: 'conflict', label: `冲突项 (${conflictCount})` },
                  { id: 'marker', label: '系统占位' },
                ] as const)"
                :key="tab.id"
                class="px-2.5 py-1 rounded-lg cursor-pointer transition"
                :style="filterTab === tab.id ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
                @click="filterTab = tab.id"
              >
                {{ tab.label }}
              </button>
            </div>

            <div class="relative w-full sm:w-52">
              <span class="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style="color: var(--fg-muted)">
                <NmIcon name="search" :size="13" />
              </span>
              <input
                v-model="search"
                placeholder="搜索条目名称或内容…"
                class="w-full nm-soft border rounded-lg pl-8 pr-2.5 py-1 text-xs focus:outline-none"
              />
            </div>
          </div>

          <div v-if="loading" class="p-8 text-center text-xs" style="color: var(--fg-muted)">正在读取预设条目…</div>
          <div v-else-if="filteredEntries.length === 0" class="p-8 text-center text-xs" style="color: var(--fg-muted)">
            没有符合条件的预设条目
          </div>
          <div v-else class="divide-y" style="border-color: var(--border)">
            <div
              v-for="row in filteredEntries"
              :key="row.identifier"
              class="px-4 py-3 transition hover:bg-white/[0.02]"
              style="border-color: var(--border)"
            >
              <div class="flex items-center justify-between gap-3">
                <button
                  type="button"
                  class="flex-1 min-w-0 text-left cursor-pointer space-y-1"
                  @click="expandedId = expandedId === row.identifier ? '' : row.identifier"
                >
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span
                      class="text-[13px] font-medium truncate"
                      :style="row.effectiveEnabled ? 'color: var(--fg-strong)' : 'color: var(--fg-muted)'"
                    >
                      {{ row.name }}
                    </span>
                    <span
                      v-if="row.marker"
                      class="px-1.5 py-0.5 rounded text-[10px]"
                      style="background: var(--accent-soft); color: var(--accent)"
                    >
                      叙忆自动填充
                    </span>
                    <span
                      v-else
                      class="px-1.5 py-0.5 rounded text-[10px] font-mono"
                      style="background: var(--bg-soft); color: var(--fg-muted)"
                    >
                      {{ row.role }}{{ row.injectionPosition === 1 ? ` · @D${row.injectionDepth}` : '' }}
                    </span>
                    <NmTooltip v-if="row.conflict" :text="row.conflict.reason">
                      <span
                        class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px]"
                        style="background: rgba(226, 120, 114, 0.14); color: var(--danger)"
                      >
                        <NmIcon name="shield" :size="10" />
                        <span>{{ row.effectiveEnabled ? '冲突·已手动放行' : '冲突·已默认关闭' }}</span>
                      </span>
                    </NmTooltip>
                    <span
                      v-if="row.isOverridden"
                      class="px-1.5 py-0.5 rounded text-[10px]"
                      style="background: var(--bg-soft); color: var(--info)"
                    >
                      已自定义
                    </span>
                  </div>
                  <div v-if="!row.marker && row.contentPreview" class="text-[11px] truncate" style="color: var(--fg-muted)">
                    {{ row.contentPreview }}
                  </div>
                </button>

                <!-- 逐条开关（系统占位由叙忆接管不可关） -->
                <button
                  v-if="!row.marker"
                  :data-testid="`preset-toggle-${row.identifier}`"
                  type="button"
                  role="switch"
                  :aria-checked="row.effectiveEnabled"
                  class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition cursor-pointer"
                  :style="
                    row.effectiveEnabled
                      ? 'background: var(--accent); border-color: var(--accent)'
                      : 'background: var(--bg-soft); border-color: var(--border-strong)'
                  "
                  @click="toggleEntry(row)"
                >
                  <span
                    class="inline-block h-3.5 w-3.5 rounded-full transition-transform"
                    :style="{
                      background: row.effectiveEnabled ? 'var(--accent-ink)' : 'var(--fg-muted)',
                      transform: row.effectiveEnabled ? 'translateX(17px)' : 'translateX(2px)',
                    }"
                  ></span>
                </button>
              </div>

              <!-- 展开只读全文 -->
              <pre
                v-if="expandedId === row.identifier && !row.marker"
                class="mt-2.5 p-3 rounded-xl border text-[11px] leading-relaxed whitespace-pre-wrap break-words max-h-64 overflow-y-auto"
                style="background: var(--bg-soft); border-color: var(--border); color: var(--fg)"
              >{{ row.resolvedContent || '（空内容）' }}</pre>
            </div>
          </div>
        </section>

        <!-- 右侧：采样参数微调（占 4 列） -->
        <aside class="lg:col-span-4 nm-surface border rounded-2xl p-4 space-y-4 text-xs">
          <div class="flex items-center justify-between">
            <h2 class="text-sm font-bold" style="color: var(--fg-strong)">采样参数</h2>
            <span v-if="overrideCount > 0" class="text-[11px]" style="color: var(--accent)">已微调 {{ overrideCount }} 条开关</span>
          </div>

          <div class="space-y-3">
            <label class="block space-y-1">
              <div class="flex justify-between">
                <span>温度（Temperature）</span>
                <span class="font-mono" style="color: var(--accent)">{{ samplingDraft.temperature }}</span>
              </div>
              <input v-model.number="samplingDraft.temperature" type="range" min="0" max="2" step="0.05" class="w-full" />
            </label>

            <label class="block space-y-1">
              <div class="flex justify-between">
                <span>核采样（Top P）</span>
                <span class="font-mono" style="color: var(--accent)">{{ samplingDraft.top_p }}</span>
              </div>
              <input v-model.number="samplingDraft.top_p" type="range" min="0.1" max="1" step="0.01" class="w-full" />
            </label>

            <label class="block space-y-1">
              <div class="flex justify-between">
                <span>最大回复长度（Max Tokens）</span>
                <span class="font-mono" style="color: var(--accent)">{{ samplingDraft.max_tokens }}</span>
              </div>
              <input v-model.number="samplingDraft.max_tokens" type="number" min="256" max="32768" step="256" class="w-full nm-soft border rounded-lg px-2.5 py-1.5" />
            </label>

            <div class="grid grid-cols-2 gap-2">
              <label class="space-y-1">
                <span style="color: var(--fg-muted)">频率惩罚</span>
                <input v-model.number="samplingDraft.frequency_penalty" type="number" min="-2" max="2" step="0.05" class="w-full nm-soft border rounded-lg px-2 py-1.5" />
              </label>
              <label class="space-y-1">
                <span style="color: var(--fg-muted)">存在惩罚</span>
                <input v-model.number="samplingDraft.presence_penalty" type="number" min="-2" max="2" step="0.05" class="w-full nm-soft border rounded-lg px-2 py-1.5" />
              </label>
            </div>

            <div class="pt-2 border-t space-y-2.5" style="border-color: var(--border)">
              <div class="font-semibold" style="color: var(--fg-strong)">出站消息打包与工具</div>
              <label class="block space-y-1">
                <span style="color: var(--fg-muted)">消息后处理（破限 / NoAss）</span>
                <select v-model="postProcessing" class="w-full nm-soft border rounded-lg px-2.5 py-1.5">
                  <option value="auto">自动跟随预设（当前：{{ defaultPostProcessing }}）</option>
                  <option value="none">不合并（保持原始消息段）</option>
                  <option value="merge">合并相邻同角色（merge）</option>
                  <option value="semi">半严格交替（semi / 压缩系统消息）</option>
                  <option value="strict">严格交替（strict / 兼容 Gemini 与 Claude）</option>
                  <option value="single">单消息合装（single）</option>
                  <option value="noass">无 Assistant 模式（NoAss，保留末尾 Prefill）</option>
                </select>
              </label>

              <label class="flex items-start gap-2 cursor-pointer">
                <input v-model="enableRecallTools" type="checkbox" class="mt-0.5" />
                <span class="leading-relaxed" style="color: var(--fg-muted)">
                  <b :style="{ color: 'var(--fg)' }">启用叙忆回想工具（tools）</b><br />
                  内置 Agent 预设默认开；玩家 ST 预设默认关，避免 `tools` 与末尾 `assistant` Prefill 破限冲突。
                </span>
              </label>
            </div>
          </div>

          <button
            data-testid="btn-save-sampling"
            class="w-full py-2 rounded-xl font-semibold cursor-pointer disabled:opacity-50"
            style="background: var(--accent); color: var(--accent-ink)"
            :disabled="saving"
            @click="saveSampling"
          >
            {{ saving ? '保存中…' : '保存参数与出站设置' }}
          </button>

          <p class="text-[11px] leading-relaxed" style="color: var(--fg-muted)">
            说明：提示词条目开关点击即刻生效，采样与出站后处理点上方按钮保存。所有微调仅存储在叙忆插件目录，不影响你在原版 SillyTavern 中的预设原件。
          </p>
        </aside>
      </div>
      </template>
    </div>
  </main>
</template>
