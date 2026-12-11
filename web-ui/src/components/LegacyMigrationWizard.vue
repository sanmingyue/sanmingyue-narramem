<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { apiRequest } from '../api/client';
import NmIcon from './NmIcon.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';

export type LegacyStageId = 'basics' | 'lorebook' | 'variables' | 'frontend' | 'finalize';

interface LegacyBasicOpeningItem {
  index: number;
  label: string;
  chars: number;
  estTokens: number;
  preview: string;
  targetFile: string;
  converted: boolean;
  hasOpeningBlock: boolean;
}

interface LegacyLorebookItem {
  index: number;
  title: string;
  keys: string[];
  constant: boolean;
  enabled: boolean;
  chars: number;
  estTokens: number;
  category: 'clean_constant' | 'clean_keyword' | 'legacy_mvu_ejs' | 'disabled';
  preview: string;
  content: string;
  convertedFile: string;
  pendingFile: string;
}

interface LegacyVariableSource {
  id: string;
  sourceKind: 'lorebook' | 'character' | 'pending_file';
  title: string;
  fileRef: string;
  chars: number;
  estTokens: number;
  signals: string[];
  preview: string;
  content: string;
}

interface LegacyFrontendItem {
  id: string;
  kind: 'regex_html' | 'regex_beautify' | 'regex_hide' | 'helper_script';
  name: string;
  regexIndex?: number;
  chars: number;
  estTokens: number;
  pendingFile: string;
  preview: string;
  content: string;
  alreadyInCardRegex: boolean;
}

interface LegacyMigrationPlan {
  hasLegacyRaw: boolean;
  worldName: string;
  sourceName: string;
  totalChars: number;
  totalEstTokens: number;
  isLargeCard: boolean;
  progress: {
    skippedStages: Partial<Record<LegacyStageId, boolean>>;
    completedStages: Partial<Record<LegacyStageId, boolean>>;
    convertedLoreIndices: number[];
  };
  basics: {
    descriptionChars: number;
    descriptionEstTokens: number;
    personalityChars: number;
    scenarioChars: number;
    scenarioEstTokens: number;
    hasLegacyInChar: boolean;
    charFile: string;
    worldFileExists: boolean;
    charFileExists: boolean;
    openings: LegacyBasicOpeningItem[];
  };
  lorebook: {
    total: number;
    cleanCount: number;
    legacyCount: number;
    disabledCount: number;
    convertedCount: number;
    totalEstTokens: number;
    items: LegacyLorebookItem[];
  };
  variables: {
    hasVarsMd: boolean;
    sourceCount: number;
    totalEstTokens: number;
    sources: LegacyVariableSource[];
  };
  frontend: {
    cardRegexCount: number;
    hasCustomPanelFiles: boolean;
    panelFiles: string[];
    items: LegacyFrontendItem[];
  };
  finalize: {
    pendingFiles: string[];
    errorCount: number;
    warningCount: number;
  };
}

const props = defineProps<{
  worldName: string;
  isAiRunning?: boolean;
}>();

const emit = defineEmits<{
  (e: 'run-ai-step', payload: { prompt: string; attachments?: Array<{ name: string; content: string }>; freshContext: boolean }): void;
  (e: 'open-file', path: string): void;
  (e: 'refresh-files'): void;
  (e: 'run-audit'): void;
  (e: 'sync-st'): void;
  (e: 'play-world', worldName: string): void;
  (e: 'toast', msg: string): void;
}>();

const loading = ref(false);
const busy = ref(false);
const plan = ref<LegacyMigrationPlan | null>(null);
const activeStage = ref<LegacyStageId>('basics');

// Stage 1: 基础与开场选择
const pickScenario = ref(true);
const pickCharacter = ref(true);
const selectedOpeningIndices = ref<number[]>([]);

// Stage 2: 世界书筛选与勾选
const loreFilter = ref<'all' | 'clean' | 'legacy' | 'unconverted' | 'disabled'>('all');
const loreSearch = ref('');
const loreDirectMode = ref<'auto' | 'world' | 'lore' | 'character'>('auto');
const selectedLoreIndices = ref<number[]>([]);
const expandedLoreIdx = ref<number | null>(null);

// Stage 3: 变量源勾选
const selectedVarSourceIds = ref<string[]>([]);
const expandedVarId = ref<string | null>(null);

// Stage 4: 前端与正则勾选
const selectedFrontendIds = ref<string[]>([]);
const expandedFrontendId = ref<string | null>(null);

// Stage 5: 清理选项
const removeRawOnCleanup = ref(false);

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function tokenMeterStyle(tokens: number): string {
  if (tokens > 22000) return 'border-color: var(--danger); color: var(--danger)';
  if (tokens > 11000) return 'border-color: var(--accent-line); color: var(--accent)';
  return 'border-color: var(--ok); color: var(--ok)';
}

function tokenMeterHint(tokens: number): string {
  if (tokens > 22000) return '体量偏大，建议拆成更小批次送 AI，避免上下文溢出';
  if (tokens > 11000) return '体量中等，建议先直转纯文本或控制每批 3~5 条';
  return '安全体量，可稳定单步完成';
}

async function loadPlan(preserveSelections = false) {
  if (!props.worldName) {
    plan.value = null;
    return;
  }
  loading.value = true;
  try {
    const res = await apiRequest<{ plan: LegacyMigrationPlan | null }>(
      `/studio/worlds/${encodeURIComponent(props.worldName)}/legacy-plan`,
    );
    plan.value = res.plan || null;
    if (plan.value && !preserveSelections) {
      selectedOpeningIndices.value = plan.value.basics.openings.map((o) => o.index);
      selectedLoreIndices.value = [];
      selectedVarSourceIds.value = plan.value.variables.sources.slice(0, 4).map((s) => s.id);
      selectedFrontendIds.value = [];
    }
  } catch (err: any) {
    emit('toast', `读取老卡分析失败：${err?.message || String(err)}`);
  } finally {
    loading.value = false;
  }
}

defineExpose({ reload: () => loadPlan(true) });

watch(() => props.worldName, () => {
  activeStage.value = 'basics';
  void loadPlan(false);
});

