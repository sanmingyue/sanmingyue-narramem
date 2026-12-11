<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { apiRequest } from '../api/client';
import CardHost from './CardHost.vue';
import GenericStatusBar, { type GenericVarSchema } from './GenericStatusBar.vue';
import NmIcon from './NmIcon.vue';
import type { PersonaCardItem, StNativePersonaItem } from './PersonaManager.vue';
import NmModal from './ui/NmModal.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';
import NmTooltip from './ui/NmTooltip.vue';

const props = defineProps<{
  saveId: string;
  worldBook: string;
  userRole: string;
  theme: string;
  sceneText: string;
  varsObj: Record<string, unknown>;
  varSchema?: GenericVarSchema | null;
  characters: Array<{ name: string; content: string; present: boolean }>;
  drawerPanels: Array<{ index: number; name: string; spot: string }>;
  personaRoles?: PersonaCardItem[];
  stPersonas?: StNativePersonaItem[];
  showClose?: boolean;
}>();

const emit = defineEmits<{
  (e: 'refresh-save'): void;
  (e: 'toast', msg: string): void;
  (e: 'vars-updated', vars: Record<string, unknown>): void;
  (e: 'send-turn', payload: { text: string; narr: string }): void;
  (e: 'open-studio', worldName: string): void;
  (e: 'close'): void;
}>();

type DrawerTab = 'state' | 'chars' | 'worldbook' | 'profile' | 'memory' | 'fav' | 'panel';
const activeTab = ref<DrawerTab>('state');

const lifecycleInfo = ref<any>(null);
const looksMap = ref<Record<string, any>>({});
const favItems = ref<Array<{ id: string; turn: number; text: string; createdAt: string }>>([]);
const bedLayers = ref<any>(null);
const offscreenChar = ref('');
const offscreenItems = ref<Array<{ title: string; body: string; turn: number }>>([]);
const busyJob = ref('');
const editingLookChar = ref('');
const lookDraft = ref({ 头发: '', 脸: '', 样子: '' });

// 本局用户人设快照（支持局内随时切卡或微调，下轮立即可用）
const savePersona = ref<{
  userRole: string;
  mode: 'character' | 'narrator';
  summary: string;
  body: string;
  source: string;
} | null>(null);
const personaModalOpen = ref(false);
const personaDraft = ref({
  userRole: '',
  mode: 'character' as 'character' | 'narrator',
  summary: '',
  body: '',
  source: '',
});

// 本页世界书只读快查（无需切页进工坊）
interface WorldbookEntryItem {
  path: string;
  title: string;
  type: string;
  always: boolean;
  tags: string[];
  summary: string;
  content: string;
}
const wbEntries = ref<WorldbookEntryItem[]>([]);
const wbSearch = ref('');
const wbFilter = ref<'all' | 'always' | 'tagged'>('all');
const readingWbEntry = ref<WorldbookEntryItem | null>(null);

const filteredWbEntries = computed(() => {
  const q = wbSearch.value.trim().toLowerCase();
  return wbEntries.value.filter((e) => {
    if (wbFilter.value === 'always' && !e.always) return false;
    if (wbFilter.value === 'tagged' && e.always) return false;
    if (!q) return true;
    return (
      e.title.toLowerCase().includes(q) ||
      e.tags.some((t) => t.toLowerCase().includes(q)) ||
      e.summary.toLowerCase().includes(q)
    );
  });
});

let drawerLoadSeq = 0;

async function loadExtendedDrawerData() {
  if (!props.saveId) return;
  const seq = ++drawerLoadSeq;
  const sid = encodeURIComponent(props.saveId);
  const [lc, lk, fv, bd, wb, sp] = await Promise.all([
    apiRequest<any>(`/saves/${sid}/lifecycle/status`).catch(() => null),
    apiRequest<any>(`/saves/${sid}/looks`).catch(() => ({ looks: {} })),
    apiRequest<any>(`/saves/${sid}/fav`).catch(() => ({ items: [] })),
    apiRequest<any>(`/saves/${sid}/bed`).catch(() => ({ bed: null })),
    props.worldBook
      ? apiRequest<{ entries: WorldbookEntryItem[] }>(`/worlds/${encodeURIComponent(props.worldBook)}/entries`).catch(() => ({ entries: [] }))
      : Promise.resolve({ entries: [] }),
    apiRequest<any>(`/saves/${sid}/persona`).catch(() => ({ persona: null })),
  ]);
  if (seq !== drawerLoadSeq) return;
  lifecycleInfo.value = lc;
  looksMap.value = lk?.looks || {};
  favItems.value = fv?.items || [];
  bedLayers.value = bd?.bed || null;
  wbEntries.value = wb?.entries || [];
  savePersona.value = sp?.persona || null;
}

