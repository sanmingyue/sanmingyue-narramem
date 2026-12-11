<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import NmIcon from './NmIcon.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';
import NmTooltip from './ui/NmTooltip.vue';

export interface SaveSummaryBrief {
  saveId: string;
  displayName?: string;
  worldBook: string;
  userRole: string;
  lastTurn?: number;
  turns?: number;
  location?: string;
  updatedAt: string;
  lastPlayedAt?: string;
  lastPreview?: string;
  pinned?: boolean;
}

export interface WorldSummaryItem {
  name: string;
  cards: number;
  openings: string[];
  hasVars: boolean;
  summary: string;
  tags: string[];
  stSynced?: boolean;
  stFileName?: string;
  lastPlayedAt?: string;
  latestSaveId?: string;
  saveCount?: number;
  saves?: SaveSummaryBrief[];
  favorite?: boolean;
  pinned?: boolean;
}

export interface ActiveCardGroup {
  worldName: string;
  lastPlayedAt: string;
  pinned: boolean;
  favorite: boolean;
  latestSaveId: string;
  saveCount: number;
  saves: SaveSummaryBrief[];
}

export interface StLibraryCardItem {
  fileName: string;
  name: string;
  summary: string;
  kind: 'narramem' | 'st_legacy';
  worldName?: string;
  hasLosslessBundle: boolean;
  alreadyInWorlds: boolean;
  avatarUrl: string;
  tags: string[];
  mtimeMs?: number;
  legacyFeatures?: {
    hasMvu: boolean;
    hasEjs: boolean;
    hasRegexScripts: boolean;
    hasTavernHelperScripts: boolean;
  };
}

const props = defineProps<{
  worlds: WorldSummaryItem[];
  stLibraryCards: StLibraryCardItem[];
  activeCards: ActiveCardGroup[];
}>();

const emit = defineEmits<{
  (e: 'start-new-game', worldName: string): void;
  (e: 'resume-save', saveId: string): void;
  (e: 'open-studio', worldName?: string): void;
  (e: 'sync-st', worldName: string): void;
  (e: 'import-st-card', card: StLibraryCardItem): void;
  (e: 'upload-png', ev: Event): void;
  (e: 'toggle-favorite', payload: { worldName: string; favorite: boolean }): void;
  (e: 'delete-world', worldName: string): void;
}>();

// 筛选、搜索、排序、视图密度与分页状态
const searchQuery = ref('');
const sourceTab = ref<'all' | 'narramem' | 'st_legacy' | 'playing' | 'favorite'>('all');
const featureFilter = ref<'all' | 'has_vars' | 'synced' | 'mvu_ejs'>('all');
const sortBy = ref<'recent' | 'name' | 'cards'>('recent');
const viewDensity = ref<'grid' | 'compact'>('grid');
const pageSize = ref<number>(12);
const currentPage = ref<number>(1);
const showAllActive = ref(false);
const expandedSaveCards = ref<Record<string, boolean>>({});

// 相对时间格式化
function formatRelativeTime(iso?: string): string {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff) || diff < 0) return '刚刚';
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  return iso.slice(0, 10);
}

function formatTurn(n?: number): string {
  return !n || n <= 0 ? '开场' : `第 ${n} 楼`;
}

// 统一卡片模型（合并叙忆原生卡与未展开的酒馆原卡，一套搜索/筛选/分页管全部！）
type UnifiedCard =
  | { kind: 'narramem'; key: string; name: string; summary: string; tags: string[]; lastPlayedAt: string; cards: number; world: WorldSummaryItem }
  | { kind: 'st_card'; key: string; name: string; summary: string; tags: string[]; lastPlayedAt: string; cards: number; stCard: StLibraryCardItem };

const stDisplayCards = computed(() =>
  props.stLibraryCards.filter((x) => x.kind === 'st_legacy' || !x.alreadyInWorlds),
);

const allUnified = computed<UnifiedCard[]>(() => {
  const list: UnifiedCard[] = [];
  for (const w of props.worlds) {
    list.push({
      kind: 'narramem',
      key: `nm:${w.name}`,
      name: w.name,
      summary: w.summary || '',
      tags: w.tags || [],
      lastPlayedAt: w.lastPlayedAt || '',
      cards: w.cards || 0,
      world: w,
    });
  }
  for (const c of stDisplayCards.value) {
    list.push({
      kind: 'st_card',
      key: `st:${c.fileName}`,
      name: c.name,
      summary: c.summary || c.fileName,
      tags: c.tags || [],
      lastPlayedAt: '',
      cards: 0,
      stCard: c,
    });
  }
  return list;
});