onMounted(() => {
  void loadPlan(false);
});

const stages = computed(() => {
  const p = plan.value;
  if (!p) return [];
  const sk = p.progress.skippedStages || {};
  const done = p.progress.completedStages || {};
  return [
    {
      id: 'basics' as LegacyStageId,
      step: '1',
      label: '基础与开场',
      badge: `${p.basics.openings.length} 开场`,
      status: sk.basics ? 'skipped' : done.basics || (p.basics.charFileExists && p.basics.openings.every((o) => o.converted)) ? 'done' : 'pending',
    },
    {
      id: 'lorebook' as LegacyStageId,
      step: '2',
      label: '世界书',
      badge: `${p.lorebook.convertedCount}/${p.lorebook.total}`,
      status: sk.lorebook ? 'skipped' : p.lorebook.total === 0 || p.lorebook.convertedCount >= p.lorebook.total - p.lorebook.disabledCount ? 'done' : 'pending',
    },
    {
      id: 'variables' as LegacyStageId,
      step: '3',
      label: '变量体系',
      badge: p.variables.hasVarsMd ? '已有变量' : `${p.variables.sourceCount} 处线索`,
      status: sk.variables ? 'skipped' : p.variables.hasVarsMd || p.variables.sourceCount === 0 ? 'done' : 'pending',
    },
    {
      id: 'frontend' as LegacyStageId,
      step: '4',
      label: '前端与正则',
      badge: `${p.frontend.items.length} 项`,
      status: sk.frontend ? 'skipped' : done.frontend || p.frontend.items.length === 0 || p.frontend.cardRegexCount > 0 || p.frontend.hasCustomPanelFiles ? 'done' : 'pending',
    },
    {
      id: 'finalize' as LegacyStageId,
      step: '5',
      label: '体检收尾',
      badge: p.finalize.errorCount > 0 ? `${p.finalize.errorCount} 错` : '就绪',
      status: p.finalize.errorCount === 0 && p.finalize.pendingFiles.length === 0 ? 'done' : 'pending',
    },
  ];
});