function openSavePersonaEditor() {
  const cur = savePersona.value;
  personaDraft.value = {
    userRole: cur?.userRole || props.userRole || '玩家',
    mode: cur?.mode === 'narrator' ? 'narrator' : 'character',
    summary: cur?.summary || '',
    body: cur?.body || '',
    source: cur?.source || '',
  };
  personaModalOpen.value = true;
}

function applyTemplateToSavePersona(srcKey: string) {
  personaDraft.value.source = srcKey;
  if (srcKey.startsWith('narramem:')) {
    const nm = srcKey.slice('narramem:'.length);
    const hit = (props.personaRoles || []).find((r) => r.name === nm);
    if (hit) {
      personaDraft.value.userRole = hit.name;
      personaDraft.value.mode = hit.mode;
      personaDraft.value.summary = hit.summary || '';
      personaDraft.value.body = hit.body || '';
    }
  } else if (srcKey.startsWith('st:')) {
    const key = srcKey.slice('st:'.length);
    const hit = (props.stPersonas || []).find((x) => x.avatarKey === key);
    if (hit) {
      personaDraft.value.userRole = hit.name;
      personaDraft.value.mode = 'character';
      personaDraft.value.summary = '';
      personaDraft.value.body = hit.description || '';
    }
  }
}

async function commitSavePersona() {
  if (!props.saveId || !personaDraft.value.userRole.trim()) {
    emit('toast', '请填写本局角色称呼');
    return;
  }
  try {
    const res = await apiRequest<any>(`/saves/${encodeURIComponent(props.saveId)}/persona`, {
      method: 'PUT',
      body: personaDraft.value,
    });
    savePersona.value = res.persona;
    personaModalOpen.value = false;
    emit('toast', '本局用户人设已更新（下一轮生效，不影响其他存档）');
    emit('refresh-save');
  } catch (err: any) {
    emit('toast', `保存本局人设失败：${err?.message || String(err)}`);
  }
}

async function runMaintenance(kind: 'dream' | 'compact' | 'tidy' | 'persona' | 'advance' | 'offwriter') {
  if (!props.saveId || busyJob.value) return;
  busyJob.value = kind;
  const labelMap: Record<string, string> = {
    dream: '用户画像归纳',
    compact: '时间线压缩',
    tidy: '角色档案整理',
    persona: '角色人设深化',
    advance: '场外剧情推进',
    offwriter: '场外剧情记述',
  };
  try {
    const res = await apiRequest<any>(`/saves/${encodeURIComponent(props.saveId)}/lifecycle/run`, {
      method: 'POST',
      body: { kind, force: true },
    });
    const summary = res.results?.[0]?.summary || '完成';
    emit('toast', `${labelMap[kind] || kind}：${summary}`);
    await loadExtendedDrawerData();
    emit('refresh-save');
  } catch (err: any) {
    emit('toast', `执行失败：${err?.message || String(err)}`);
  } finally {
    busyJob.value = '';
  }
}

async function rollbackTidy() {
  if (!props.saveId) return;
  try {
    const res = await apiRequest<any>(`/saves/${encodeURIComponent(props.saveId)}/tidy/rollback`, {
      method: 'POST',
      body: {},
    });
    emit('toast', res.message || '已回滚上次档案整理');
    await loadExtendedDrawerData();
    emit('refresh-save');
  } catch (err: any) {
    emit('toast', `回滚失败：${err?.message || String(err)}`);
  }
}

async function toggleDreamFlag(idx: number, field: 'locked' | 'tombstone') {
  if (!lifecycleInfo.value?.dream) return;
  try {
    const rows = structuredClone(lifecycleInfo.value.dream.rows || []);
    const row = rows[idx];
    if (!row) return;
    row[field] = !row[field];
    if (field === 'tombstone' && row.tombstone) row.locked = true;
    const res = await apiRequest<any>(`/saves/${encodeURIComponent(props.saveId)}/dream`, {
      method: 'PUT',
      body: { rows, done: lifecycleInfo.value.dream.done },
    });
    lifecycleInfo.value.dream = res.dream;
    emit('toast', field === 'tombstone' ? '已更新画像屏蔽状态' : '已更新画像锁定状态');
  } catch (err: any) {
    emit('toast', `更新画像失败：${err?.message || String(err)}`);
  }
}