const counts = computed(() => ({
  all: allUnified.value.length,
  narramem: props.worlds.length,
  st_legacy: stDisplayCards.value.length,
  playing: props.worlds.filter((w) => (w.saveCount || 0) > 0).length,
  favorite: props.worlds.filter((w) => w.favorite).length,
}));

const filteredCards = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  let list = allUnified.value.filter((item) => {
    if (sourceTab.value === 'narramem' && item.kind !== 'narramem') return false;
    if (sourceTab.value === 'st_legacy' && item.kind !== 'st_card') return false;
    if (sourceTab.value === 'playing' && (item.kind !== 'narramem' || (item.world.saveCount || 0) === 0)) return false;
    if (sourceTab.value === 'favorite' && (item.kind !== 'narramem' || !item.world.favorite)) return false;

    if (featureFilter.value === 'has_vars') {
      if (item.kind !== 'narramem' || !item.world.hasVars) return false;
    } else if (featureFilter.value === 'synced') {
      if (item.kind !== 'narramem' || !item.world.stSynced) return false;
    } else if (featureFilter.value === 'mvu_ejs') {
      if (item.kind !== 'st_card') return false;
      const lf = item.stCard.legacyFeatures;
      if (!lf || (!lf.hasMvu && !lf.hasEjs)) return false;
    }

    if (q) {
      const hay = `${item.name} ${item.summary} ${item.tags.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list = [...list].sort((a, b) => {
    if (sortBy.value === 'name') return a.name.localeCompare(b.name, 'zh-CN');
    if (sortBy.value === 'cards') return b.cards - a.cards || a.name.localeCompare(b.name, 'zh-CN');
    // 默认 MRU：置顶/收藏/最近游玩优先，再叙忆原生，再酒馆原卡
    const aPin = a.kind === 'narramem' && a.world.pinned ? 1 : 0;
    const bPin = b.kind === 'narramem' && b.world.pinned ? 1 : 0;
    if (aPin !== bPin) return bPin - aPin;
    if (a.lastPlayedAt !== b.lastPlayedAt) return b.lastPlayedAt.localeCompare(a.lastPlayedAt);
    if (a.kind !== b.kind) return a.kind === 'narramem' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  return list;
});

const totalPages = computed(() => Math.max(1, Math.ceil(filteredCards.value.length / pageSize.value)));

const pagedCards = computed(() => {
  const safePage = Math.min(currentPage.value, totalPages.value);
  const start = (safePage - 1) * pageSize.value;
  return filteredCards.value.slice(start, start + pageSize.value);
});

const pageNumbers = computed(() => {
  const total = totalPages.value;
  const cur = currentPage.value;
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: Array<number | '...'> = [1];
  if (cur > 3) pages.push('...');
  for (let p = Math.max(2, cur - 1); p <= Math.min(total - 1, cur + 1); p++) pages.push(p);
  if (cur < total - 2) pages.push('...');
  pages.push(total);
  return pages;
});

const visibleActiveCards = computed(() =>
  showAllActive.value ? props.activeCards : props.activeCards.slice(0, 6),
);

watch([searchQuery, sourceTab, featureFilter, sortBy, pageSize], () => {
  currentPage.value = 1;
});

watch(totalPages, (tp) => {
  if (currentPage.value > tp) currentPage.value = Math.max(1, tp);
});
</script>

<template>
  <main class="flex-1 overflow-y-auto p-4 sm:p-7 pb-24 lg:pb-10 nm-safe-top nm-reading-stage">
    <div class="max-w-7xl mx-auto space-y-6">
      <!-- 顶部标题与核心入口 -->
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-lg font-bold tracking-wide" style="color: var(--fg-strong); font-family: var(--font-prose)">角色卡</h1>
          <p class="text-xs mt-0.5" style="color: var(--fg-muted)">
            统一管理叙忆原生卡与酒馆原卡；支持即时搜索、多维筛选与页码分页
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <label
            class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
            style="background: var(--accent); color: var(--accent-ink)"
          >
            <NmIcon name="upload" :size="13" />
            <span>导入 PNG 角色卡</span>
            <input type="file" accept="image/png" class="hidden" @change="emit('upload-png', $event)" />
          </label>
          <button
            class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs border cursor-pointer nm-surface"
            @click="emit('open-studio')"
          >
            <NmIcon name="feather" :size="13" />
            <span>打开角色卡工坊</span>
          </button>
          <a
            href="/api/plugins/narramem/studio/export-skill"
            download="narramem-card-authoring-SKILL.md"
            class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs border nm-surface"
            style="color: var(--fg-muted)"
            title="导出本地 IDE（Antigravity / Claude Code / Cursor / Codex）写卡 Skill"
          >
            <NmIcon name="download" :size="13" />
            <span>导出写卡 Skill</span>
          </a>
        </div>
      </div>

      <!-- ==================== 正在玩的卡（严格 MRU 记忆顺序 + 父子级下挂已有存档） ==================== -->
      <section
        v-if="activeCards.length > 0"
        data-testid="active-playing-strip"
        class="space-y-3"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <NmIcon name="play" :size="14" style="color: var(--accent)" />
            <h2 class="text-sm font-bold" style="color: var(--fg-strong); font-family: var(--font-prose)">
              正在玩的卡（按最近游玩排序 · {{ activeCards.length }}）
            </h2>
          </div>
          <button
            v-if="activeCards.length > 6"
            class="text-xs cursor-pointer hover:underline"
            style="color: var(--accent)"
            @click="showAllActive = !showAllActive"
          >
            {{ showAllActive ? '收起' : `展开全部 (${activeCards.length})` }}
          </button>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          <article
            v-for="grp in visibleActiveCards"
            :key="grp.worldName"
            :data-testid="`active-card-${grp.worldName}`"
            class="nm-surface border rounded-2xl p-3.5 flex flex-col gap-2.5"
            style="border-color: var(--accent-line)"
          >
            <!-- 父级：角色卡名称 + 最近游玩时间 + 开新档 -->
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="font-bold text-sm truncate" style="color: var(--fg-strong); font-family: var(--font-prose)">
                    {{ grp.worldName }}
                  </span>
                  <span class="text-[10px] px-1.5 py-0.5 rounded-full nm-soft shrink-0" style="color: var(--accent)">
                    {{ grp.saveCount }} 个存档
                  </span>
                </div>
                <div class="text-[11px] mt-0.5" style="color: var(--fg-muted)">
                  最近游玩：{{ formatRelativeTime(grp.lastPlayedAt) }}
                </div>
              </div>
              <button
                class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] border cursor-pointer shrink-0"
                style="border-color: var(--border); color: var(--fg)"
                @click="emit('start-new-game', grp.worldName)"
              >
                <NmIcon name="plus" :size="11" />
                <span>新存档</span>
              </button>
            </div>

            <!-- 子级：直接展示该卡下面已有的全部存档（点击即刻继续！） -->
            <div class="space-y-1.5 pt-1 border-t" style="border-color: var(--border)">
              <button
                v-for="sv in (expandedSaveCards[grp.worldName] ? grp.saves : grp.saves.slice(0, 3))"
                :key="sv.saveId"
                class="w-full text-left px-2.5 py-1.5 rounded-xl nm-soft border cursor-pointer hover:opacity-95 transition flex items-center justify-between gap-2"
                style="border-color: var(--border)"
                @click="emit('resume-save', sv.saveId)"
              >
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5 text-xs font-medium truncate" style="color: var(--fg-strong)">
                    <NmIcon v-if="sv.pinned" name="star" :size="11" style="color: var(--accent)" />
                    <span class="truncate">{{ sv.displayName || sv.saveId }}</span>
                  </div>
                  <div class="text-[10.5px] truncate mt-0.5" style="color: var(--fg-muted)">
                    {{ sv.userRole }} · {{ formatRelativeTime(sv.lastPlayedAt || sv.updatedAt) }}
                  </div>
                </div>
                <span class="text-[11px] font-medium shrink-0 px-2 py-0.5 rounded-md" style="background: var(--accent-soft); color: var(--accent)">
                  {{ formatTurn(sv.lastTurn ?? sv.turns) }}
                </span>
              </button>

              <button
                v-if="grp.saves.length > 3"
                class="w-full text-center text-[11px] py-1 cursor-pointer hover:underline"
                style="color: var(--fg-muted)"
                @click="expandedSaveCards[grp.worldName] = !expandedSaveCards[grp.worldName]"
              >
                {{ expandedSaveCards[grp.worldName] ? '收起多余存档' : `展开其余 ${grp.saves.length - 3} 个存档` }}
              </button>
            </div>
          </article>
        </div>
      </section>

      <!-- ==================== 吸顶搜索、多维筛选、排序与分页控制栏 ==================== -->
      <section
        class="sticky top-0 z-10 nm-glass border rounded-2xl p-3 space-y-2.5"
        style="border-color: var(--border)"
      >
        <div class="flex flex-wrap items-center gap-2">
          <!-- 即时搜索框 -->
          <div class="relative flex-1 min-w-[200px]">
            <span class="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style="color: var(--fg-muted)">
              <NmIcon name="search" :size="13" />
            </span>
            <input
              data-testid="cards-search-input"
              v-model="searchQuery"
              placeholder="搜索角色卡名称、简介、标签…"
              class="w-full nm-soft border rounded-xl pl-8 pr-7 py-1.5 text-xs focus:outline-none"
            />
            <button
              v-if="searchQuery"
              class="absolute right-2 top-1/2 -translate-y-1/2 text-xs opacity-60 hover:opacity-100 cursor-pointer"
              @click="searchQuery = ''"
            >
              ×
            </button>
          </div>

          <!-- 特性筛选 -->
          <select
            data-testid="cards-feature-filter"
            v-model="featureFilter"
            class="nm-soft border rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option value="all">全部特性</option>
            <option value="has_vars">含单尾状态栏</option>
            <option value="synced">已同步酒馆卡库</option>
            <option value="mvu_ejs">含 MVU / EJS 老卡</option>
          </select>

          <!-- 排序 -->
          <select
            data-testid="cards-sort-select"
            v-model="sortBy"
            class="nm-soft border rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option value="recent">按最近游玩</option>
            <option value="name">按名称排序</option>
            <option value="cards">按设定条数</option>
          </select>

          <!-- 每页条数 -->
          <select
            data-testid="cards-pagesize-select"
            v-model.number="pageSize"
            class="nm-soft border rounded-xl px-2.5 py-1.5 text-xs"
          >
            <option :value="12">12 张 / 页</option>
            <option :value="24">24 张 / 页</option>
            <option :value="48">48 张 / 页</option>
          </select>

          <!-- 密度切换 -->
          <div class="inline-flex p-0.5 rounded-xl border" style="background: var(--bg-soft); border-color: var(--border)">
            <NmTooltip text="卡片画廊视图">
              <button
                class="px-2 py-1 rounded-lg text-xs cursor-pointer"
                :style="viewDensity === 'grid' ? 'background: var(--accent-soft); color: var(--accent)' : 'color: var(--fg-muted)'"
                @click="viewDensity = 'grid'"
              >
                <NmIcon name="layout" :size="13" />
              </button>
            </NmTooltip>
            <NmTooltip text="紧凑列表视图（适合数百张卡快速浏览）">
              <button
                class="px-2 py-1 rounded-lg text-xs cursor-pointer"
                :style="viewDensity === 'compact' ? 'background: var(--accent-soft); color: var(--accent)' : 'color: var(--fg-muted)'"
                @click="viewDensity = 'compact'"
              >
                <NmIcon name="layers" :size="13" />
              </button>
            </NmTooltip>
          </div>
        </div>

        <!-- 来源分栏胶囊 -->
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="tab in ([
                { id: 'all', label: `全部 (${counts.all})` },
                { id: 'narramem', label: `叙忆原生 (${counts.narramem})` },
                { id: 'st_legacy', label: `酒馆原卡 (${counts.st_legacy})` },
                { id: 'playing', label: `正在玩 (${counts.playing})` },
                { id: 'favorite', label: `已收藏 (${counts.favorite})` },
              ] as const)"
              :key="tab.id"
              :data-testid="`cards-tab-${tab.id}`"
              class="px-3 py-1 rounded-full border cursor-pointer transition"
              :style="
                sourceTab === tab.id
                  ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent); font-weight: 600'
                  : 'border-color: var(--border); color: var(--fg-muted)'
              "
              @click="sourceTab = tab.id"
            >
              {{ tab.label }}
            </button>
          </div>
          <span class="text-[11px]" style="color: var(--fg-muted)">
            命中 {{ filteredCards.length }} 张 · 第 {{ currentPage }} / {{ totalPages }} 页
          </span>
        </div>
      </section>

      <!-- 空态 -->
      <div
        v-if="pagedCards.length === 0"
        class="nm-surface border rounded-2xl p-10 text-center space-y-2"
        style="color: var(--fg-muted)"
      >
        <div class="text-sm font-semibold" style="color: var(--fg-strong)">没有符合条件的角色卡</div>
        <p class="text-xs">试试清空搜索关键词或切换来源分栏。</p>
      </div>

      <!-- ==================== 视图 A：卡片画廊 ==================== -->
      <div
        v-else-if="viewDensity === 'grid'"
        data-testid="cards-grid-container"
        class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
      >
        <template v-for="item in pagedCards" :key="item.key">
          <!-- 叙忆原生卡 -->
          <article
            v-if="item.kind === 'narramem'"
            class="nm-surface border rounded-2xl overflow-hidden flex flex-col"
          >
            <div class="nm-card-banner relative px-4 py-3.5 border-b" style="border-color: var(--border)">
              <div class="absolute inset-0 bg-gradient-to-r from-black/75 via-black/55 to-black/75"></div>
              <div class="relative flex items-center justify-between gap-2">
                <div class="font-semibold text-base truncate text-[#f7f4ec]" style="font-family: var(--font-prose)">
                  {{ item.world.name }}
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button
                    class="p-1 rounded-full bg-black/45 cursor-pointer hover:bg-black/70"
                    :style="item.world.favorite ? 'color: #f2c97d' : 'color: rgba(255,255,255,0.55)'"
                    :title="item.world.favorite ? '取消收藏' : '收藏此卡'"
                    @click="emit('toggle-favorite', { worldName: item.world.name, favorite: !item.world.favorite })"
                  >
                    <NmIcon name="star" :size="12" />
                  </button>
                  <span class="text-[10px] px-2 py-0.5 rounded-full bg-[#d4a054]/20 text-[#f2c97d] border border-[#d4a054]/45">
                    叙忆原生
                  </span>
                  <span class="text-[10px] px-2 py-0.5 rounded-full bg-black/55 text-[#d4a054] border border-[#d4a054]/30">
                    {{ item.world.cards }} 条
                  </span>
                </div>
              </div>
            </div>

            <div class="p-4 flex-1 flex flex-col gap-3">
              <p class="text-xs leading-relaxed line-clamp-2 flex-1" style="color: var(--fg-muted)">
                {{ item.world.summary || '叙忆原生结构角色卡与世界书' }}
              </p>

              <!-- 若该卡已有存档，卡片内直接挂出已有存档快捷入口 -->
              <div v-if="item.world.saves && item.world.saves.length > 0" class="space-y-1 pt-1 border-t" style="border-color: var(--border)">
                <div class="text-[10.5px] font-medium" style="color: var(--fg-muted)">已有存档（点击续玩）：</div>
                <div class="flex flex-wrap gap-1">
                  <button
                    v-for="sv in item.world.saves.slice(0, 3)"
                    :key="sv.saveId"
                    class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md nm-soft border text-[11px] cursor-pointer hover:opacity-90"
                    style="border-color: var(--accent-line); color: var(--fg)"
                    @click="emit('resume-save', sv.saveId)"
                  >
                    <span class="truncate max-w-[110px]">{{ sv.displayName || sv.saveId }}</span>
                    <span style="color: var(--accent)">{{ formatTurn(sv.lastTurn ?? sv.turns) }}</span>
                  </button>
                </div>
              </div>

              <div class="flex flex-wrap gap-1.5 text-[11px]">
                <span v-if="item.world.stSynced" class="px-2 py-0.5 rounded-md border" style="border-color: var(--ok); color: var(--ok)">已同步酒馆卡库</span>
                <span v-if="item.world.hasVars" class="px-2 py-0.5 rounded-md" style="background: var(--accent-soft); color: var(--accent)">含单尾状态栏</span>
                <span class="px-2 py-0.5 rounded-md nm-soft">{{ item.world.openings.length }} 个开场白</span>
              </div>

              <div class="flex flex-wrap gap-1.5 pt-1">
                <button
                  v-if="item.world.latestSaveId"
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                  style="background: var(--accent); color: var(--accent-ink)"
                  @click="emit('resume-save', item.world.latestSaveId)"
                >
                  <NmIcon name="play" :size="12" />
                  <span>继续对话</span>
                </button>
                <button
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
                  :class="item.world.latestSaveId ? 'border' : 'font-semibold'"
                  :style="item.world.latestSaveId ? 'border-color: var(--border)' : 'background: var(--accent); color: var(--accent-ink)'"
                  @click="emit('start-new-game', item.world.name)"
                >
                  <NmIcon :name="item.world.latestSaveId ? 'plus' : 'play'" :size="12" />
                  <span>{{ item.world.latestSaveId ? '开新档' : '开始对话' }}</span>
                </button>
                <button
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs border cursor-pointer"
                  style="border-color: var(--border)"
                  @click="emit('open-studio', item.world.name)"
                >
                  <NmIcon name="feather" :size="12" />
                  <span>工坊编辑</span>
                </button>
                <button
                  v-if="!item.world.stSynced"
                  class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs border cursor-pointer"
                  style="border-color: var(--border); color: var(--fg-muted)"
                  @click="emit('sync-st', item.world.name)"
                >
                  <NmIcon name="sparkles" :size="11" />
                  <span>同步酒馆</span>
                </button>
                <a
                  :href="`/api/plugins/narramem/studio/worlds/${encodeURIComponent(item.world.name)}/export-png`"
                  class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs border"
                  style="border-color: var(--border); color: var(--fg-muted)"
                  download
                >
                  <NmIcon name="download" :size="11" />
                  <span>导出 PNG</span>
                </a>
                <NmPopconfirm
                  :title="`删除叙忆角色卡「${item.world.name}」？`"
                  desc="仅删除叙忆库内该卡目录，不会删除原版酒馆 PNG 或已有存档。"
                  confirm-text="确认删除"
                  danger
                  @confirm="emit('delete-world', item.world.name)"
                >
                  <button
                    class="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs border cursor-pointer"
                    style="border-color: var(--border); color: var(--danger)"
                    title="删除此卡"
                  >
                    <NmIcon name="trash" :size="11" />
                  </button>
                </NmPopconfirm>
              </div>
            </div>
          </article>

          <!-- 原生酒馆卡库直连卡 -->
          <article
            v-else
            data-testid="st-library-card"
            class="nm-surface border rounded-2xl p-4 flex gap-3.5 items-start"
          >
            <img
              :src="item.stCard.avatarUrl"
              :alt="item.stCard.name"
              loading="lazy"
              decoding="async"
              class="w-16 h-24 rounded-xl object-cover shrink-0 border"
              style="border-color: var(--border)"
            />
            <div class="min-w-0 flex-1 flex flex-col gap-2">
              <div class="flex items-center justify-between gap-1.5">
                <div class="font-semibold text-sm truncate" style="color: var(--fg-strong); font-family: var(--font-prose)">
                  {{ item.stCard.name }}
                </div>
                <span
                  class="text-[10px] px-2 py-0.5 rounded-full border shrink-0"
                  :style="item.stCard.kind === 'narramem' ? 'border-color: var(--accent-line); color: var(--accent); background: var(--accent-soft)' : 'border-color: var(--border); color: var(--fg-muted)'"
                >
                  {{ item.stCard.kind === 'narramem' ? '叙忆分享卡' : '传统酒馆卡' }}
                </span>
              </div>
              <p class="text-xs line-clamp-2 leading-relaxed" style="color: var(--fg-muted)">
                {{ item.stCard.summary || item.stCard.fileName }}
              </p>
              <div v-if="item.stCard.legacyFeatures" class="flex flex-wrap gap-1 text-[10px]">
                <span v-if="item.stCard.legacyFeatures.hasMvu" class="px-1.5 py-0.5 rounded nm-soft">含 MVU 变量</span>
                <span v-if="item.stCard.legacyFeatures.hasEjs" class="px-1.5 py-0.5 rounded nm-soft">含 EJS 脚本</span>
                <span v-if="item.stCard.legacyFeatures.hasRegexScripts" class="px-1.5 py-0.5 rounded nm-soft">含正则</span>
              </div>
              <div class="pt-1">
                <button
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer"
                  :style="item.stCard.kind === 'narramem' ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)' : 'border-color: var(--accent-line); color: var(--accent)'"
                  @click="emit('import-st-card', item.stCard)"
                >
                  <NmIcon :name="item.stCard.kind === 'narramem' ? 'play' : 'feather'" :size="12" />
                  <span>{{ item.stCard.kind === 'narramem' ? '无损展开并开玩' : '送进工坊转叙忆卡' }}</span>
                </button>
              </div>
            </div>
          </article>
        </template>
      </div>

      <!-- ==================== 视图 B：紧凑列表（适合几百张卡极速扫读） ==================== -->
      <div v-else class="nm-surface border rounded-2xl divide-y" style="border-color: var(--border)">
        <div
          v-for="item in pagedCards"
          :key="item.key"
          class="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 hover:bg-white/[0.02]"
        >
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <span
              class="text-[10px] px-2 py-0.5 rounded-full border shrink-0"
              :style="item.kind === 'narramem' ? 'border-color: var(--accent-line); color: var(--accent); background: var(--accent-soft)' : 'border-color: var(--border); color: var(--fg-muted)'"
            >
              {{ item.kind === 'narramem' ? '叙忆' : '酒馆原卡' }}
            </span>
            <span class="font-semibold text-sm truncate" style="color: var(--fg-strong)">{{ item.name }}</span>
            <span class="text-xs truncate hidden sm:inline" style="color: var(--fg-muted)">{{ item.summary }}</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0 text-xs">
            <template v-if="item.kind === 'narramem'">
              <span v-if="item.world.saveCount" class="text-[11px] px-2 py-0.5 rounded nm-soft" style="color: var(--accent)">
                {{ item.world.saveCount }} 存档
              </span>
              <button
                class="px-2.5 py-1 rounded-lg font-semibold cursor-pointer"
                style="background: var(--accent); color: var(--accent-ink)"
                @click="item.world.latestSaveId ? emit('resume-save', item.world.latestSaveId) : emit('start-new-game', item.world.name)"
              >
                {{ item.world.latestSaveId ? '继续' : '开玩' }}
              </button>
              <button
                class="px-2.5 py-1 rounded-lg border cursor-pointer"
                style="border-color: var(--border)"
                @click="emit('open-studio', item.world.name)"
              >
                工坊
              </button>
              <NmPopconfirm
                :title="`删除叙忆角色卡「${item.world.name}」？`"
                desc="仅删除叙忆库内该卡目录，不会删除原版酒馆 PNG。"
                confirm-text="确认删除"
                danger
                @confirm="emit('delete-world', item.world.name)"
              >
                <button
                  class="p-1.5 rounded-lg border cursor-pointer"
                  style="border-color: var(--border); color: var(--danger)"
                  title="删除此卡"
                >
                  <NmIcon name="trash" :size="11" />
                </button>
              </NmPopconfirm>
            </template>
            <template v-else>
              <button
                class="px-2.5 py-1 rounded-lg border cursor-pointer"
                style="border-color: var(--accent-line); color: var(--accent)"
                @click="emit('import-st-card', item.stCard)"
              >
                {{ item.stCard.kind === 'narramem' ? '无损展开' : '转叙忆卡' }}
              </button>
            </template>
          </div>
        </div>
      </div>

      <!-- ==================== 标准页码分页器 ==================== -->
      <nav
        v-if="totalPages > 1"
        data-testid="cards-pagination"
        class="flex flex-wrap items-center justify-center gap-1.5 pt-2 text-xs"
      >
        <button
          data-testid="btn-page-prev"
          class="px-3 py-1.5 rounded-lg border nm-surface cursor-pointer disabled:opacity-40"
          :disabled="currentPage <= 1"
          @click="currentPage = Math.max(1, currentPage - 1)"
        >
          上一页
        </button>

        <template v-for="(p, idx) in pageNumbers" :key="idx">
          <span v-if="p === '...'" class="px-2" style="color: var(--fg-muted)">…</span>
          <button
            v-else
            class="min-w-[32px] px-2.5 py-1.5 rounded-lg border cursor-pointer transition"
            :style="
              currentPage === p
                ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent); font-weight: 600'
                : 'border-color: var(--border); color: var(--fg)'
            "
            @click="currentPage = p"
          >
            {{ p }}
          </button>
        </template>

        <button
          data-testid="btn-page-next"
          class="px-3 py-1.5 rounded-lg border nm-surface cursor-pointer disabled:opacity-40"
          :disabled="currentPage >= totalPages"
          @click="currentPage = Math.min(totalPages, currentPage + 1)"
        >
          下一页
        </button>
      </nav>
    </div>
  </main>
</template>