// Stage 2 filtered lorebook
const filteredLoreItems = computed(() => {
  const items = plan.value?.lorebook.items || [];
  const q = loreSearch.value.trim().toLowerCase();
  return items.filter((item) => {
    if (loreFilter.value === 'clean' && item.category !== 'clean_constant' && item.category !== 'clean_keyword') return false;
    if (loreFilter.value === 'legacy' && item.category !== 'legacy_mvu_ejs') return false;
    if (loreFilter.value === 'unconverted' && (Boolean(item.convertedFile) || item.category === 'disabled')) return false;
    if (loreFilter.value === 'disabled' && item.category !== 'disabled') return false;
    if (q) {
      const hay = `${item.title} ${item.keys.join(' ')} ${item.preview}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

const selectedLoreTokens = computed(() => {
  const set = new Set(selectedLoreIndices.value);
  return (plan.value?.lorebook.items || [])
    .filter((x) => set.has(x.index))
    .reduce((sum, x) => sum + x.estTokens, 0);
});

const selectedVarTokens = computed(() => {
  const set = new Set(selectedVarSourceIds.value);
  return (plan.value?.variables.sources || [])
    .filter((x) => set.has(x.id))
    .reduce((sum, x) => sum + x.estTokens, 0);
});

const selectedFrontendTokens = computed(() => {
  const set = new Set(selectedFrontendIds.value);
  return (plan.value?.frontend.items || [])
    .filter((x) => set.has(x.id))
    .reduce((sum, x) => sum + x.estTokens, 0);
});

const selectedRegexIndices = computed(() => {
  const set = new Set(selectedFrontendIds.value);
  return (plan.value?.frontend.items || [])
    .filter((x) => set.has(x.id) && x.regexIndex !== undefined)
    .map((x) => x.regexIndex!);
});

function toggleNumber(arr: number[], val: number): number[] {
  return arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];
}

function toggleString(arr: string[], val: string): string[] {
  return arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];
}

function selectAllCleanLore() {
  if (!plan.value) return;
  selectedLoreIndices.value = plan.value.lorebook.items
    .filter((x) => x.category === 'clean_constant' || x.category === 'clean_keyword')
    .map((x) => x.index);
}

function selectNextBatchLore(batchSize = 5) {
  if (!plan.value) return;
  const remaining = plan.value.lorebook.items.filter((x) => !x.convertedFile && x.category !== 'disabled');
  selectedLoreIndices.value = remaining.slice(0, batchSize).map((x) => x.index);
}

async function applyBasicsZeroToken() {
  if (!props.worldName || busy.value) return;
  busy.value = true;
  try {
    const res = await apiRequest<{ written: string[]; plan: LegacyMigrationPlan }>(
      `/studio/worlds/${encodeURIComponent(props.worldName)}/legacy/apply-basics`,
      {
        method: 'POST',
        body: {
          writeScenario: pickScenario.value,
          writeCharacter: pickCharacter.value,
          openingIndices: selectedOpeningIndices.value,
        },
      },
    );
    plan.value = res.plan;
    emit('refresh-files');
    emit('toast', `0 Token 直转完成：写入 ${res.written.length} 份基础/开场文件`);
  } catch (err: any) {
    emit('toast', `直转失败：${err?.message || String(err)}`);
  } finally {
    busy.value = false;
  }
}

function runAiBasics() {
  if (!plan.value) return;
  const openingLabels = plan.value.basics.openings
    .filter((o) => selectedOpeningIndices.value.includes(o.index))
    .map((o) => o.targetFile)
    .join('、');
  emit('run-ai-step', {
    freshContext: true,
    prompt:
      `【分步移植 · 第1步：仅处理基础设定与开场白】\n` +
      `请先阅读《写卡必读》，然后只整理当前卡的世界观（世界.md）、主角色（${plan.value.basics.charFile}）和开场白（${openingLabels || '全部开场白'}）：\n` +
      `1. 统一把玩家称谓规范为 {{user}}，清理残留的旧语法标记（如 EJS/initvar 标签）；\n` +
      `2. 保留原作设定文风与开场白剧情，为开场白规范好 Frontmatter 与时间地点栏；\n` +
      `3. 本步骤**不要**去批量转化世界书其他条目或前端脚本，只完成基础设定与开场白即可。`,
  });
}

async function applyLorebookZeroToken() {
  if (!props.worldName || busy.value || selectedLoreIndices.value.length === 0) return;
  busy.value = true;
  try {
    const res = await apiRequest<{ written: string[]; plan: LegacyMigrationPlan }>(
      `/studio/worlds/${encodeURIComponent(props.worldName)}/legacy/apply-lorebook`,
      {
        method: 'POST',
        body: {
          indices: selectedLoreIndices.value,
          mode: loreDirectMode.value,
        },
      },
    );
    plan.value = res.plan;
    selectedLoreIndices.value = [];
    emit('refresh-files');
    emit('toast', `0 Token 直转成功：已写入 ${res.written.length} 条世界书`);
  } catch (err: any) {
    emit('toast', `批量直转失败：${err?.message || String(err)}`);
  } finally {
    busy.value = false;
  }
}

function runAiLorebookBatch() {
  if (!plan.value || selectedLoreIndices.value.length === 0) return;
  const picked = plan.value.lorebook.items.filter((x) => selectedLoreIndices.value.includes(x.index));
  const attachments = picked.slice(0, 8).map((item) => ({
    name: `世界书#${item.index + 1}_${item.title}.txt`,
    content: `[原常驻=${item.constant ? '是' : '否'} | 原关键词=${item.keys.join(', ') || '无'}]\n${item.content.slice(0, 7500)}`,
  }));
  const listText = picked.map((item) => `- #${item.index + 1}《${item.title}》（${item.chars}字，关键词：${item.keys.join('、') || '常驻'}）`).join('\n');
  emit('run-ai-step', {
    freshContext: true,
    attachments,
    prompt:
      `【分步移植 · 第2步：仅转化勾选的 ${picked.length} 条世界书】\n` +
      `请只处理附件中提供的以下 ${picked.length} 条世界书条目，严格按叙忆规范（type: 世界 / 角色 / 条目，用 Frontmatter tags/当: 替代旧 EJS 条件）落盘为独立 .md 文件：\n${listText}\n\n` +
      `注意：不要去读未勾选的其他世界书条目，也不要动变量.md或前端脚本，只把这 ${picked.length} 条精准写好即可。`,
  });
}

function runAiVariables() {
  if (!plan.value) return;
  const picked = plan.value.variables.sources.filter((x) => selectedVarSourceIds.value.includes(x.id));
  const attachments = picked.slice(0, 4).map((src) => ({
    name: `变量源_${src.title}.txt`,
    content: src.content.slice(0, 7800),
  }));
  const names = picked.map((x) => `- ${x.title}（检出：${x.signals.join('/') || '变量规则'}）`).join('\n');
  emit('run-ai-step', {
    freshContext: true,
    attachments,
    prompt:
      `【分步移植 · 第3步：仅建立 变量.md 与开场 ## 开局】\n` +
      `请先阅读《变量与界面》，根据附件中勾选的以下旧卡变量定义：\n${names || '（请检查角色与开场白中的状态设定）'}\n\n` +
      `任务要求：\n` +
      `1. 提炼出一份干净易读的叙忆 \`变量.md\`（数字/进度条/选项/列表/记录/花名册 + \`## 怎么变\` 记账规则）；\n` +
      `2. 严禁保留 MVU \`<UpdateVariable>\`、\`_.set\` 或 EJS 语法；\n` +
      `3. 同步在默认开场白末尾补齐对应的 \`## 开局\` 初始变量赋值；\n` +
      `4. 完成后运行一次体检确保 \`变量.md\` 0 硬错。不要改写无关世界书条目。`,
  });
}

async function applyRegexZeroToken() {
  if (!props.worldName || busy.value || selectedRegexIndices.value.length === 0) return;
  busy.value = true;
  try {
    const res = await apiRequest<{ imported: number; totalCardRegex: number; plan: LegacyMigrationPlan }>(
      `/studio/worlds/${encodeURIComponent(props.worldName)}/legacy/apply-regex`,
      {
        method: 'POST',
        body: { regexIndices: selectedRegexIndices.value },
      },
    );
    plan.value = res.plan;
    emit('refresh-files');
    emit('toast', `0 Token 迁入成功：新增 ${res.imported} 条卡内正则（正则.json 共 ${res.totalCardRegex} 条）`);
  } catch (err: any) {
    emit('toast', `迁入正则失败：${err?.message || String(err)}`);
  } finally {
    busy.value = false;
  }
}

function runAiFrontendConvert() {
  if (!plan.value || selectedFrontendIds.value.length === 0) return;
  const picked = plan.value.frontend.items.filter((x) => selectedFrontendIds.value.includes(x.id));
  const attachments = picked.slice(0, 3).map((item) => ({
    name: `前端参考_${item.name}.txt`,
    content: item.content.slice(0, 7800),
  }));
  const listText = picked.map((item) => `- ${item.name}（${item.chars}字，类型：${item.kind}）`).join('\n');
  emit('run-ai-step', {
    freshContext: true,
    attachments,
    prompt:
      `【分步移植 · 第4步：仅转化勾选的前端/状态栏】\n` +
      `请先阅读《变量与界面》与当前卡的 \`变量.md\`，只根据附件中勾选的以下旧界面源码，重写为叙忆纯净沙箱面板（\`状态栏.html\` / \`状态栏.css\` / \`状态栏.js\`，通过 \`window.酒馆\` 桥接读写变量，绝不使用 jQuery / TavernHelper / 外部 CDN）：\n${listText}\n\n` +
      `记得在 \`变量.md\` 的 Frontmatter 里声明对应的 \`面板:\` 挂载项，然后跑一次体检确认通过。`,
  });
}

async function markStageSkipped(stageId: LegacyStageId, nextStage: LegacyStageId) {
  if (!props.worldName) return;
  try {
    const res = await apiRequest<{ plan: LegacyMigrationPlan }>(
      `/studio/worlds/${encodeURIComponent(props.worldName)}/legacy/stage-state`,
      {
        method: 'POST',
        body: { skippedStages: { [stageId]: true } },
      },
    );
    plan.value = res.plan;
    activeStage.value = nextStage;
    emit('toast', '已跳过此步，进入下一阶段');
  } catch (err: any) {
    emit('toast', `保存进度失败：${err?.message || String(err)}`);
  }
}

async function doCleanupPending() {
  if (!props.worldName || busy.value) return;
  busy.value = true;
  try {
    const res = await apiRequest<{ removed: string[]; plan: LegacyMigrationPlan | null }>(
      `/studio/worlds/${encodeURIComponent(props.worldName)}/legacy/cleanup`,
      {
        method: 'POST',
        body: { removeRawJson: removeRawOnCleanup.value },
      },
    );
    plan.value = res.plan;
    emit('refresh-files');
    emit('toast', res.removed.length ? `已清理：${res.removed.join('、')}` : '当前没有待清理的临时文件');
  } catch (err: any) {
    emit('toast', `清理失败：${err?.message || String(err)}`);
  } finally {
    busy.value = false;
  }
}

function runAiFixErrorsOnly() {
  emit('run-ai-step', {
    freshContext: true,
    prompt: '【分步移植 · 第5步：仅修复体检硬错误】请运行 `run_audit` 查看全部硬错误，只修复报错的局部位置并重新运行体检直到 0 错，不要改写其他正常文件。',
  });
}
</script>

<template>
  <div data-testid="legacy-migration-wizard" class="flex-1 flex flex-col min-h-0 overflow-hidden">
    <div v-if="loading && !plan" class="flex-1 flex items-center justify-center p-6 text-xs" style="color: var(--fg-muted)">
      正在解析原卡结构并估算各模块 Token…
    </div>

    <div v-else-if="!plan" class="flex-1 flex items-center justify-center p-6">
      <div class="max-w-md nm-surface border rounded-2xl p-6 text-center space-y-2">
        <div class="text-sm font-bold" style="color: var(--fg-strong)">未检测到老卡拆包数据</div>
        <p class="text-xs leading-relaxed" style="color: var(--fg-muted)">
          这张角色卡不含 `_原卡.json`（或已完成移植并清理原卡包），可以直接编辑文件或立即开玩。
        </p>
      </div>
    </div>

    <template v-else>
      <!-- 顶部总览与大卡预警条 -->
      <div class="px-4 py-3 border-b nm-surface shrink-0 space-y-2.5" style="border-color: var(--border)">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-bold text-sm" style="color: var(--fg-strong); font-family: var(--font-prose)">
                老卡分步移植 · {{ plan.sourceName }}
              </span>
              <span
                class="px-2 py-0.5 rounded-full text-[10px] border font-mono"
                :style="plan.isLargeCard ? 'border-color: var(--accent-line); background: var(--accent-soft); color: var(--accent)' : 'border-color: var(--border); color: var(--fg-muted)'"
              >
                全卡约 {{ formatTokens(plan.totalEstTokens) }} tokens · {{ plan.lorebook.total }} 条世界书 · {{ plan.frontend.items.length }} 项脚本
              </span>
            </div>
            <p class="text-[11px] mt-0.5 leading-relaxed" style="color: var(--fg-muted)">
              不再一口气全自动塞爆上下文：按 5 个阶段可视化挑选，纯文本与正则支持 0 Token 确定性直转，复杂逻辑按小批次独立送 AI。
            </p>
          </div>
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer nm-soft shrink-0"
            @click="loadPlan(true)"
          >
            <NmIcon name="refresh" :size="11" />
            <span>刷新进度</span>
          </button>
        </div>

        <!-- 5 步横向进度条 -->
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
          <button
            v-for="s in stages"
            :key="s.id"
            :data-testid="`legacy-stage-${s.id}`"
            class="text-left px-2.5 py-2 rounded-xl border transition cursor-pointer flex items-center justify-between gap-1.5"
            :style="
              activeStage === s.id
                ? 'border-color: var(--accent); background: var(--accent-soft); color: var(--fg-strong)'
                : 'border-color: var(--border); color: var(--fg-muted)'
            "
            @click="activeStage = s.id"
          >
            <div class="min-w-0">
              <div class="text-[11px] font-semibold truncate">{{ s.step }}. {{ s.label }}</div>
              <div class="text-[10px] opacity-75 truncate">{{ s.badge }}</div>
            </div>
            <span
              class="w-2 h-2 rounded-full shrink-0"
              :style="
                s.status === 'done'
                  ? 'background: var(--ok)'
                  : s.status === 'skipped'
                    ? 'background: var(--fg-muted)'
                    : 'background: var(--accent)'
              "
              :title="s.status === 'done' ? '已完成' : s.status === 'skipped' ? '已跳过' : '待处理'"
            ></span>
          </button>
        </div>
      </div>

      <!-- 主内容区 -->
      <div class="flex-1 overflow-y-auto p-4 space-y-4">
        <!-- ==================== STAGE 1: 基础与开场 ==================== -->
        <section v-if="activeStage === 'basics'" class="space-y-3">
          <div class="nm-soft border rounded-xl p-3.5 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-xs font-bold" style="color: var(--fg-strong)">第 1 步 · 基础设定与开场白</h3>
                <p class="text-[11px] mt-0.5" style="color: var(--fg-muted)">
                  优先 0 Token 直接落盘为标准文件；若原文夹杂旧语法或想补全开局栏，再单独点 AI 润色。
                </p>
              </div>
              <div class="flex flex-wrap gap-1.5">
                <button
                  data-testid="btn-legacy-apply-basics"
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                  style="background: var(--ok); color: #0f1013"
                  :disabled="busy"
                  @click="applyBasicsZeroToken"
                >
                  <NmIcon name="check" :size="12" />
                  <span>0 Token 直转所选</span>
                </button>
                <button
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                  style="background: var(--accent); color: var(--accent-ink)"
                  :disabled="isAiRunning"
                  @click="runAiBasics"
                >
                  <NmIcon name="sparkles" :size="12" />
                  <span>AI 润色此步（独立上下文）</span>
                </button>
              </div>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
              <label class="nm-surface border rounded-xl p-2.5 flex items-start gap-2 cursor-pointer">
                <input v-model="pickScenario" type="checkbox" class="mt-0.5" />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-xs" style="color: var(--fg-strong)">世界背景（scenario → 世界.md）</span>
                    <span class="text-[10px] font-mono" style="color: var(--fg-muted)">约 {{ formatTokens(plan.basics.scenarioEstTokens) }} tok</span>
                  </div>
                  <div class="text-[11px] mt-0.5" style="color: var(--fg-muted)">
                    {{ plan.basics.scenarioChars > 0 ? `${plan.basics.scenarioChars} 字` : '原卡未填 scenario' }}
                    · {{ plan.basics.worldFileExists ? '已存在文件' : '待生成' }}
                  </div>
                </div>
              </label>

              <label class="nm-surface border rounded-xl p-2.5 flex items-start gap-2 cursor-pointer">
                <input v-model="pickCharacter" type="checkbox" class="mt-0.5" />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-xs" style="color: var(--fg-strong)">主角色设定（→ {{ plan.basics.charFile }}）</span>
                    <span class="text-[10px] font-mono" style="color: var(--fg-muted)">约 {{ formatTokens(plan.basics.descriptionEstTokens) }} tok</span>
                  </div>
                  <div class="text-[11px] mt-0.5" style="color: var(--fg-muted)">
                    {{ plan.basics.descriptionChars + plan.basics.personalityChars }} 字
                    <span v-if="plan.basics.hasLegacyInChar" style="color: var(--accent)"> · 含旧变量/EJS 标记</span>
                  </div>
                </div>
              </label>
            </div>
          </div>

          <div class="nm-surface border rounded-xl p-3.5 space-y-2">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold" style="color: var(--fg-strong)">
                开场白列表（共 {{ plan.basics.openings.length }} 条，可勾选保留）
              </span>
              <button
                class="text-[11px] underline cursor-pointer"
                style="color: var(--accent)"
                @click="activeStage = 'lorebook'"
              >
                下一步：世界书
              </button>
            </div>

            <div v-if="plan.basics.openings.length === 0" class="text-xs py-2" style="color: var(--fg-muted)">
              原卡没有内置开场白，可稍后在写卡对话中让 AI 生成。
            </div>
            <div v-else class="space-y-1.5">
              <div
                v-for="op in plan.basics.openings"
                :key="op.index"
                class="nm-soft border rounded-lg p-2.5 flex items-start gap-2.5"
              >
                <input
                  type="checkbox"
                  class="mt-0.5"
                  :checked="selectedOpeningIndices.includes(op.index)"
                  @change="selectedOpeningIndices = toggleNumber(selectedOpeningIndices, op.index)"
                />
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="text-xs font-semibold" style="color: var(--fg-strong)">{{ op.targetFile }}</span>
                    <div class="flex items-center gap-1.5 text-[10px]">
                      <span class="font-mono" style="color: var(--fg-muted)">{{ op.chars }} 字 · ~{{ formatTokens(op.estTokens) }} tok</span>
                      <span v-if="op.converted" class="px-1.5 py-0.5 rounded border" style="border-color: var(--ok); color: var(--ok)">已落盘</span>
                      <button
                        v-if="op.converted"
                        class="underline cursor-pointer"
                        style="color: var(--accent)"
                        @click="emit('open-file', op.targetFile)"
                      >
                        打开编辑
                      </button>
                    </div>
                  </div>
                  <p class="text-[11px] line-clamp-2" style="color: var(--fg-muted)">{{ op.preview }}</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- ==================== STAGE 2: 世界书条目 ==================== -->
        <section v-else-if="activeStage === 'lorebook'" class="space-y-3">
          <div class="nm-soft border rounded-xl p-3.5 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-xs font-bold" style="color: var(--fg-strong)">
                  第 2 步 · 世界书条目（共 {{ plan.lorebook.total }} 条 · 纯文本 {{ plan.lorebook.cleanCount }} · 含旧脚本 {{ plan.lorebook.legacyCount }}）
                </h3>
                <p class="text-[11px] mt-0.5" style="color: var(--fg-muted)">
                  纯文本条目推荐直接 0 Token 批量导入；含 EJS/MVU 逻辑或想精简重写的条目，每次勾选 3~5 条送 AI 转化最稳。
                </p>
              </div>
              <button
                class="text-[11px] underline cursor-pointer shrink-0"
                style="color: var(--accent)"
                @click="activeStage = 'variables'"
              >
                下一步：变量体系
              </button>
            </div>

            <!-- 筛选与快捷选择 -->
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                v-for="tab in ([
                  { id: 'all', label: `全部 (${plan.lorebook.total})` },
                  { id: 'clean', label: `纯文本 (${plan.lorebook.cleanCount})` },
                  { id: 'legacy', label: `含 MVU/EJS (${plan.lorebook.legacyCount})` },
                  { id: 'unconverted', label: '未转化' },
                  { id: 'disabled', label: `已禁用 (${plan.lorebook.disabledCount})` },
                ] as const)"
                :key="tab.id"
                class="px-2 py-1 rounded-md text-[11px] border cursor-pointer"
                :style="loreFilter === tab.id ? 'border-color: var(--accent); background: var(--accent-soft); color: var(--accent)' : 'border-color: var(--border); color: var(--fg-muted)'"
                @click="loreFilter = tab.id"
              >
                {{ tab.label }}
              </button>
              <input
                v-model="loreSearch"
                placeholder="搜条目标题或关键词…"
                class="flex-1 min-w-[140px] nm-surface border rounded-md px-2 py-1 text-[11px]"
              />
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-1 border-t" style="border-color: var(--border)">
              <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                <button class="px-2 py-1 rounded-md border nm-surface cursor-pointer" @click="selectAllCleanLore">勾选全部纯文本</button>
                <button class="px-2 py-1 rounded-md border nm-surface cursor-pointer" @click="selectNextBatchLore(5)">选下一批 5 条</button>
                <button
                  v-if="selectedLoreIndices.length > 0"
                  class="px-2 py-1 rounded-md border nm-surface cursor-pointer"
                  style="color: var(--fg-muted)"
                  @click="selectedLoreIndices = []"
                >
                  清空勾选
                </button>
                <span
                  v-if="selectedLoreIndices.length > 0"
                  class="px-2 py-0.5 rounded-full border text-[10px] font-mono"
                  :style="tokenMeterStyle(selectedLoreTokens)"
                >
                  已选 {{ selectedLoreIndices.length }} 条 · 约 {{ formatTokens(selectedLoreTokens) }} tok（{{ tokenMeterHint(selectedLoreTokens) }}）
                </span>
              </div>

              <div class="flex flex-wrap items-center gap-1.5">
                <select v-model="loreDirectMode" class="nm-surface border rounded-md px-2 py-1 text-[11px]">
                  <option value="auto">直转类型：按原卡常驻/关键词</option>
                  <option value="world">全部常驻 (type: 世界)</option>
                  <option value="lore">全部按词触发 (type: 条目)</option>
                  <option value="character">全部作为角色 (type: 角色)</option>
                </select>
                <button
                  data-testid="btn-legacy-apply-lorebook"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                  style="background: var(--ok); color: #0f1013"
                  :disabled="busy || selectedLoreIndices.length === 0"
                  @click="applyLorebookZeroToken"
                >
                  <NmIcon name="check" :size="11" />
                  <span>0 Token 直转所选</span>
                </button>
                <button
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                  style="background: var(--accent); color: var(--accent-ink)"
                  :disabled="isAiRunning || selectedLoreIndices.length === 0"
                  @click="runAiLorebookBatch"
                >
                  <NmIcon name="sparkles" :size="11" />
                  <span>AI 精转所选</span>
                </button>
              </div>
            </div>
          </div>

          <div v-if="filteredLoreItems.length === 0" class="text-xs text-center py-6 nm-surface border rounded-xl" style="color: var(--fg-muted)">
            当前筛选条件下没有世界书条目。
          </div>
          <div v-else class="space-y-1.5">
            <div
              v-for="item in filteredLoreItems"
              :key="item.index"
              class="nm-surface border rounded-xl p-2.5 space-y-1.5"
            >
              <div class="flex items-start gap-2">
                <input
                  type="checkbox"
                  class="mt-0.5"
                  :checked="selectedLoreIndices.includes(item.index)"
                  @change="selectedLoreIndices = toggleNumber(selectedLoreIndices, item.index)"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center justify-between gap-1.5">
                    <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                      <span class="font-mono text-[10px] opacity-60">#{{ item.index + 1 }}</span>
                      <span class="text-xs font-semibold truncate" style="color: var(--fg-strong)">{{ item.title }}</span>
                      <span
                        class="px-1.5 py-0.5 rounded text-[10px] border"
                        :style="
                          item.category === 'legacy_mvu_ejs'
                            ? 'border-color: var(--accent-line); color: var(--accent)'
                            : item.category === 'disabled'
                              ? 'border-color: var(--border); color: var(--fg-muted)'
                              : 'border-color: var(--border); color: var(--fg)'
                        "
                      >
                        {{
                          item.category === 'legacy_mvu_ejs'
                            ? '含 MVU/EJS'
                            : item.category === 'disabled'
                              ? '原卡已禁用'
                              : item.constant
                                ? '常驻'
                                : '关键词'
                        }}
                      </span>
                      <span v-if="item.convertedFile" class="px-1.5 py-0.5 rounded text-[10px] border" style="border-color: var(--ok); color: var(--ok)">
                        已转化
                      </span>
                    </div>
                    <div class="flex items-center gap-2 text-[10px] shrink-0">
                      <span class="font-mono" style="color: var(--fg-muted)">{{ item.chars }} 字 · ~{{ formatTokens(item.estTokens) }} tok</span>
                      <button
                        v-if="item.convertedFile"
                        class="underline cursor-pointer"
                        style="color: var(--accent)"
                        @click="emit('open-file', item.convertedFile)"
                      >
                        编辑
                      </button>
                      <button
                        class="underline cursor-pointer"
                        style="color: var(--fg-muted)"
                        @click="expandedLoreIdx = expandedLoreIdx === item.index ? null : item.index"
                      >
                        {{ expandedLoreIdx === item.index ? '收起' : '看原文' }}
                      </button>
                    </div>
                  </div>
                  <div v-if="item.keys.length > 0" class="text-[10px] mt-0.5 truncate" style="color: var(--fg-muted)">
                    关键词：{{ item.keys.join('、') }}
                  </div>
                  <p v-if="expandedLoreIdx !== item.index" class="text-[11px] mt-1 line-clamp-1" style="color: var(--fg-muted)">
                    {{ item.preview }}
                  </p>
                  <pre
                    v-else
                    class="mt-2 p-2.5 rounded-lg nm-soft border text-[11px] whitespace-pre-wrap max-h-60 overflow-y-auto font-mono"
                  >{{ item.content }}</pre>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- ==================== STAGE 3: 变量体系 ==================== -->
        <section v-else-if="activeStage === 'variables'" class="space-y-3">
          <div class="nm-soft border rounded-xl p-3.5 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-xs font-bold" style="color: var(--fg-strong)">
                  第 3 步 · 变量体系（MVU / EJS → 叙忆 变量.md）
                </h3>
                <p class="text-[11px] mt-0.5" style="color: var(--fg-muted)">
                  只勾选真正定义变量与规则的条目发给 AI，不要把无关设定塞进去；纯文字卡可直接跳过本步。
                </p>
              </div>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-if="plan.variables.hasVarsMd"
                  class="px-2.5 py-1.5 rounded-lg border text-xs nm-surface cursor-pointer"
                  @click="emit('open-file', '变量.md')"
                >
                  编辑 变量.md
                </button>
                <button
                  class="px-2.5 py-1.5 rounded-lg border text-xs nm-surface cursor-pointer"
                  @click="markStageSkipped('variables', 'frontend')"
                >
                  无需变量 · 跳过
                </button>
                <button
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
                  style="background: var(--accent); color: var(--accent-ink)"
                  :disabled="isAiRunning || selectedVarSourceIds.length === 0"
                  @click="runAiVariables"
                >
                  <NmIcon name="sparkles" :size="12" />
                  <span>AI 生成 变量.md（仅送勾选）</span>
                </button>
              </div>
            </div>

            <div v-if="selectedVarSourceIds.length > 0" class="flex items-center gap-2 text-[10px]">
              <span class="px-2 py-0.5 rounded-full border font-mono" :style="tokenMeterStyle(selectedVarTokens)">
                已选 {{ selectedVarSourceIds.length }} 处线索 · 约 {{ formatTokens(selectedVarTokens) }} tok（{{ tokenMeterHint(selectedVarTokens) }}）
              </span>
            </div>
          </div>

          <div v-if="plan.variables.sources.length === 0" class="nm-surface border rounded-xl p-5 text-center space-y-2">
            <div class="text-xs font-semibold" style="color: var(--fg-strong)">未检测到旧 MVU / EJS 变量代码</div>
            <p class="text-[11px]" style="color: var(--fg-muted)">这张老卡看起来是纯文字卡，无需变量也可以直接开玩，点「下一步」即可。</p>
            <button
              class="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
              style="background: var(--accent); color: var(--accent-ink)"
              @click="activeStage = 'frontend'"
            >
              进入第 4 步：前端与正则
            </button>
          </div>
          <div v-else class="space-y-1.5">
            <div
              v-for="src in plan.variables.sources"
              :key="src.id"
              class="nm-surface border rounded-xl p-2.5 space-y-1.5"
            >
              <div class="flex items-start gap-2">
                <input
                  type="checkbox"
                  class="mt-0.5"
                  :checked="selectedVarSourceIds.includes(src.id)"
                  @change="selectedVarSourceIds = toggleString(selectedVarSourceIds, src.id)"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <span class="text-xs font-semibold" style="color: var(--fg-strong)">{{ src.title }}</span>
                      <span
                        v-for="sig in src.signals"
                        :key="sig"
                        class="px-1.5 py-0.5 rounded text-[10px] border font-mono"
                        style="border-color: var(--accent-line); color: var(--accent)"
                      >
                        {{ sig }}
                      </span>
                    </div>
                    <div class="flex items-center gap-2 text-[10px]">
                      <span class="font-mono" style="color: var(--fg-muted)">{{ src.chars }} 字 · ~{{ formatTokens(src.estTokens) }} tok</span>
                      <button
                        class="underline cursor-pointer"
                        style="color: var(--fg-muted)"
                        @click="expandedVarId = expandedVarId === src.id ? null : src.id"
                      >
                        {{ expandedVarId === src.id ? '收起' : '看原文' }}
                      </button>
                    </div>
                  </div>
                  <p v-if="expandedVarId !== src.id" class="text-[11px] mt-1 line-clamp-2" style="color: var(--fg-muted)">
                    {{ src.preview }}
                  </p>
                  <pre
                    v-else
                    class="mt-2 p-2.5 rounded-lg nm-soft border text-[11px] whitespace-pre-wrap max-h-60 overflow-y-auto font-mono"
                  >{{ src.content }}</pre>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- ==================== STAGE 4: 前端与正则 ==================== -->
        <section v-else-if="activeStage === 'frontend'" class="space-y-3">
          <div class="nm-soft border rounded-xl p-3.5 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-xs font-bold" style="color: var(--fg-strong)">
                  第 4 步 · 前端状态栏与卡内正则（共 {{ plan.frontend.items.length }} 项）
                </h3>
                <p class="text-[11px] mt-0.5" style="color: var(--fg-muted)">
                  两条路线自由选：① 勾选原卡正则，0 Token 直接迁入 `正则.json` 由叙忆原生沙箱渲染；② 勾选单个状态栏/脚本送 AI 重写为叙忆 `window.酒馆` 面板。
                </p>
              </div>
              <div class="flex flex-wrap gap-1.5">
                <button
                  class="px-2.5 py-1.5 rounded-lg border text-xs nm-surface cursor-pointer"
                  @click="markStageSkipped('frontend', 'finalize')"
                >
                  跳过此步
                </button>
                <button
                  data-testid="btn-legacy-apply-regex"
                  class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
                  style="background: var(--ok); color: #0f1013"
                  :disabled="busy || selectedRegexIndices.length === 0"
                  @click="applyRegexZeroToken"
                >
                  <NmIcon name="check" :size="12" />
                  <span>0 Token 迁入卡内正则 ({{ selectedRegexIndices.length }})</span>
                </button>
                <button
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
                  style="background: var(--accent); color: var(--accent-ink)"
                  :disabled="isAiRunning || selectedFrontendIds.length === 0"
                  @click="runAiFrontendConvert"
                >
                  <NmIcon name="sparkles" :size="12" />
                  <span>AI 重写为叙忆面板</span>
                </button>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 text-[10px]">
              <span v-if="plan.frontend.cardRegexCount > 0" class="px-2 py-0.5 rounded border" style="border-color: var(--ok); color: var(--ok)">
                正则.json 已有 {{ plan.frontend.cardRegexCount }} 条卡内正则
              </span>
              <span v-if="plan.frontend.panelFiles.length > 0" class="px-2 py-0.5 rounded border" style="border-color: var(--ok); color: var(--ok)">
                已有面板文件：{{ plan.frontend.panelFiles.join('、') }}
              </span>
              <span
                v-if="selectedFrontendIds.length > 0"
                class="px-2 py-0.5 rounded-full border font-mono"
                :style="tokenMeterStyle(selectedFrontendTokens)"
              >
                已选 {{ selectedFrontendIds.length }} 项 · 约 {{ formatTokens(selectedFrontendTokens) }} tok（{{ tokenMeterHint(selectedFrontendTokens) }}）
              </span>
            </div>
          </div>

          <div v-if="plan.frontend.items.length === 0" class="nm-surface border rounded-xl p-5 text-center space-y-2">
            <div class="text-xs font-semibold" style="color: var(--fg-strong)">原卡未携带正则美化或酒馆助手脚本</div>
            <button
              class="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
              style="background: var(--accent); color: var(--accent-ink)"
              @click="activeStage = 'finalize'"
            >
              进入第 5 步：体检收尾
            </button>
          </div>
          <div v-else class="space-y-1.5">
            <div
              v-for="item in plan.frontend.items"
              :key="item.id"
              class="nm-surface border rounded-xl p-2.5 space-y-1.5"
            >
              <div class="flex items-start gap-2">
                <input
                  type="checkbox"
                  class="mt-0.5"
                  :checked="selectedFrontendIds.includes(item.id)"
                  @change="selectedFrontendIds = toggleString(selectedFrontendIds, item.id)"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <span class="text-xs font-semibold" style="color: var(--fg-strong)">{{ item.name }}</span>
                      <span class="px-1.5 py-0.5 rounded text-[10px] border" style="border-color: var(--border); color: var(--fg-muted)">
                        {{
                          item.kind === 'regex_html'
                            ? '正则 HTML 状态栏'
                            : item.kind === 'regex_hide'
                              ? '正则隐藏清洗'
                              : item.kind === 'regex_beautify'
                                ? '正则美化'
                                : '酒馆助手 JS 脚本'
                        }}
                      </span>
                      <span v-if="item.alreadyInCardRegex" class="px-1.5 py-0.5 rounded text-[10px] border" style="border-color: var(--ok); color: var(--ok)">
                        已迁入正则.json
                      </span>
                    </div>
                    <div class="flex items-center gap-2 text-[10px]">
                      <span class="font-mono" style="color: var(--fg-muted)">{{ item.chars }} 字 · ~{{ formatTokens(item.estTokens) }} tok</span>
                      <button
                        class="underline cursor-pointer"
                        style="color: var(--fg-muted)"
                        @click="expandedFrontendId = expandedFrontendId === item.id ? null : item.id"
                      >
                        {{ expandedFrontendId === item.id ? '收起' : '看源码' }}
                      </button>
                    </div>
                  </div>
                  <p v-if="expandedFrontendId !== item.id" class="text-[11px] mt-1 line-clamp-1 font-mono" style="color: var(--fg-muted)">
                    {{ item.preview }}
                  </p>
                  <pre
                    v-else
                    class="mt-2 p-2.5 rounded-lg nm-soft border text-[11px] whitespace-pre-wrap max-h-60 overflow-y-auto font-mono"
                  >{{ item.content }}</pre>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- ==================== STAGE 5: 体检收尾 ==================== -->
        <section v-else class="space-y-3">
          <div class="nm-soft border rounded-xl p-4 space-y-3">
            <h3 class="text-xs font-bold" style="color: var(--fg-strong)">第 5 步 · 清理残留、全卡体检与同步开玩</h3>

            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div class="nm-surface border rounded-xl p-3">
                <div class="text-[11px]" style="color: var(--fg-muted)">待转化目录残留</div>
                <div class="text-base font-bold mt-1" :style="plan.finalize.pendingFiles.length ? 'color: var(--accent)' : 'color: var(--ok)'">
                  {{ plan.finalize.pendingFiles.length }} 份
                </div>
              </div>
              <div class="nm-surface border rounded-xl p-3">
                <div class="text-[11px]" style="color: var(--fg-muted)">全卡体检硬错误</div>
                <div class="text-base font-bold mt-1" :style="plan.finalize.errorCount > 0 ? 'color: var(--danger)' : 'color: var(--ok)'">
                  {{ plan.finalize.errorCount }} 处
                </div>
              </div>
              <div class="nm-surface border rounded-xl p-3">
                <div class="text-[11px]" style="color: var(--fg-muted)">建议提醒</div>
                <div class="text-base font-bold mt-1" style="color: var(--fg-strong)">
                  {{ plan.finalize.warningCount }} 条
                </div>
              </div>
            </div>

            <div v-if="plan.finalize.pendingFiles.length > 0" class="nm-surface border rounded-xl p-3 space-y-1.5">
              <div class="text-[11px] font-semibold" style="color: var(--fg-strong)">`_待转化/` 中剩余文件</div>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="pf in plan.finalize.pendingFiles"
                  :key="pf"
                  class="px-2 py-0.5 rounded border text-[10px] nm-soft cursor-pointer"
                  @click="emit('open-file', pf)"
                >
                  {{ pf }}
                </button>
              </div>
            </div>

            <label class="flex items-center gap-2 text-[11px] cursor-pointer" style="color: var(--fg-muted)">
              <input v-model="removeRawOnCleanup" type="checkbox" />
              <span>清理时一并删除 `_原卡.json` 与 `_导入报告.json`（默认保留留底）</span>
            </label>

            <div class="flex flex-wrap gap-2 pt-1">
              <NmPopconfirm
                title="清理移植临时文件？"
                desc="将移除 _待转化/ 目录与移植进度记录，不影响已转化好的叙忆卡片文件。"
                confirm-text="确认清理"
                @confirm="doCleanupPending"
              >
                <button
                  data-testid="btn-legacy-cleanup"
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs nm-surface cursor-pointer"
                  :disabled="busy"
                >
                  <NmIcon name="trash" :size="12" />
                  <span>清理临时文件</span>
                </button>
              </NmPopconfirm>

              <button
                class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs nm-surface cursor-pointer"
                @click="emit('run-audit')"
              >
                <NmIcon name="shield" :size="12" />
                <span>查看全卡体检</span>
              </button>

              <button
                v-if="plan.finalize.errorCount > 0"
                class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                style="background: var(--accent); color: var(--accent-ink)"
                :disabled="isAiRunning"
                @click="runAiFixErrorsOnly"
              >
                <NmIcon name="sparkles" :size="12" />
                <span>AI 仅修硬错误</span>
              </button>

              <button
                class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs nm-surface cursor-pointer"
                @click="emit('sync-st')"
              >
                <NmIcon name="sparkles" :size="12" style="color: var(--accent)" />
                <span>同步到酒馆卡库</span>
              </button>

              <button
                class="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                style="background: var(--accent); color: var(--accent-ink)"
                @click="emit('play-world', worldName)"
              >
                <NmIcon name="play" :size="12" />
                <span>立即开玩</span>
              </button>
            </div>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>