function startEditLook(name: string) {
  editingLookChar.value = name;
  const cur = looksMap.value[name] || {};
  lookDraft.value = {
    头发: String(cur['头发'] || ''),
    脸: String(cur['脸'] || ''),
    样子: String(cur['样子'] || ''),
  };
}

async function saveLookManual(name: string) {
  try {
    await apiRequest(`/saves/${encodeURIComponent(props.saveId)}/looks/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      body: lookDraft.value,
    });
    editingLookChar.value = '';
    emit('toast', `已保存「${name}」外观设定并锁定`);
    await loadExtendedDrawerData();
  } catch (err: any) {
    emit('toast', `保存外观失败：${err?.message || String(err)}`);
  }
}

async function loadOffscreenChar(name: string) {
  offscreenChar.value = name;
  try {
    const res = await apiRequest<any>(
      `/saves/${encodeURIComponent(props.saveId)}/offscreen/${encodeURIComponent(name)}`,
    );
    offscreenItems.value = res.items || [];
  } catch (err: any) {
    offscreenItems.value = [];
    emit('toast', `读取场外动态失败：${err?.message || String(err)}`);
  }
}

async function deleteFav(id: string) {
  try {
    await apiRequest(`/saves/${encodeURIComponent(props.saveId)}/fav/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    emit('toast', '已移出收藏');
    await loadExtendedDrawerData();
  } catch (err: any) {
    emit('toast', `移出收藏失败：${err?.message || String(err)}`);
  }
}

function openWorldbookTab() {
  activeTab.value = 'worldbook';
}

watch(
  () => [props.saveId, props.worldBook],
  ([newSaveId], [oldSaveId]) => {
    if (newSaveId !== oldSaveId) {
      offscreenChar.value = '';
      offscreenItems.value = [];
      editingLookChar.value = '';
      readingWbEntry.value = null;
      wbSearch.value = '';
    }
    void loadExtendedDrawerData();
  },
  { immediate: true },
);

defineExpose({ reload: loadExtendedDrawerData, openWorldbookTab });
</script>

<template>
  <aside class="w-full max-w-[360px] lg:w-76 xl:w-84 2xl:w-[360px] h-full nm-surface border-l flex flex-col shrink-0 text-xs">
    <!-- 抽屉标签栏 -->
    <div class="p-2 border-b flex flex-wrap items-center gap-1" style="border-color: var(--border)">
      <button
        v-for="tab in ([
          { id: 'state', label: '状态' },
          { id: 'chars', label: `角色(${characters.length})` },
          { id: 'worldbook', label: '世界书' },
          { id: 'profile', label: '用户画像' },
          { id: 'memory', label: '记忆维护' },
          { id: 'fav', label: `收藏(${favItems.length})` },
          ...(drawerPanels.length ? [{ id: 'panel', label: '面板' }] : []),
        ] as const)"
        :key="tab.id"
        :data-testid="`drawer-tab-${tab.id}`"
        class="px-2 py-1 rounded-md cursor-pointer text-[11px] transition"
        :style="activeTab === tab.id ? 'background: var(--accent); color: var(--accent-ink); font-weight: 600' : 'background: var(--bg-soft); color: var(--fg-muted)'"
        @click="activeTab = tab.id"
      >
        {{ tab.label }}
      </button>
      <div class="ml-auto flex items-center gap-1">
        <NmTooltip text="刷新右侧数据" side="bottom">
          <button
            class="p-1 rounded nm-soft cursor-pointer inline-flex items-center justify-center"
            @click="loadExtendedDrawerData(); emit('refresh-save')"
          >
            <NmIcon name="refresh" :size="13" />
          </button>
        </NmTooltip>
        <button
          v-if="showClose"
          class="p-1 rounded nm-soft cursor-pointer inline-flex items-center justify-center"
          aria-label="关闭抽屉"
          @click="emit('close')"
        >
          <NmIcon name="x" :size="13" />
        </button>
      </div>
    </div>

    <div class="flex-1 overflow-y-auto p-3 space-y-4">
      <!-- 1. 当前状态 -->
      <template v-if="activeTab === 'state'">
        <div>
          <div class="font-semibold mb-1.5" style="color: var(--accent)">当前场景</div>
          <pre class="nm-soft p-2.5 rounded-xl border whitespace-pre-wrap text-[11px] leading-relaxed">{{ sceneText || '暂无场景记录' }}</pre>
        </div>

        <div v-if="varSchema && varSchema.groups?.length">
          <div class="font-semibold mb-1.5" style="color: var(--accent)">状态面板</div>
          <GenericStatusBar :schema="varSchema" :values="varsObj" compact />
        </div>

        <div v-else-if="Object.keys(varsObj || {}).length > 0" class="space-y-2">
          <div class="font-semibold" style="color: var(--accent)">当前变量</div>
          <div
            v-for="(val, key) in varsObj"
            :key="key"
            class="nm-soft p-2.5 rounded-xl border text-[11px] space-y-1.5"
          >
            <template v-if="val && typeof val === 'object' && !Array.isArray(val)">
              <div class="font-semibold" style="color: var(--accent)">{{ key }}</div>
              <div class="space-y-1">
                <div
                  v-for="(subVal, subKey) in (val as Record<string, unknown>)"
                  :key="subKey"
                  class="px-2 py-1.5 rounded-lg border flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
                  style="background: var(--bg-elev); border-color: var(--border)"
                >
                  <span class="font-medium" style="color: var(--fg-strong)">{{ subKey }}</span>
                  <div v-if="subVal && typeof subVal === 'object' && !Array.isArray(subVal)" class="flex flex-wrap gap-2">
                    <span v-for="(leafVal, leafKey) in (subVal as Record<string, unknown>)" :key="leafKey">
                      <span style="color: var(--fg-muted)">{{ leafKey }} </span>
                      <span class="font-mono font-semibold">{{ leafVal === true ? '开' : leafVal === false ? '关' : leafVal }}</span>
                    </span>
                  </div>
                  <span v-else class="font-mono font-semibold">
                    {{ Array.isArray(subVal) ? (subVal.join('、') || '空') : subVal === true ? '开' : subVal === false ? '关' : subVal }}
                  </span>
                </div>
              </div>
            </template>
            <template v-else-if="Array.isArray(val)">
              <div style="color: var(--fg-muted)">{{ key }}</div>
              <div class="flex flex-wrap gap-1.5">
                <span
                  v-for="(item, idx) in val"
                  :key="idx"
                  class="px-2 py-0.5 rounded-md border text-[11px]"
                  style="background: var(--bg-elev); border-color: var(--border)"
                >
                  {{ typeof item === 'object' && item ? Object.values(item).join(' · ') : item }}
                </span>
                <span v-if="val.length === 0" class="opacity-50">空</span>
              </div>
            </template>
            <template v-else>
              <div class="flex items-center justify-between gap-2">
                <span style="color: var(--fg-muted)">{{ key }}</span>
                <span class="font-mono font-semibold">{{ val === true ? '开' : val === false ? '关' : val }}</span>
              </div>
            </template>
          </div>
        </div>

        <div v-else class="nm-soft p-3 rounded-xl border text-[11px]" style="color: var(--fg-muted)">
          本局暂无状态变量。
        </div>

        <details v-if="Object.keys(varsObj || {}).length > 0" class="pt-1 text-[10.5px]" style="color: var(--fg-muted)">
          <summary class="cursor-pointer select-none opacity-65 hover:opacity-100">作者调试：查看原始键值</summary>
          <pre class="mt-1.5 nm-soft p-2.5 rounded-lg border font-mono text-[10px] whitespace-pre-wrap leading-relaxed">{{ JSON.stringify(varsObj, null, 2) }}</pre>
        </details>
      </template>

      <!-- 2. 角色档案与外观 -->
      <template v-else-if="activeTab === 'chars'">
        <div v-if="characters.length === 0" style="color: var(--fg-muted)">暂无已出场角色档案</div>
        <div v-for="c in characters" :key="c.name" class="nm-soft rounded-xl border p-2.5 space-y-2">
          <div class="flex items-center justify-between">
            <span class="font-semibold">
              {{ c.name }}
              <span v-if="c.present" class="ml-1 text-[10px]" style="color: var(--accent)">在场</span>
            </span>
            <button class="text-[11px] underline cursor-pointer" style="color: var(--fg-muted)" @click="startEditLook(c.name)">
              外观锁定
            </button>
          </div>

          <div v-if="looksMap[c.name]?.['样子']" class="text-[11px] px-2 py-1 rounded-lg border" style="border-color: var(--border)">
            <span style="color: var(--accent)">此刻外貌：</span>{{ looksMap[c.name]['样子'] }}
            <span v-if="looksMap[c.name]?.['手改格']?.length" class="ml-1 text-[10px] opacity-75">
              （已锁定：{{ looksMap[c.name]['手改格'].join('、') }}）
            </span>
          </div>

          <div v-if="editingLookChar === c.name" class="space-y-1.5 pt-1 border-t" style="border-color: var(--border)">
            <input v-model="lookDraft.头发" placeholder="发型与发色描述（锁定后不被覆盖）" class="w-full nm-surface border rounded-lg px-2 py-1 text-[11px]" />
            <input v-model="lookDraft.脸" placeholder="五官与瞳色描述" class="w-full nm-surface border rounded-lg px-2 py-1 text-[11px]" />
            <input v-model="lookDraft.样子" placeholder="整体外貌摘要（供正文参考）" class="w-full nm-surface border rounded-lg px-2 py-1 text-[11px]" />
            <div class="flex gap-1.5 justify-end">
              <button class="px-2 py-0.5 rounded-lg border cursor-pointer" style="border-color: var(--border)" @click="editingLookChar = ''">取消</button>
              <button class="px-2.5 py-0.5 rounded-lg font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="saveLookManual(c.name)">保存并锁定</button>
            </div>
          </div>

          <details>
            <summary class="cursor-pointer text-[11px]" style="color: var(--fg-muted)">展开完整档案</summary>
            <pre class="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed">{{ c.content }}</pre>
          </details>
        </div>
      </template>

      <!-- 3. 本页世界书只读快查（不打断阅读，无需切页！） -->
      <template v-else-if="activeTab === 'worldbook'">
        <div class="flex items-center justify-between gap-2">
          <div class="font-semibold truncate" style="color: var(--accent)">{{ worldBook || '当前世界书' }}</div>
          <button
            class="inline-flex items-center gap-1 text-[11px] underline cursor-pointer shrink-0"
            style="color: var(--fg-muted)"
            @click="emit('open-studio', worldBook)"
          >
            <NmIcon name="feather" :size="11" />
            <span>去工坊编辑</span>
          </button>
        </div>

        <div class="space-y-2">
          <input
            v-model="wbSearch"
            placeholder="搜索词条标题或关键词…"
            class="w-full nm-soft border rounded-lg px-2.5 py-1.5 text-[11px] focus:outline-none"
          />
          <div class="flex gap-1 text-[11px]">
            <button
              v-for="f in ([
                { id: 'all', label: `全部(${wbEntries.length})` },
                { id: 'always', label: '常驻' },
                { id: 'tagged', label: '关键词触发' },
              ] as const)"
              :key="f.id"
              class="px-2 py-0.5 rounded-md border cursor-pointer"
              :style="wbFilter === f.id ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent)' : 'border-color: var(--border); color: var(--fg-muted)'"
              @click="wbFilter = f.id"
            >
              {{ f.label }}
            </button>
          </div>
        </div>

        <div v-if="filteredWbEntries.length === 0" class="nm-soft p-3 rounded-xl border text-[11px]" style="color: var(--fg-muted)">
          暂无匹配的世界书条目
        </div>
        <div v-else class="space-y-1.5">
          <button
            v-for="entry in filteredWbEntries"
            :key="entry.path"
            data-testid="wb-entry-item"
            class="w-full text-left nm-soft p-2.5 rounded-xl border cursor-pointer space-y-1 hover:opacity-95"
            @click="readingWbEntry = entry"
          >
            <div class="flex items-center justify-between gap-1.5">
              <span class="font-semibold truncate" style="color: var(--fg-strong)">{{ entry.title }}</span>
              <span
                class="px-1.5 py-0.5 rounded text-[10px] shrink-0"
                :style="entry.always ? 'background: var(--accent-soft); color: var(--accent)' : 'background: var(--bg-elev); color: var(--fg-muted)'"
              >
                {{ entry.always ? '常驻' : '触发' }}
              </span>
            </div>
            <div v-if="entry.tags.length > 0" class="flex flex-wrap gap-1">
              <span
                v-for="t in entry.tags.slice(0, 4)"
                :key="t"
                class="px-1.5 py-0.5 rounded text-[10px]"
                style="background: var(--bg-elev); color: var(--fg-muted)"
              >
                {{ t }}
              </span>
            </div>
            <div class="text-[11px] line-clamp-2" style="color: var(--fg-muted)">{{ entry.summary }}</div>
          </button>
        </div>
      </template>

      <!-- 4. 用户人设与长期画像（本局身份卡 + 自动记住你的表达偏好） -->
      <template v-else-if="activeTab === 'profile'">
        <!-- 本局用户人设快照卡片 -->
        <div class="nm-soft p-3 rounded-xl border space-y-1.5" style="border-color: var(--accent-line)">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="font-semibold truncate" style="color: var(--fg-strong)">
                本局人设：{{ savePersona?.userRole || userRole || '玩家' }}
              </span>
              <span
                class="px-1.5 py-0.5 rounded text-[10px] shrink-0"
                style="background: var(--accent-soft); color: var(--accent)"
              >
                {{ savePersona?.mode === 'narrator' ? '旁白/观察者' : '具体角色' }}
              </span>
            </div>
            <button
              data-testid="btn-edit-save-persona"
              class="px-2 py-0.5 rounded-md border cursor-pointer text-[11px] shrink-0"
              style="border-color: var(--accent-line); color: var(--accent)"
              @click="openSavePersonaEditor"
            >
              切换 / 编辑
            </button>
          </div>
          <div v-if="savePersona?.summary" class="text-[11px]" style="color: var(--fg)">{{ savePersona.summary }}</div>
          <div v-if="savePersona?.body" class="text-[11px] line-clamp-3 leading-relaxed whitespace-pre-wrap" style="color: var(--fg-muted)">
            {{ savePersona.body }}
          </div>
          <div v-else class="text-[11px]" style="color: var(--fg-muted)">
            本局尚未填写详细人设（仅注入称呼）。点右上角「切换 / 编辑」可套用身份卡或补充设定。
          </div>
        </div>

        <div class="flex items-center justify-between pt-1">
          <div class="font-semibold" style="color: var(--accent)">自动演进 · 用户画像</div>
          <button
            class="px-2.5 py-1 rounded-lg nm-soft border cursor-pointer text-[11px]"
            :disabled="Boolean(busyJob)"
            @click="runMaintenance('dream')"
          >
            {{ busyJob === 'dream' ? '归纳中…' : '立即归纳' }}
          </button>
        </div>
        <div class="text-[11px]" style="color: var(--fg-muted)">
          自动观察并记录你在本局中的表达习惯与偏好，让剧情更懂你。{{ lifecycleInfo?.dream?.done ? '当前已稳定定稿。' : `每 4 轮自动更新（上次：第 ${lifecycleInfo?.dream?.turn || 0} 楼）` }}
        </div>
        <div v-if="!lifecycleInfo?.dream?.rows?.length" class="nm-soft p-3 rounded-xl border text-[11px]" style="color: var(--fg-muted)">
          尚无画像条目。推进满 4 轮后后台将自动归纳，也可点上方「立即归纳」。
        </div>
        <div
          v-for="(row, idx) in lifecycleInfo?.dream?.rows || []"
          :key="idx"
          class="nm-soft p-2.5 rounded-xl border space-y-1.5"
          :class="row.tombstone ? 'opacity-50 line-through' : ''"
        >
          <div class="flex items-center justify-between text-[10px]">
            <span class="font-semibold" style="color: var(--accent)">{{ row.block }} · {{ row.level }}</span>
            <span style="color: var(--fg-muted)">{{ row.evidence || '待补充' }}</span>
          </div>
          <div class="text-[11px] leading-relaxed">{{ row.cells.join('｜') }}</div>
          <div class="flex gap-1.5 pt-1 text-[10px]">
            <button
              class="px-2 py-0.5 rounded-md border cursor-pointer"
              :style="row.locked ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)' : 'border-color: var(--border)'"
              @click="toggleDreamFlag(idx, 'locked')"
            >
              <span class="inline-flex items-center gap-1">
                <NmIcon v-if="row.locked" name="check" :size="11" />
                <span>{{ row.locked ? '已锁定' : '确认锁定' }}</span>
              </span>
            </button>
            <NmPopconfirm
              v-if="!row.tombstone"
              title="标记为「永不采纳」？"
              desc="标记后该画像项将被屏蔽，后台不再重复生成类似归纳。"
              confirm-text="永不采纳"
              @confirm="toggleDreamFlag(idx, 'tombstone')"
            >
              <button class="px-2 py-0.5 rounded-md border cursor-pointer" style="border-color: var(--border); color: var(--fg-muted)">
                永不采纳
              </button>
            </NmPopconfirm>
            <button
              v-else
              class="px-2 py-0.5 rounded-md border cursor-pointer"
              style="border-color: var(--danger); color: var(--danger)"
              @click="toggleDreamFlag(idx, 'tombstone')"
            >
              已屏蔽（点此恢复）
            </button>
          </div>
        </div>
      </template>

      <!-- 5. 记忆与档案维护（含亲密记录与场外剧情） -->
      <template v-else-if="activeTab === 'memory'">
        <div class="space-y-2">
          <div class="font-semibold" style="color: var(--accent)">记忆与档案维护</div>
          <div class="grid grid-cols-2 gap-1.5">
            <button
              v-for="job in ([
                { id: 'compact', label: '压缩早期时间线' },
                { id: 'tidy', label: '整理角色档案' },
                { id: 'persona', label: '深化角色人设' },
                { id: 'advance', label: '推进场外剧情' },
                { id: 'offwriter', label: '记述场外动态' },
              ] as const)"
              :key="job.id"
              class="px-2 py-1.5 rounded-lg nm-soft border cursor-pointer text-[11px]"
              :disabled="Boolean(busyJob)"
              @click="runMaintenance(job.id)"
            >
              {{ busyJob === job.id ? '处理中…' : job.label }}
            </button>
            <NmPopconfirm
              v-if="lifecycleInfo?.tidy?.canRollback"
              title="回滚上次档案整理？"
              desc="将把角色档案恢复到上一次整理之前的快照版本。"
              confirm-text="确认回滚"
              @confirm="rollbackTidy"
            >
              <button class="w-full px-2 py-1.5 rounded-lg border cursor-pointer text-[11px]" style="border-color: var(--accent-line); color: var(--accent)">
                回滚上次整理
              </button>
            </NmPopconfirm>
          </div>
        </div>

        <div v-if="Object.keys(lifecycleInfo?.offscreen?.characters || {}).length > 0" class="space-y-1.5">
          <div class="font-semibold" style="color: var(--accent)">场外动态记录</div>
          <div class="flex flex-wrap gap-1">
            <button
              v-for="(_meta, name) in lifecycleInfo.offscreen.characters"
              :key="name"
              class="px-2 py-1 rounded-lg border cursor-pointer text-[11px]"
              :style="offscreenChar === String(name) ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent)' : 'border-color: var(--border)'"
              @click="loadOffscreenChar(String(name))"
            >
              {{ name }}
            </button>
          </div>
          <div v-if="offscreenItems.length > 0" class="space-y-1.5 pt-1">
            <div v-for="(it, idx) in offscreenItems" :key="idx" class="nm-soft p-2.5 rounded-xl border space-y-1">
              <div class="font-semibold" style="color: var(--accent)">{{ it.title }}（第 {{ it.turn }} 楼）</div>
              <div class="text-[11px] whitespace-pre-wrap leading-relaxed">{{ it.body }}</div>
            </div>
          </div>
        </div>

        <!-- 亲密三层记忆（完整保留，不偷工减料） -->
        <div v-if="bedLayers && (bedLayers.summary?.length || bedLayers.preference?.length)" class="space-y-1.5">
          <div class="font-semibold" style="color: var(--accent)">亲密关系记忆</div>
          <div v-if="bedLayers.summary?.length" class="nm-soft p-2.5 rounded-xl border text-[11px] space-y-1">
            <div class="opacity-70">经历摘要</div>
            <div v-for="(line, i) in bedLayers.summary" :key="i">· {{ line }}</div>
          </div>
          <div v-if="bedLayers.preference?.length" class="nm-soft p-2.5 rounded-xl border text-[11px] space-y-1">
            <div class="opacity-70">亲密偏好</div>
            <div v-for="(line, i) in bedLayers.preference" :key="i">· {{ line }}</div>
          </div>
        </div>
      </template>

      <!-- 6. 收藏夹 -->
      <template v-else-if="activeTab === 'fav'">
        <div class="text-[11px]" style="color: var(--fg-muted)">
          收藏的片段仅供自己回味，不会占用模型上下文。
        </div>
        <div v-if="favItems.length === 0" class="nm-soft p-3 rounded-xl border text-[11px]" style="color: var(--fg-muted)">
          暂无收藏。点击输入框上方「划句」，点选正文任意句子即可收藏。
        </div>
        <div v-for="f in favItems" :key="f.id" class="nm-soft p-2.5 rounded-xl border space-y-1.5">
          <div class="flex items-center justify-between text-[10px]" style="color: var(--fg-muted)">
            <span>第 {{ f.turn }} 楼</span>
            <NmPopconfirm title="移出收藏夹？" confirm-text="移出" @confirm="deleteFav(f.id)">
              <button class="underline cursor-pointer">删除</button>
            </NmPopconfirm>
          </div>
          <div class="text-[11.5px] leading-relaxed" style="font-family: var(--font-prose)">「{{ f.text }}」</div>
        </div>
      </template>

      <!-- 7. 抽屉卡面 -->
      <template v-else-if="activeTab === 'panel'">
        <CardHost
          v-for="p in drawerPanels"
          :key="p.index"
          :save-id="saveId"
          :world-book="worldBook"
          :user-role="userRole"
          :panel-index="p.index"
          :panel-name="p.name"
          spot="抽屉"
          :theme="theme"
          :vars-snapshot="varsObj"
          @vars-updated="emit('vars-updated', $event)"
          @send-turn="emit('send-turn', $event)"
          @toast="emit('toast', $event)"
        />
      </template>
    </div>

    <!-- 克制优雅的原创记忆架构署名底栏 -->
    <div class="px-3 py-2 border-t text-[10px] text-center opacity-60 shrink-0" style="border-color: var(--border); color: var(--fg-muted)">
      叙忆（Narramem）原创记忆架构 · 作者：三明月
    </div>

    <!-- L5 Modal：查看单条世界书全文 -->
    <NmModal
      :open="Boolean(readingWbEntry)"
      :title="readingWbEntry?.title || ''"
      :subtitle="readingWbEntry ? `${readingWbEntry.always ? '常驻生效' : `触发关键词：${readingWbEntry.tags.join('、') || '无'}`}` : ''"
      max-width="lg"
      @close="readingWbEntry = null"
    >
      <pre class="whitespace-pre-wrap text-xs leading-relaxed" style="font-family: var(--font-prose)">{{ readingWbEntry?.content }}</pre>
    </NmModal>

    <!-- L5 Modal：本局用户人设切换 / 微调 -->
    <NmModal
      :open="personaModalOpen"
      title="本局用户人设"
      subtitle="仅修改当前存档的生效人设（下一轮生效），不影响其他存档或原身份卡模板"
      max-width="md"
      @close="personaModalOpen = false"
    >
      <div class="space-y-3 text-xs">
        <div v-if="(personaRoles && personaRoles.length > 0) || (stPersonas && stPersonas.length > 0)" class="space-y-1">
          <label class="block" style="color: var(--fg-muted)">从身份卡库一键套用</label>
          <select
            :value="personaDraft.source"
            class="w-full nm-soft border rounded-lg px-3 py-2"
            @change="applyTemplateToSavePersona(($event.target as HTMLSelectElement).value)"
          >
            <option value="">保持当前自定义内容</option>
            <optgroup v-if="personaRoles && personaRoles.length > 0" label="叙忆身份卡">
              <option v-for="r in personaRoles" :key="r.name" :value="`narramem:${r.name}`">
                {{ r.name }}（{{ r.mode === 'narrator' ? '旁白/观察者' : '具体角色' }}）
              </option>
            </optgroup>
            <optgroup v-if="stPersonas && stPersonas.length > 0" label="原版酒馆人设">
              <option v-for="sp in stPersonas" :key="sp.avatarKey" :value="`st:${sp.avatarKey}`">
                酒馆人设：{{ sp.name }}
              </option>
            </optgroup>
          </select>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">本局称呼</span>
            <input v-model="personaDraft.userRole" class="w-full nm-soft border rounded-lg px-3 py-2" />
          </label>
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">身份模式</span>
            <select v-model="personaDraft.mode" class="w-full nm-soft border rounded-lg px-3 py-2">
              <option value="character">具体角色</option>
              <option value="narrator">旁白 / 观察者</option>
            </select>
          </label>
        </div>

        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">一句话简介（选填）</span>
          <input v-model="personaDraft.summary" class="w-full nm-soft border rounded-lg px-3 py-2" />
        </label>

        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">完整人设正文</span>
          <textarea
            v-model="personaDraft.body"
            rows="7"
            placeholder="外貌、性格、行事习惯、禁区与底线…"
            class="w-full nm-soft border rounded-lg p-2.5 leading-relaxed"
          ></textarea>
        </label>
      </div>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="personaModalOpen = false">取消</button>
        <button class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="commitSavePersona">
          保存本局人设
        </button>
      </template>
    </NmModal>
  </aside>
</template>
