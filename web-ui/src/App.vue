<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import brandEmblemUrl from './assets/brand-emblem.webp';
import heroTavernUrl from './assets/hero-tavern-vignette.webp';
import { apiRequest, streamNdjson } from './api/client';
import CardHost, { type PanelShortcutButton } from './components/CardHost.vue';
import CardStudio from './components/CardStudio.vue';
import CardsLibraryView, {
  type ActiveCardGroup,
  type SaveSummaryBrief,
  type StLibraryCardItem,
  type WorldSummaryItem,
} from './components/CardsLibraryView.vue';
import ChannelManager from './components/ChannelManager.vue';
import GenericStatusBar, { type GenericVarSchema } from './components/GenericStatusBar.vue';
import LifecycleDrawer from './components/LifecycleDrawer.vue';
import NmIcon from './components/NmIcon.vue';
import PersonaManager, { type PersonaCardItem, type PersonasPayload, type StNativePersonaItem } from './components/PersonaManager.vue';
import PresetManager, { type PresetSummaryItem } from './components/PresetManager.vue';
import PromptPreviewModal from './components/PromptPreviewModal.vue';
import RegexHtmlFrame from './components/RegexHtmlFrame.vue';
import NmAlert from './components/ui/NmAlert.vue';
import NmModal from './components/ui/NmModal.vue';
import NmPopconfirm from './components/ui/NmPopconfirm.vue';
import NmToastHost, { type ToastItem } from './components/ui/NmToastHost.vue';
import NmTooltip from './components/ui/NmTooltip.vue';
import { audioEngine } from './utils/audio-engine';
import { getCachedIllusBlob, makeIllusCacheKey, putCachedIllusBlob } from './utils/illus-db';
import {
  runDisplayRegexOnLatestTurn,
  runPreSendUserScripts,
  scrubHistoryForReading,
  type FrontendRegexScript,
  type FrontendUserScript,
} from './utils/regex-runtime';
import {
  hideStreamingBodySignals,
  renderStyledBlocks,
  splitBodyParagraphs,
  splitParagraphSentences,
  splitStampAndBody,
  tokenizeProseInline,
  type FrontendBodyStyleRule,
} from './utils/text-format';

interface KernelStatus {
  plugin?: { id: string; name: string; version: string };
  pluginVersion?: string;
  pluginCommit?: string;
  takeover: { enabled: boolean; mode: string; integrity: string; hasSentinel: boolean; hasBackup: boolean };
  escapeRoutes?: { classic: string; nativeQuery: string; parallelApp: string };
}

interface UpdateCheckInfo {
  ok: boolean;
  repo: string;
  branch: string;
  currentVersion: string;
  currentCommit: string;
  currentCommitShort: string;
  currentBuiltAt: string;
  latestVersion: string;
  latestCommit: string;
  latestCommitShort: string;
  latestMessage: string;
  latestBuiltAt: string;
  hasUpdate: boolean;
  updateMethod: 'git' | 'archive';
  checkedAt: string;
  error?: string;
}

type WorldSummary = WorldSummaryItem;
type SaveItem = SaveSummaryBrief;

interface TurnItem {
  turn: number;
  input: string;
  body: string;
  versions: number | { current: number; list: Array<{ nth: number; file: string; model?: string; elapsedMs?: number }> };
  at?: number;
}

interface CardFaceMeta {
  index: number;
  name: string;
  spot: string;
}

// 主工作区三核心视图（对话 / 角色卡 / 预设）+ 设置；「角色卡工坊」为独立整页替换，不与日常聊天混在一页
const nav = ref<'play' | 'cards' | 'presets' | 'settings'>('play');
const inStudioPage = ref(false);
const studioTargetWorld = ref('');
const studioInitialPrompt = ref('');

const audioMuted = ref(false);
const bodyStyles = ref<FrontendBodyStyleRule[]>([]);
const panelButtonsMap = ref<Record<string, PanelShortcutButton[]>>({});
const tailHostRefs = ref<Record<string, InstanceType<typeof CardHost> | null>>({});
const editingTurn = ref<number | null>(null);
const editingBodyDraft = ref('');

// 视觉主题与阅读排版令牌（适配 1080p / 2K / 手机）
const theme = ref<'ink' | 'warm' | 'paper' | 'auto'>(
  (localStorage.getItem('nm_theme') as 'ink' | 'warm' | 'paper' | 'auto') || 'ink',
);
const fontSize = ref<number>(Number(localStorage.getItem('nm_font') || 16.5));
const lineHeight = ref<number>(Number(localStorage.getItem('nm_lh') || 1.92));
const readWidth = ref<number>(Number(localStorage.getItem('nm_readw') || 760));

const viewportW = ref<number>(typeof window !== 'undefined' ? window.innerWidth : 1440);
const isMobile = computed(() => viewportW.value < 960);
const showLeftSidebar = ref(true);
const showDrawer = ref(typeof window !== 'undefined' ? window.innerWidth >= 1024 : true);
const showJumpBottom = ref(false);
const saveSearch = ref('');
const showPromptPreview = ref(false);
const pendingTakeoverAction = ref<'enable' | 'disable' | null>(null);

const kernel = ref<KernelStatus | null>(null);
const updateInfo = ref<UpdateCheckInfo | null>(null);
const checkingUpdate = ref(false);
const applyingUpdate = ref(false);
const updateAppliedNotice = ref('');
const worlds = ref<WorldSummary[]>([]);
const stLibraryCards = ref<StLibraryCardItem[]>([]);
const saves = ref<SaveItem[]>([]);
const activeCards = ref<ActiveCardGroup[]>([]);
const saveViewMode = ref<'grouped' | 'recent'>('grouped');
const collapsedCardGroups = ref<Record<string, boolean>>({});
const saveListLimit = ref(20);
const renamingSaveId = ref('');
const renameDraft = ref('');
const stPresets = ref<PresetSummaryItem[]>([]);
const engineInfo = ref<any>(null);
const activeRegexScripts = ref<FrontendRegexScript[]>([]);
const activeUserScripts = ref<FrontendUserScript[]>([]);
const rawPlainViewTurn = ref<number | null>(null);
const codeViewTurn = ref<number | null>(null);
const codeViewTab = ref<'rendered' | 'raw'>('rendered');

const currentSaveId = ref('');
const saveConfig = ref<{ worldBook: string; userRole: string } | null>(null);
const turns = ref<TurnItem[]>([]);
const visibleLimit = ref(35);
const sceneText = ref('');
const varsObj = ref<Record<string, unknown>>({});
const varSchema = ref<GenericVarSchema | null>(null);
const characters = ref<Array<{ name: string; content: string; present: boolean }>>([]);
const staleList = ref<Array<{ turn: number; why: string }>>([]);
const cardFaces = ref<CardFaceMeta[]>([]);
const fullscreenPanel = ref<CardFaceMeta | null>(null);

const showNewGameModal = ref(false);
const drawerRef = ref<InstanceType<typeof LifecycleDrawer> | null>(null);

const inputText = ref('');
const selectedStPreset = ref('');
const mutedIds = ref<string[]>([]);
const unmutedIds = ref<string[]>([]);
const isGenerating = ref(false);
const streamingBody = ref('');
const streamingThink = ref('');
const phaseText = ref('');
const errorBanner = ref('');

// L2 堆栈式 Toast
const toasts = ref<ToastItem[]>([]);
let nextToastId = 1;

// 划句模式与镜头工具
const pickMode = ref(false);
const selectedQuote = ref<{ turn: number; text: string } | null>(null);
const lensWords = ref(700);
const lensHerChar = ref('');

// 楼层插画缓存
const turnIllusUrls = ref<Record<string, { url: string; seed: number; caption?: string }[]>>({});
const drawingTurn = ref<number | null>(null);

// 用户人设 / 我的身份卡
const personaRoles = ref<PersonaCardItem[]>([]);
const defaultPersonaName = ref('');
const stNativePersonas = ref<StNativePersonaItem[]>([]);

// 新建对话表单
const newWorld = ref('');
const newRole = ref('沈渡');
const newRoleSource = ref(''); // '' | 'narramem:<name>' | 'st:<avatarKey>'
const newRoleMode = ref<'character' | 'narrator'>('character');
const newRoleSummary = ref('');
const newRoleBody = ref('');
const newOpening = ref('');

// NovelAI 生图设置
const naiConfig = ref<any>({
  model: 'nai-diffusion-4-5-full',
  width: 832,
  height: 1216,
  steps: 28,
  scale: 6.5,
  artistPrefix: '',
  negativePrompt: '',
  token: '',
  hasToken: false,
  tokenSource: 'none',
});
const naiWarning = ref('');
const naiQuotaText = ref('');

// 老卡 PNG 导入诊断报告（L5 Modal）
const importReport = ref<{
  worldName: string;
  readyToPlay?: boolean;
  stats?: Record<string, number>;
  legacyNotes: string[];
} | null>(null);

const scrollEl = ref<HTMLElement | null>(null);
const inputAreaRef = ref<HTMLTextAreaElement | null>(null);

const allPanelButtons = computed(() =>
  Object.values(panelButtonsMap.value)
    .flat()
    .filter((b) => b.visible),
);

const filteredSaves = computed(() => {
  const q = saveSearch.value.trim().toLowerCase();
  if (!q) return saves.value;
  return saves.value.filter(
    (s) =>
      s.saveId.toLowerCase().includes(q) ||
      (s.displayName || '').toLowerCase().includes(q) ||
      s.worldBook.toLowerCase().includes(q) ||
      s.userRole.toLowerCase().includes(q),
  );
});

const filteredActiveCards = computed(() => {
  const q = saveSearch.value.trim().toLowerCase();
  if (!q) return activeCards.value;
  return activeCards.value
    .map((grp) => {
      if (grp.worldName.toLowerCase().includes(q)) return grp;
      const matched = grp.saves.filter(
        (s) =>
          s.saveId.toLowerCase().includes(q) ||
          (s.displayName || '').toLowerCase().includes(q) ||
          s.userRole.toLowerCase().includes(q),
      );
      return matched.length > 0 ? { ...grp, saves: matched } : null;
    })
    .filter((x): x is ActiveCardGroup => Boolean(x));
});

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

const selectedPresetObj = computed(() => stPresets.value.find((p) => p.name === selectedStPreset.value) || null);
const activeConflictCount = computed(() => {
  const list = selectedPresetObj.value?.conflicts || [];
  return list.filter((c) => !unmutedIds.value.includes(c.identifier)).length;
});
const selectedWorldObj = computed(() => worlds.value.find((w) => w.name === newWorld.value) || null);
const visibleTurns = computed(() =>
  turns.value.length > visibleLimit.value ? turns.value.slice(-visibleLimit.value) : turns.value,
);
const hiddenTurnCount = computed(() => Math.max(0, turns.value.length - visibleTurns.value.length));
const presentNpcNames = computed(() => characters.value.filter((c) => c.present).map((c) => c.name));

const latestTurnRegexView = computed(() => {
  if (visibleTurns.value.length === 0) return null;
  const last = visibleTurns.value[visibleTurns.value.length - 1]!;
  const hasRenderScripts = activeUserScripts.value.some((s) => s.enabled && s.hook === 'render-latest' && s.code.trim());
  const postDisplayScripts = activeUserScripts.value.filter((s) => s.enabled && s.hook === 'post-display');
  const res = runDisplayRegexOnLatestTurn(last.body, activeRegexScripts.value, {
    user: saveConfig.value?.userRole || '玩家',
    char: presentNpcNames.value[0] || saveConfig.value?.worldBook || '角色',
    depth: 0,
    postDisplayScripts,
  });
  return {
    turn: last.turn,
    result: res,
    useSandbox: res.hasRichHtml || hasRenderScripts,
  };
});

function getTurnTextForProse(t: TurnItem, isLatest: boolean): string {
  if (!isLatest) {
    // 非最新楼层：永远只渲染纯净清洗后的文本，零重型正则与零样式卡顿
    return scrubHistoryForReading(t.body);
  }
  const lv = latestTurnRegexView.value;
  if (lv && lv.turn === t.turn && rawPlainViewTurn.value !== t.turn && lv.result.changed && !lv.useSandbox) {
    return lv.result.output;
  }
  return scrubHistoryForReading(t.body);
}

function getLatestCodeSource(t: TurnItem): string {
  const lv = latestTurnRegexView.value;
  if (codeViewTab.value === 'rendered' && lv && lv.turn === t.turn && lv.result.output) {
    return lv.result.output;
  }
  return t.body || '';
}

function toggleCodeView(turnNum: number) {
  if (codeViewTurn.value === turnNum) {
    codeViewTurn.value = null;
  } else {
    codeViewTurn.value = turnNum;
    const lv = latestTurnRegexView.value;
    codeViewTab.value = lv && lv.turn === turnNum && lv.result.changed ? 'rendered' : 'raw';
  }
}

async function copyTurnCode(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    showToast('已复制源码到剪贴板', 'success');
  } catch {
    showToast('复制失败，请手动选中复制', 'warning');
  }
}

async function refreshExtensions() {
  try {
    const rxQs = new URLSearchParams();
    if (selectedStPreset.value) rxQs.set('preset', selectedStPreset.value);
    if (saveConfig.value?.worldBook) rxQs.set('world', saveConfig.value.worldBook);
    const scQs = saveConfig.value?.worldBook ? `?world=${encodeURIComponent(saveConfig.value.worldBook)}` : '';
    const [rxRes, scRes] = await Promise.all([
      apiRequest<any>(`/extensions/regex?${rxQs.toString()}`).catch(() => ({ scripts: [] })),
      apiRequest<any>(`/extensions/scripts${scQs}`).catch(() => ({ scripts: [] })),
    ]);
    activeRegexScripts.value = rxRes.scripts || [];
    activeUserScripts.value = scRes.scripts || [];
  } catch {
    // ignore
  }
}

const tailPanels = computed(() => cardFaces.value.filter((p) => p.spot === '正文尾' || !p.spot));
const drawerPanels = computed(() => cardFaces.value.filter((p) => p.spot === '抽屉'));
const floatPanels = computed(() => cardFaces.value.filter((p) => p.spot === '悬浮'));
const fullscreenCandidates = computed(() => cardFaces.value.filter((p) => p.spot === '整屏'));

const showGenericTailStatusBar = computed(() => {
  if (tailPanels.value.length > 0) return false;
  if (!varSchema.value?.groups?.length) return false;
  if (varSchema.value.rules?.['位置'] === '抽屉') return false;
  return true;
});

const hideMobileTabs = computed(() => isMobile.value && nav.value === 'play' && Boolean(currentSaveId.value));

function formatTurnLabel(turn: number): string {
  return turn === 0 ? '开场' : `第 ${turn} 楼`;
}

function getTurnVersionCount(t: TurnItem): number {
  return typeof t.versions === 'number' ? t.versions : t.versions?.list?.length || 1;
}

function getTurnVersionCurrent(t: TurnItem): number {
  return typeof t.versions === 'number' ? t.at || 1 : t.versions?.current || 1;
}

function showToast(msg: string, tone: 'info' | 'success' | 'warning' = 'info') {
  const id = nextToastId++;
  toasts.value = [...toasts.value.slice(-2), { id, text: msg, tone }];
  setTimeout(() => {
    toasts.value = toasts.value.filter((x) => x.id !== id);
  }, 3200);
}

function applyTypography() {
  document.documentElement.style.setProperty('--said', `${fontSize.value}px`);
  document.documentElement.style.setProperty('--said-lh', String(lineHeight.value));
  document.documentElement.style.setProperty('--read-w', `${readWidth.value}px`);
  localStorage.setItem('nm_font', String(fontSize.value));
  localStorage.setItem('nm_lh', String(lineHeight.value));
  localStorage.setItem('nm_readw', String(readWidth.value));
}

function autoResizeInput() {
  const el = inputAreaRef.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight || 44, 150)}px`;
}

function onScrollBody() {
  const el = scrollEl.value;
  if (!el) return;
  const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
  showJumpBottom.value = dist > 260;
}

function toggleAudioMute() {
  audioMuted.value = !audioMuted.value;
  audioEngine.setGlobalMuted(audioMuted.value);
}

function onPanelButtonsChanged(payload: { panelName: string; buttons: PanelShortcutButton[] }) {
  panelButtonsMap.value = { ...panelButtonsMap.value, [payload.panelName]: payload.buttons };
}

function clickPanelButton(btn: PanelShortcutButton) {
  tailHostRefs.value[btn.panelName]?.notifyButtonClick(btn.name);
}

function openStudioPage(worldName = '', prompt = '') {
  studioTargetWorld.value = worldName || saveConfig.value?.worldBook || '';
  studioInitialPrompt.value = prompt;
  inStudioPage.value = true;
}

async function importFromStLibrary(card: StLibraryCardItem) {
  try {
    const res = await apiRequest<{ worldName: string; lossless: boolean; readyToPlay: boolean }>(
      '/studio/worlds/import-st-character',
      { method: 'POST', body: { fileName: card.fileName } },
    );
    await refreshAll(false);
    if (res.lossless) {
      showToast(`已无损展开叙忆卡「${res.worldName}」，可直接开始对话`, 'success');
      newWorld.value = res.worldName;
      newOpening.value = worlds.value.find((x) => x.name === res.worldName)?.openings?.[0] || '';
      showNewGameModal.value = true;
      nav.value = 'play';
    } else {
      showToast(`已拆包酒馆原卡「${res.worldName}」，请按 5 步可视化向导分步移植`, 'success');
      openStudioPage(res.worldName, '');
    }
  } catch (err: any) {
    showToast(`导入失败：${err?.message || String(err)}`, 'warning');
  }
}

async function syncWorldCardToSt(worldName: string) {
  try {
    const res = await apiRequest<{ fileName: string }>(`/studio/worlds/${encodeURIComponent(worldName)}/sync-st`, {
      method: 'POST',
    });
    await refreshAll(false);
    showToast(`已同步到酒馆角色卡库（${res.fileName}，金色「叙忆」标签）`, 'success');
  } catch (err: any) {
    showToast(`同步失败：${err?.message || String(err)}`, 'warning');
  }
}

function openWorldbookInDrawer() {
  showDrawer.value = true;
  nextTick(() => {
    drawerRef.value?.openWorldbookTab?.();
  });
}

function startEditTurnBody(t: TurnItem) {
  editingTurn.value = t.turn;
  editingBodyDraft.value = t.body;
}

async function saveEditedTurnBody(turnNum: number) {
  if (!currentSaveId.value) return;
  try {
    await apiRequest(`/saves/${encodeURIComponent(currentSaveId.value)}/turns/${turnNum}`, {
      method: 'PATCH',
      body: { body: editingBodyDraft.value },
    });
    editingTurn.value = null;
    showToast(`已保存${formatTurnLabel(turnNum)}正文修改`, 'success');
    await openSave(currentSaveId.value, false);
  } catch (err: any) {
    showToast(`保存正文失败：${err?.message || String(err)}`, 'warning');
  }
}

function onWorldChange() {
  newOpening.value = selectedWorldObj.value?.openings?.[0] || '';
}

function applyEffectiveTheme(t: 'ink' | 'warm' | 'paper' | 'auto') {
  const effective =
    t === 'auto'
      ? window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'paper'
        : 'ink'
      : t;
  document.documentElement.setAttribute('data-theme', effective);
}

function setTheme(t: 'ink' | 'warm' | 'paper' | 'auto') {
  theme.value = t;
  localStorage.setItem('nm_theme', t);
  applyEffectiveTheme(t);
}

async function scrollToBottom() {
  await nextTick();
  if (scrollEl.value) {
    scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
    showJumpBottom.value = false;
  }
}

async function refreshAll(autoOpenFirst = true) {
  errorBanner.value = '';
  try {
    const [k, w, s, p, e, n, pr] = await Promise.all([
      apiRequest<any>('/kernel/status'),
      apiRequest<any>('/worlds'),
      apiRequest<any>('/saves'),
      apiRequest<any>('/st-presets'),
      apiRequest<any>('/gateway/engines'),
      apiRequest<any>('/visual/nai-config').catch(() => null),
      apiRequest<PersonasPayload>('/personas').catch(() => ({ roles: [], defaultRole: '', stPersonas: [] })),
    ]);
    kernel.value = k;
    worlds.value = w.worlds || [];
    stLibraryCards.value = w.stLibraryCards || [];
    saves.value = s.saves || [];
    activeCards.value = s.activeCards || w.activeCards || [];
    stPresets.value = p.presets || [];
    engineInfo.value = e;
    applyPersonasState(pr);
    if (n?.config) {
      naiConfig.value = { ...naiConfig.value, ...n.config, token: '' };
      naiWarning.value = n.freeTierWarning || '';
    }

    if (!newWorld.value && worlds.value.length > 0) {
      newWorld.value = worlds.value[0]!.name;
      newOpening.value = worlds.value[0]!.openings[0] || '';
    }
    if (!selectedStPreset.value && stPresets.value.length > 0) {
      const savedPreset = localStorage.getItem('nm_selected_preset') || '';
      const matched = stPresets.value.find((x) => x.name === savedPreset);
      selectedStPreset.value = matched ? matched.name : stPresets.value[0]!.name;
    }
    if (autoOpenFirst && !isMobile.value && !currentSaveId.value && saves.value.length > 0) {
      await openSave(saves.value[0]!.saveId);
    }
    void refreshExtensions();
  } catch (err: any) {
    errorBanner.value = `初始化失败：${err?.message || String(err)}`;
  }
}

function applyPersonasState(pr?: PersonasPayload | null) {
  if (!pr) return;
  personaRoles.value = pr.roles || [];
  defaultPersonaName.value = pr.defaultRole || '';
  stNativePersonas.value = pr.stPersonas || [];
  // 若开新局尚未选过身份卡且用户配置了默认身份卡，自动预选！
  if (!newRoleSource.value) {
    if (defaultPersonaName.value) {
      selectNewGamePersona(`narramem:${defaultPersonaName.value}`);
    } else if (stNativePersonas.value.some((x) => x.isDefault)) {
      const defSt = stNativePersonas.value.find((x) => x.isDefault)!;
      selectNewGamePersona(`st:${defSt.avatarKey}`);
    }
  }
}

function selectNewGamePersona(srcKey: string) {
  newRoleSource.value = srcKey;
  if (srcKey.startsWith('narramem:')) {
    const nm = srcKey.slice('narramem:'.length);
    const hit = personaRoles.value.find((r) => r.name === nm);
    if (hit) {
      newRole.value = hit.name;
      newRoleMode.value = hit.mode;
      newRoleSummary.value = hit.summary || '';
      newRoleBody.value = hit.body || '';
      return;
    }
  } else if (srcKey.startsWith('st:')) {
    const key = srcKey.slice('st:'.length);
    const hit = stNativePersonas.value.find((x) => x.avatarKey === key);
    if (hit) {
      newRole.value = hit.name;
      newRoleMode.value = 'character';
      newRoleSummary.value = '';
      newRoleBody.value = hit.description || '';
      return;
    }
  }
  newRoleMode.value = 'character';
  newRoleSummary.value = '';
  newRoleBody.value = '';
}

function onSelectPreset(name: string) {
  selectedStPreset.value = name;
  localStorage.setItem('nm_selected_preset', name);
  void refreshExtensions();
}

let openSaveSeq = 0;
let activeStreamAbort: AbortController | null = null;

function clearIllusObjectUrls() {
  for (const list of Object.values(turnIllusUrls.value)) {
    for (const item of list || []) {
      if (item.url && item.url.startsWith('blob:')) URL.revokeObjectURL(item.url);
    }
  }
  turnIllusUrls.value = {};
}

async function openSave(saveId: string, touch = true, opts: { silent?: boolean } = {}) {
  const isSwitch = currentSaveId.value !== saveId;
  const seq = ++openSaveSeq;
  currentSaveId.value = saveId;
  if (!opts.silent) nav.value = 'play';
  if (isSwitch) {
    cardFaces.value = [];
    panelButtonsMap.value = {};
    varSchema.value = null;
    editingTurn.value = null;
    selectedQuote.value = null;
    rawPlainViewTurn.value = null;
    codeViewTurn.value = null;
    lensHerChar.value = '';
    clearIllusObjectUrls();
  }
  try {
    const sid = encodeURIComponent(saveId);
    const [data, facesRes] = await Promise.all([
      apiRequest<any>(`/saves/${sid}/turns${touch ? '?touch=1' : ''}`),
      apiRequest<any>(`/saves/${sid}/card-faces`).catch(() => ({ panels: [] })),
    ]);
    if (seq !== openSaveSeq) return; // 防止快速切换存档时旧响应覆盖新存档
    saveConfig.value = data.config;
    turns.value = data.turns || [];
    sceneText.value = data.scene || '';
    varsObj.value = data.vars || {};
    varSchema.value = data.varSchema || null;
    characters.value = data.characters || [];
    staleList.value = data.stale || [];
    bodyStyles.value = data.bodyStyles || [];
    cardFaces.value = facesRes.panels || [];
    if ((!lensHerChar.value || isSwitch) && presentNpcNames.value.length > 0) {
      lensHerChar.value = presentNpcNames.value[0]!;
    }
    if (touch) {
      // 静默刷新精准 MRU 排序，让刚切入的卡/存档立刻排到最前
      apiRequest<any>('/saves')
        .then((s) => {
          saves.value = s.saves || [];
          activeCards.value = s.activeCards || [];
        })
        .catch(() => {});
    }
    await drawerRef.value?.reload?.();
    void refreshExtensions();
    if (!opts.silent || isSwitch) {
      await scrollToBottom();
    }
  } catch (err: any) {
    if (!opts.silent) {
      showToast(`打开存档失败：${err?.message || String(err)}`, 'warning');
    }
  }
}

async function toggleSavePin(s: SaveItem) {
  try {
    await apiRequest(`/saves/${encodeURIComponent(s.saveId)}`, {
      method: 'PATCH',
      body: { pinned: !s.pinned },
    });
    await refreshAll(false);
    showToast(s.pinned ? '已取消置顶' : '已置顶该存档', 'info');
  } catch (err: any) {
    showToast(`操作失败：${err?.message || String(err)}`, 'warning');
  }
}

function startRenameSave(s: SaveItem) {
  renamingSaveId.value = s.saveId;
  renameDraft.value = s.displayName || s.saveId;
}

async function commitRenameSave(saveId: string) {
  const name = renameDraft.value.trim();
  renamingSaveId.value = '';
  if (!name) return;
  try {
    await apiRequest(`/saves/${encodeURIComponent(saveId)}`, {
      method: 'PATCH',
      body: { displayName: name },
    });
    await refreshAll(false);
    showToast('已更新存档名称', 'success');
  } catch (err: any) {
    showToast(`重命名失败：${err?.message || String(err)}`, 'warning');
  }
}

async function deleteSave(saveId: string) {
  try {
    await apiRequest(`/saves/${encodeURIComponent(saveId)}`, { method: 'DELETE' });
    if (currentSaveId.value === saveId) {
      currentSaveId.value = '';
      saveConfig.value = null;
      turns.value = [];
    }
    await refreshAll(false);
    showToast('已删除该存档', 'info');
  } catch (err: any) {
    showToast(`删除存档失败：${err?.message || String(err)}`, 'warning');
  }
}

async function toggleWorldFavorite(payload: { worldName: string; favorite: boolean }) {
  try {
    await apiRequest(`/worlds/${encodeURIComponent(payload.worldName)}/meta`, {
      method: 'PATCH',
      body: { favorite: payload.favorite },
    });
    await refreshAll(false);
    showToast(payload.favorite ? `已收藏「${payload.worldName}」` : `已取消收藏「${payload.worldName}」`, 'info');
  } catch (err: any) {
    showToast(`收藏操作失败：${err?.message || String(err)}`, 'warning');
  }
}

async function deleteWorldCard(worldName: string) {
  try {
    await apiRequest(`/worlds/${encodeURIComponent(worldName)}`, { method: 'DELETE' });
    if (newWorld.value === worldName) newWorld.value = '';
    await refreshAll(false);
    showToast(`已删除角色卡「${worldName}」`, 'info');
  } catch (err: any) {
    showToast(`删除角色卡失败：${err?.message || String(err)}`, 'warning');
  }
}

function openNewGameForWorld(worldName: string) {
  newWorld.value = worldName;
  newOpening.value = worlds.value.find((x) => x.name === worldName)?.openings?.[0] || '';
  showNewGameModal.value = true;
  nav.value = 'play';
}

function leaveSaveOnMobile() {
  currentSaveId.value = '';
  saveConfig.value = null;
  showDrawer.value = false;
}

async function createNewSave() {
  if (!newWorld.value || !newRole.value.trim()) return;
  try {
    const res = await apiRequest<any>('/saves/bootstrap', {
      method: 'POST',
      body: {
        worldName: newWorld.value,
        userRole: newRole.value.trim(),
        roleSource: newRoleSource.value || undefined,
        roleMode: newRoleMode.value,
        roleSummary: newRoleSummary.value.trim() || undefined,
        roleBody: newRoleBody.value.trim() || undefined,
        openingName: newOpening.value || undefined,
      },
    });
    showNewGameModal.value = false;
    inStudioPage.value = false;
    showToast(`已开启新对话：${res.saveId}`, 'success');
    await refreshAll(false);
    nav.value = 'play';
    await openSave(res.saveId);
  } catch (err: any) {
    errorBanner.value = err?.message || String(err);
  }
}

async function stopCurrentTurn() {
  if (!currentSaveId.value) return;
  try {
    activeStreamAbort?.abort();
  } catch {
    // ignore
  }
  activeStreamAbort = null;
  try {
    await apiRequest(`/saves/${encodeURIComponent(currentSaveId.value)}/stop`, { method: 'POST', body: {} });
  } catch {
    // ignore
  }
  isGenerating.value = false;
  phaseText.value = '';
  showToast('已停止本轮生成', 'info');
}

async function sendTurn(opts: { text?: string; redo?: number; ask?: string; narr?: string } = {}) {
  if (!currentSaveId.value || isGenerating.value) return;
  const rawInput = (opts.text !== undefined ? opts.text : inputText.value).trim();
  const text = rawInput
    ? runPreSendUserScripts(rawInput, activeUserScripts.value, {
        user: saveConfig.value?.userRole || '玩家',
        char: presentNpcNames.value[0] || saveConfig.value?.worldBook || '角色',
        saveId: currentSaveId.value,
      }).trim()
    : '';
  if (!text && !opts.redo) return;

  const targetSaveId = currentSaveId.value;
  isGenerating.value = true;
  errorBanner.value = '';
  streamingBody.value = '';
  streamingThink.value = '';
  phaseText.value = '正在准备上下文…';
  if (!opts.redo && opts.text === undefined) {
    inputText.value = '';
    nextTick(autoResizeInput);
  }

  const ac = new AbortController();
  activeStreamAbort = ac;

  try {
    const payload: Record<string, unknown> = {
      saveId: targetSaveId,
      text,
      redo: opts.redo,
      ask: opts.ask,
      narr: opts.narr,
      stPresetName: selectedStPreset.value || undefined,
      mutedIdentifiers: mutedIds.value,
      unmutedIdentifiers: unmutedIds.value,
      autoMuteConflicts: true,
    };

    for await (const ev of streamNdjson<any>('/turn', payload, ac.signal)) {
      if (ev.type === 'phase') phaseText.value = ev.text;
      else if (ev.type === 'think') streamingThink.value += ev.text;
      else if (ev.type === 'delta') {
        streamingBody.value += ev.text;
        scrollToBottom();
      } else if (ev.type === 'tool') {
        phaseText.value = `检索记忆：${ev.label}`;
      } else if (ev.type === 'error') {
        errorBanner.value = ev.message;
      } else if (ev.type === 'done') {
        streamingBody.value = '';
        streamingThink.value = '';
        phaseText.value = '正文已更新，后台叙忆正在同步状态…';
        if (currentSaveId.value === targetSaveId) {
          await openSave(targetSaveId, false);
          const silentRefresh = () => {
            if (currentSaveId.value === targetSaveId && !isGenerating.value && editingTurn.value === null) {
              void openSave(targetSaveId, false, { silent: true });
            }
          };
          setTimeout(silentRefresh, 4000);
          setTimeout(silentRefresh, 10000);
        }
      }
    }
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      errorBanner.value = err?.message || String(err);
    }
  } finally {
    if (activeStreamAbort === ac) activeStreamAbort = null;
    isGenerating.value = false;
    setTimeout(() => {
      if (!isGenerating.value) phaseText.value = '';
    }, 4000);
  }
}

async function runLens(mode: 'hold' | 'zoom' | 'her', turnNum?: number, quote?: string) {
  if (!currentSaveId.value || isGenerating.value || turns.value.length === 0) return;
  const targetSaveId = currentSaveId.value;
  const targetTurn = turnNum ?? turns.value[turns.value.length - 1]!.turn;
  isGenerating.value = true;
  errorBanner.value = '';
  streamingBody.value = '';
  phaseText.value = mode === 'hold' ? '正在慢镜头展开当前画面…' : mode === 'zoom' ? '正在特写续写选中句…' : '正在切换角色视角补写…';

  const ac = new AbortController();
  activeStreamAbort = ac;

  try {
    for await (const ev of streamNdjson<any>(
      '/lens',
      {
        saveId: targetSaveId,
        turn: targetTurn,
        lensMode: mode,
        words: lensWords.value,
        quote: quote || selectedQuote.value?.text,
        targetChar: lensHerChar.value || presentNpcNames.value[0] || '',
        appendToTurn: true,
      },
      ac.signal,
    )) {
      if (ev.type === 'phase') phaseText.value = ev.text;
      else if (ev.type === 'delta') {
        streamingBody.value += ev.text;
        scrollToBottom();
      } else if (ev.type === 'error') {
        errorBanner.value = ev.message;
      } else if (ev.type === 'done') {
        streamingBody.value = '';
        selectedQuote.value = null;
        showToast(`补写内容已追加至${formatTurnLabel(targetTurn)}`, 'success');
        if (currentSaveId.value === targetSaveId) {
          await openSave(targetSaveId, false);
        }
      }
    }
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      errorBanner.value = err?.message || String(err);
    }
  } finally {
    if (activeStreamAbort === ac) activeStreamAbort = null;
    isGenerating.value = false;
    phaseText.value = '';
  }
}

async function favoriteSentence(turnNum: number, sentence: string) {
  if (!currentSaveId.value || !sentence.trim()) return;
  try {
    await apiRequest(`/saves/${encodeURIComponent(currentSaveId.value)}/fav`, {
      method: 'POST',
      body: { turn: turnNum, text: sentence.trim() },
    });
    showToast('已加入收藏夹', 'success');
    selectedQuote.value = null;
    await drawerRef.value?.reload?.();
  } catch (err: any) {
    showToast(`收藏失败：${err?.message || String(err)}`, 'warning');
  }
}

async function renderTurnIllusBlocks(
  turnNum: number,
  blocks: Array<{ seed: number; caption?: string }>,
  rerollIdx = -1,
) {
  if (!currentSaveId.value) return;
  const sid = encodeURIComponent(currentSaveId.value);
  const existingBySeed = new Map<number, { url: string; seed: number; caption?: string }>();
  for (const item of turnIllusUrls.value[`T${turnNum}`] || []) {
    if (item.seed && item.url) existingBySeed.set(item.seed, item);
  }
  const urls: Array<{ url: string; seed: number; caption?: string }> = [];
  const reusedUrls = new Set<string>();
  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i]!;
    const shouldReroll = rerollIdx === i;
    if (!shouldReroll && existingBySeed.has(blk.seed)) {
      const kept = existingBySeed.get(blk.seed)!;
      reusedUrls.add(kept.url);
      urls.push({ url: kept.url, seed: blk.seed, caption: blk.caption ?? kept.caption });
      continue;
    }
    const cacheKey = makeIllusCacheKey(currentSaveId.value, turnNum, i, blk.seed);
    let blob = !shouldReroll ? await getCachedIllusBlob(cacheKey) : null;
    let usedSeed = blk.seed;

    if (!blob) {
      const csrfRes = await fetch('/csrf-token', { credentials: 'same-origin' });
      const csrfJson = (await csrfRes.json().catch(() => ({}))) as { token?: string };
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (csrfJson.token && csrfJson.token !== 'disabled') headers['X-CSRF-TOKEN'] = csrfJson.token;
      const resp = await fetch(`/api/plugins/narramem/saves/${sid}/illus/${turnNum}/draw`, {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify({ idx: i, origSeed: blk.seed, reroll: shouldReroll }),
      });
      if (!resp.ok) {
        const msg = await resp.text();
        throw new Error(msg || `生图失败 HTTP ${resp.status}`);
      }
      usedSeed = Number(resp.headers.get('X-Seed') || blk.seed);
      blob = await resp.blob();
      await putCachedIllusBlob(makeIllusCacheKey(currentSaveId.value, turnNum, i, usedSeed), blob, usedSeed);
    }
    urls.push({ url: URL.createObjectURL(blob), seed: usedSeed, caption: blk.caption });
  }
  for (const item of turnIllusUrls.value[`T${turnNum}`] || []) {
    if (item.url && item.url.startsWith('blob:') && !reusedUrls.has(item.url)) {
      URL.revokeObjectURL(item.url);
    }
  }
  turnIllusUrls.value[`T${turnNum}`] = urls;
}

async function drawTurnIllus(turnNum: number, rerollIdx = -1, appendMore = false) {
  if (!currentSaveId.value || drawingTurn.value !== null) return;
  drawingTurn.value = turnNum;
  try {
    const sid = encodeURIComponent(currentSaveId.value);
    const alreadyDisplayed = (turnIllusUrls.value[`T${turnNum}`] || []).length > 0;
    let meta: { added?: number; blocks: Array<{ seed: number; caption?: string }> };
    if (rerollIdx >= 0) {
      meta = await apiRequest(`/saves/${sid}/illus/${turnNum}`);
    } else if (appendMore || alreadyDisplayed) {
      showToast('正在构思本楼新画面（自动避开已画内容）…', 'info');
      meta = await apiRequest(`/saves/${sid}/illus/${turnNum}/generate-more`, {
        method: 'POST',
        body: { count: 1 },
      });
      if (meta.added && meta.blocks.length > meta.added) {
        showToast(`新增 ${meta.added} 张（共 ${meta.blocks.length} 张），开始绘制`, 'info');
      }
    } else {
      meta = await apiRequest(`/saves/${sid}/illus/${turnNum}`);
      if (!meta.blocks || meta.blocks.length === 0) {
        showToast('正在构思本楼插画画面…', 'info');
        meta = await apiRequest(`/saves/${sid}/illus/${turnNum}/generate-more`, {
          method: 'POST',
          body: { count: 1 },
        });
      }
    }
    await renderTurnIllusBlocks(turnNum, meta.blocks || [], rerollIdx);
  } catch (err: any) {
    showToast(`插画失败：${err?.message || String(err)}`, 'warning');
  } finally {
    drawingTurn.value = null;
  }
}

async function deleteTurnIllus(turnNum: number, idx: number, seed: number) {
  if (!currentSaveId.value || drawingTurn.value !== null) return;
  try {
    const sid = encodeURIComponent(currentSaveId.value);
    const res = await apiRequest<{ blocks: Array<{ seed: number; caption?: string }> }>(
      `/saves/${sid}/illus/${turnNum}/delete`,
      { method: 'POST', body: { idx, seed } },
    );
    await renderTurnIllusBlocks(turnNum, res.blocks || [], -1);
    showToast('已删除该张插画', 'info');
  } catch (err: any) {
    showToast(`删除插画失败：${err?.message || String(err)}`, 'warning');
  }
}

async function switchVersion(turnNum: number, nextNth: number) {
  if (!currentSaveId.value) return;
  try {
    await apiRequest(`/saves/${encodeURIComponent(currentSaveId.value)}/version`, {
      method: 'POST',
      body: { turn: turnNum, nth: nextNth },
    });
    await openSave(currentSaveId.value, false);
    showToast(`已切换至第 ${nextNth} 版`, 'info');
  } catch (err: any) {
    showToast(`切换版本失败：${err?.message || String(err)}`, 'warning');
  }
}

async function doRewind(toTurn: number) {
  if (!currentSaveId.value) return;
  try {
    await apiRequest(`/saves/${encodeURIComponent(currentSaveId.value)}/rewind`, {
      method: 'POST',
      body: { toTurn },
    });
    await openSave(currentSaveId.value, false);
    showToast(`已退回至${formatTurnLabel(toTurn)}`, 'success');
  } catch (err: any) {
    showToast(`退回失败：${err?.message || String(err)}`, 'warning');
  }
}

async function saveNaiSettings() {
  try {
    const res = await apiRequest<any>('/visual/nai-config', {
      method: 'POST',
      body: {
        model: naiConfig.value.model,
        width: Number(naiConfig.value.width),
        height: Number(naiConfig.value.height),
        steps: Number(naiConfig.value.steps),
        scale: Number(naiConfig.value.scale),
        artistPrefix: naiConfig.value.artistPrefix,
        negativePrompt: naiConfig.value.negativePrompt,
        ...(naiConfig.value.token?.trim() ? { token: naiConfig.value.token.trim() } : {}),
      },
    });
    naiConfig.value.token = '';
    naiWarning.value = res.freeTierWarning || '';
    showToast('NovelAI 插画参数已保存', 'success');
    await refreshAll(false);
  } catch (err: any) {
    showToast(`保存插画参数失败：${err?.message || String(err)}`, 'warning');
  }
}

async function checkNaiQuota() {
  naiQuotaText.value = '查询中…';
  try {
    const q = await apiRequest<any>('/visual/nai-quota');
    naiQuotaText.value = q.ok ? `订阅等级：${q.tier} ｜ 剩余点数：${q.anlas}` : q.message || '无法查询';
  } catch (err: any) {
    naiQuotaText.value = err?.message || '查询失败';
  }
}

async function onUploadStPng(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  try {
    const res = await apiRequest<any>('/worlds/import-st-png', {
      method: 'POST',
      body: { pngBase64: base64 },
    });
    importReport.value = {
      worldName: res.worldName,
      readyToPlay: res.readyToPlay,
      stats: res.stats || res.report,
      legacyNotes: res.legacyNotes || [],
    };
    showToast(`已导入角色卡：${res.worldName}`, 'success');
    await refreshAll(false);
  } catch (err: any) {
    errorBanner.value = `导入角色卡失败：${err?.message || String(err)}`;
  } finally {
    input.value = '';
  }
}

async function checkPluginUpdate(force = false) {
  if (checkingUpdate.value) return;
  checkingUpdate.value = true;
  try {
    const res = await apiRequest<UpdateCheckInfo>(
      force ? '/kernel/update-check?force=1' : '/kernel/update-check',
    );
    updateInfo.value = res;
    if (force) {
      if (!res.ok) {
        showToast(`检查更新失败：${res.error || '无法连接 GitHub'}`, 'warning');
      } else if (res.hasUpdate) {
        showToast(`发现新版本 ${res.latestVersion} (${res.latestCommitShort})`, 'info');
      } else {
        showToast('当前已是最新版本', 'success');
      }
    }
  } catch (err: any) {
    if (force) {
      showToast(`检查更新失败：${err?.message || '网络异常'}`, 'warning');
    }
  } finally {
    checkingUpdate.value = false;
  }
}

async function applyPluginUpdateNow() {
  if (applyingUpdate.value) return;
  applyingUpdate.value = true;
  try {
    const res = await apiRequest<any>('/kernel/update-apply', {
      method: 'POST',
      body: {},
    });
    updateAppliedNotice.value =
      res.message || '更新文件已写入，请重启 SillyTavern 以加载最新版本。';
    if (updateInfo.value) {
      updateInfo.value = {
        ...updateInfo.value,
        hasUpdate: false,
        currentCommitShort: res.newCommitShort || updateInfo.value.latestCommitShort,
      };
    }
    showToast('更新完成！请重启 SillyTavern 以生效', 'success');
  } catch (err: any) {
    showToast(`自动更新失败：${err?.message || String(err)}`, 'warning');
  } finally {
    applyingUpdate.value = false;
  }
}

async function confirmTakeoverAction() {
  const act = pendingTakeoverAction.value;
  if (!act) return;
  pendingTakeoverAction.value = null;
  const enable = act === 'enable';
  try {
    const res = await apiRequest<any>(`/kernel/takeover/${enable ? 'enable' : 'disable'}`, {
      method: 'POST',
      body: {},
    });
    showToast(
      enable
        ? '已设为默认打开叙忆，请重启 SillyTavern 生效'
        : `已还原原版 SillyTavern 入口（${res.restoreMode}），请重启生效`,
      'success',
    );
    await refreshAll(false);
  } catch (err: any) {
    showToast(`入口切换失败：${err?.message || String(err)}`, 'warning');
  }
}

function toggleUnmuteConflict(id: string) {
  if (unmutedIds.value.includes(id)) {
    unmutedIds.value = unmutedIds.value.filter((x) => x !== id);
  } else {
    unmutedIds.value = [...unmutedIds.value, id];
  }
}

function handleResize() {
  const prevW = viewportW.value;
  viewportW.value = window.innerWidth;
  // 从桌面拖拽缩小到手机宽度时自动收起浮层抽屉，避免挡住正文
  if (prevW >= 960 && viewportW.value < 960) {
    showDrawer.value = false;
  }
}

async function handleVisibilityChange() {
  if (document.hidden || !currentSaveId.value || isGenerating.value) return;
  try {
    const sid = encodeURIComponent(currentSaveId.value);
    const data = await apiRequest<any>(`/saves/${sid}/turns`);
    const srvTurns = data.turns || [];
    const localLast = turns.value[turns.value.length - 1];
    const srvLast = srvTurns[srvTurns.length - 1];
    if (
      srvTurns.length !== turns.value.length ||
      (srvLast?.body || '') !== (localLast?.body || '')
    ) {
      await openSave(currentSaveId.value);
    }
  } catch {
    // ignore transient offline
  }
}

onMounted(() => {
  applyEffectiveTheme(theme.value);
  applyTypography();
  window.addEventListener('resize', handleResize);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  refreshAll(true);
  void checkPluginUpdate(false);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
});
</script>

<template>
  <!-- ==================== 独立整页模式：角色卡工坊（点开整页替换，点左上角「返回对话」回来） ==================== -->
  <div v-if="inStudioPage" class="h-full flex flex-col overflow-hidden select-text">
    <CardStudio
      standalone
      :worlds="worlds"
      :presets="stPresets"
      :initial-world="studioTargetWorld"
      :initial-prompt="studioInitialPrompt"
      @back="inStudioPage = false; studioInitialPrompt = ''; refreshAll(false)"
      @refresh-worlds="refreshAll(false)"
      @play-world="(w) => { inStudioPage = false; studioInitialPrompt = ''; newWorld = w; newOpening = worlds.find((x) => x.name === w)?.openings?.[0] || ''; showNewGameModal = true; nav = 'play'; }"
      @toast="(m) => showToast(m, 'info')"
    />
    <NmToastHost :items="toasts" />
  </div>

  <!-- ==================== 日常游玩主工作区（左统一栏 | 正文绝对居中 | 右对称叙忆库） ==================== -->
  <div v-else class="h-full flex flex-col lg:flex-row overflow-hidden select-text">
    <!-- 桌面端唯一左栏（1080p 252px / 2K 272px） -->
    <aside
      v-if="!isMobile && (nav !== 'play' || showLeftSidebar)"
      data-testid="desktop-rail"
      class="w-[252px] 2xl:w-[272px] nm-surface border-r flex flex-col shrink-0 py-3.5 px-3 gap-2 overflow-hidden"
    >
      <!-- 品牌纹章 -->
      <div class="flex items-center gap-2.5 px-1.5 pb-3 border-b shrink-0 w-full" style="border-color: var(--border)">
        <img :src="brandEmblemUrl" alt="叙忆" class="w-8 h-8 object-contain shrink-0 select-none" />
        <div class="min-w-0">
          <div class="font-bold text-[15px] tracking-widest truncate" style="color: var(--fg-strong); font-family: var(--font-prose)">
            叙忆
          </div>
          <div class="text-[10px] tracking-[0.18em] uppercase truncate" style="color: var(--fg-muted)">
            Narramem
          </div>
        </div>
      </div>

      <!-- 主导航：三大日常玩家视图（对话 / 角色卡 / 预设） -->
      <nav
        class="grid grid-cols-3 gap-1 p-1 rounded-xl border shrink-0"
        style="background: var(--bg-soft); border-color: var(--border)"
      >
        <button
          data-testid="nav-play"
          class="flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs cursor-pointer transition"
          :style="nav === 'play' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
          @click="nav = 'play'"
        >
          <NmIcon name="play" :size="13" />
          <span>对话</span>
        </button>
        <button
          data-testid="nav-cards"
          class="flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs cursor-pointer transition"
          :style="nav === 'cards' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
          @click="nav = 'cards'"
        >
          <NmIcon name="cards" :size="13" />
          <span>角色卡</span>
        </button>
        <button
          data-testid="nav-presets"
          class="flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs cursor-pointer transition"
          :style="nav === 'presets' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
          @click="nav = 'presets'"
        >
          <NmIcon name="layers" :size="13" />
          <span>预设</span>
        </button>
      </nav>

      <!-- 对话列表（默认父子级：正在玩的卡 → 下挂已有存档，按精准 MRU 记忆顺序排序） -->
      <div v-if="nav === 'play'" data-testid="saves-sidebar" class="flex-1 min-h-0 flex flex-col gap-2 pt-1">
        <div class="flex items-center justify-between px-1">
          <span class="text-[11px] font-medium tracking-wide" style="color: var(--fg-muted)">正在玩 ({{ activeCards.length }} 卡 · {{ saves.length }} 档)</span>
          <button
            data-testid="btn-new-game"
            class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold cursor-pointer"
            style="background: var(--accent); color: var(--accent-ink)"
            @click="showNewGameModal = true"
          >
            <NmIcon name="plus" :size="11" />
            <span>新对话</span>
          </button>
        </div>

        <div class="flex items-center gap-1">
          <div class="relative flex-1 min-w-0">
            <span class="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style="color: var(--fg-muted)">
              <NmIcon name="search" :size="12" />
            </span>
            <input
              v-model="saveSearch"
              placeholder="搜卡名或存档…"
              class="w-full nm-soft border rounded-lg pl-7 pr-2 py-1 text-xs focus:outline-none"
            />
          </div>
          <div class="inline-flex p-0.5 rounded-lg border shrink-0 text-[10.5px]" style="background: var(--bg-soft); border-color: var(--border)">
            <button
              data-testid="saves-mode-grouped"
              class="px-1.5 py-0.5 rounded cursor-pointer"
              :style="saveViewMode === 'grouped' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
              @click="saveViewMode = 'grouped'"
            >
              按卡
            </button>
            <button
              data-testid="saves-mode-recent"
              class="px-1.5 py-0.5 rounded cursor-pointer"
              :style="saveViewMode === 'recent' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
              @click="saveViewMode = 'recent'"
            >
              时间
            </button>
          </div>
        </div>

        <!-- 视图 A：按正在玩的卡父子分组（MRU 顺序：刚玩的卡浮在最前，下挂该卡已有存档） -->
        <div v-if="saveViewMode === 'grouped'" class="flex-1 overflow-y-auto space-y-2 pr-0.5">
          <div v-if="filteredActiveCards.length === 0" class="text-xs py-6 text-center" style="color: var(--fg-muted)">
            暂无正在玩的卡
          </div>
          <div
            v-for="grp in filteredActiveCards"
            :key="grp.worldName"
            :data-testid="`sidebar-card-group-${grp.worldName}`"
            class="nm-soft border rounded-xl overflow-hidden"
            style="border-color: var(--border)"
          >
            <!-- 父级卡头 -->
            <div class="px-2.5 py-2 flex items-center justify-between gap-1 bg-white/[0.02]">
              <button
                class="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                @click="collapsedCardGroups[grp.worldName] = !collapsedCardGroups[grp.worldName]"
              >
                <NmIcon :name="collapsedCardGroups[grp.worldName] ? 'chevron-right' : 'chevron-down'" :size="12" style="color: var(--fg-muted)" />
                <span class="text-xs font-semibold truncate" style="color: var(--fg-strong)">{{ grp.worldName }}</span>
                <span class="text-[10px] opacity-60 shrink-0">({{ grp.saves.length }})</span>
              </button>
              <button
                class="p-1 rounded hover:bg-white/[0.06] cursor-pointer shrink-0"
                style="color: var(--accent)"
                :title="`给「${grp.worldName}」开一个新存档`"
                @click.stop="openNewGameForWorld(grp.worldName)"
              >
                <NmIcon name="plus" :size="11" />
              </button>
            </div>

            <!-- 子级：该卡已有存档列表 -->
            <div v-if="!collapsedCardGroups[grp.worldName]" class="px-1.5 pb-1.5 space-y-1 border-t pt-1" style="border-color: var(--border)">
              <div
                v-for="s in grp.saves"
                :key="s.saveId"
                :class="['nm-save-item group rounded-lg border px-2 py-1.5 transition', currentSaveId === s.saveId ? 'active' : '']"
                :style="currentSaveId === s.saveId ? '' : 'border-color: transparent'"
              >
                <div v-if="renamingSaveId === s.saveId" class="flex items-center gap-1">
                  <input
                    v-model="renameDraft"
                    class="flex-1 min-w-0 nm-surface border rounded px-1.5 py-0.5 text-[11px]"
                    @keydown.enter="commitRenameSave(s.saveId)"
                    @keydown.esc="renamingSaveId = ''"
                  />
                  <button class="text-[10px] px-1.5 py-0.5 rounded cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="commitRenameSave(s.saveId)">存</button>
                </div>
                <template v-else>
                  <div class="flex items-center justify-between gap-1 cursor-pointer" @click="openSave(s.saveId, true)">
                    <span class="inline-flex items-center gap-1 text-[12px] font-medium truncate" style="color: var(--fg-strong)">
                      <NmIcon v-if="s.pinned" name="star" :size="10" style="color: var(--accent)" />
                      <span class="truncate">{{ s.displayName || s.saveId }}</span>
                    </span>
                    <span class="text-[10px] shrink-0" style="color: var(--accent)">
                      {{ formatTurnLabel(s.lastTurn ?? s.turns ?? 0) }}
                    </span>
                  </div>
                  <div class="flex items-center justify-between gap-1 mt-0.5 text-[10px]" style="color: var(--fg-muted)">
                    <span class="truncate cursor-pointer" @click="openSave(s.saveId, true)">
                      {{ s.userRole }} · {{ formatRelativeTime(s.lastPlayedAt || s.updatedAt) }}
                    </span>
                    <div class="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition shrink-0">
                      <button class="p-0.5 rounded hover:bg-white/10 cursor-pointer" :title="s.pinned ? '取消置顶' : '置顶'" @click.stop="toggleSavePin(s)">
                        <NmIcon name="star" :size="10" :style="s.pinned ? 'color: var(--accent)' : ''" />
                      </button>
                      <button class="p-0.5 rounded hover:bg-white/10 cursor-pointer" title="重命名存档" @click.stop="startRenameSave(s)">
                        <NmIcon name="edit" :size="10" />
                      </button>
                      <NmPopconfirm title="删除这个存档？" desc="删除后该存档的对话记录与记忆快照将无法恢复。" confirm-text="确认删除" danger @confirm="deleteSave(s.saveId)">
                        <button
                          data-testid="btn-delete-save"
                          class="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                          style="color: var(--danger)"
                          title="删除存档"
                        >
                          <NmIcon name="trash" :size="10" />
                        </button>
                      </NmPopconfirm>
                    </div>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </div>

        <!-- 视图 B：按最近游玩时间线（超出 20 条按需加载更多，同样支持置顶/重命名/删除） -->
        <div v-else class="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
          <div v-if="filteredSaves.length === 0" class="text-xs py-6 text-center" style="color: var(--fg-muted)">
            暂无对话记录
          </div>
          <div
            v-for="s in filteredSaves.slice(0, saveListLimit)"
            :key="s.saveId"
            :class="['nm-save-item group w-full text-left px-3 py-2 rounded-xl border transition', currentSaveId === s.saveId ? 'active' : 'nm-soft']"
          >
            <div v-if="renamingSaveId === s.saveId" class="flex items-center gap-1">
              <input
                v-model="renameDraft"
                class="flex-1 min-w-0 nm-surface border rounded px-1.5 py-0.5 text-[11px]"
                @keydown.enter="commitRenameSave(s.saveId)"
                @keydown.esc="renamingSaveId = ''"
              />
              <button class="text-[10px] px-1.5 py-0.5 rounded cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="commitRenameSave(s.saveId)">存</button>
            </div>
            <template v-else>
              <div class="flex items-center justify-between gap-2 cursor-pointer" @click="openSave(s.saveId, true)">
                <span class="inline-flex items-center gap-1 text-[12.5px] font-medium truncate" style="color: var(--fg-strong)">
                  <NmIcon v-if="s.pinned" name="star" :size="10" style="color: var(--accent)" />
                  <span class="truncate">{{ s.displayName || s.saveId }}</span>
                </span>
                <span class="text-[10.5px] shrink-0" style="color: var(--accent)">
                  {{ formatTurnLabel(s.lastTurn ?? s.turns ?? 0) }}
                </span>
              </div>
              <div class="flex items-center justify-between gap-1 mt-0.5 text-[10.5px]" style="color: var(--fg-muted)">
                <span class="truncate cursor-pointer" @click="openSave(s.saveId, true)">
                  {{ s.worldBook }} · {{ s.userRole }} · {{ formatRelativeTime(s.lastPlayedAt || s.updatedAt) }}
                </span>
                <div class="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition shrink-0">
                  <button class="p-0.5 rounded hover:bg-white/10 cursor-pointer" :title="s.pinned ? '取消置顶' : '置顶'" @click.stop="toggleSavePin(s)">
                    <NmIcon name="star" :size="10" :style="s.pinned ? 'color: var(--accent)' : ''" />
                  </button>
                  <button class="p-0.5 rounded hover:bg-white/10 cursor-pointer" title="重命名存档" @click.stop="startRenameSave(s)">
                    <NmIcon name="edit" :size="10" />
                  </button>
                  <NmPopconfirm title="删除这个存档？" desc="删除后该存档的对话记录与记忆快照将无法恢复。" confirm-text="确认删除" danger @confirm="deleteSave(s.saveId)">
                    <button class="p-0.5 rounded hover:bg-white/10 cursor-pointer" style="color: var(--danger)" title="删除存档">
                      <NmIcon name="trash" :size="10" />
                    </button>
                  </NmPopconfirm>
                </div>
              </div>
            </template>
          </div>
          <button
            v-if="filteredSaves.length > saveListLimit"
            class="w-full py-1.5 text-[11px] rounded-lg border nm-soft cursor-pointer"
            style="color: var(--fg-muted)"
            @click="saveListLimit += 20"
          >
            加载更多存档（剩余 {{ filteredSaves.length - saveListLimit }} 个）
          </button>
        </div>
      </div>

      <div v-else class="flex-1"></div>

      <!-- 左下角安静工具区：角色卡工坊（独立整页入口）+ 设置 + 主题 + 静音 + 原版酒馆 -->
      <div class="pt-2.5 border-t flex flex-col gap-1.5 shrink-0 w-full" style="border-color: var(--border)">
        <button
          data-testid="nav-studio"
          class="w-full px-2.5 py-2 rounded-lg text-xs cursor-pointer transition flex items-center justify-between hover:bg-white/[0.04]"
          style="color: var(--fg)"
          @click="openStudioPage()"
        >
          <span class="inline-flex items-center gap-2">
            <NmIcon name="feather" :size="14" />
            <span>角色卡工坊</span>
          </span>
          <NmIcon name="chevron-right" :size="13" />
        </button>

        <button
          data-testid="nav-settings"
          class="w-full px-2.5 py-2 rounded-lg text-xs cursor-pointer transition flex items-center justify-between gap-2"
          :style="nav === 'settings' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
          @click="nav = 'settings'"
        >
          <span class="inline-flex items-center gap-2">
            <NmIcon name="settings" :size="14" />
            <span>设置</span>
          </span>
          <span
            v-if="updateInfo?.hasUpdate && !updateAppliedNotice"
            class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
            style="background: var(--accent); color: var(--accent-ink)"
          >
            有更新
          </span>
        </button>

        <div class="flex items-center gap-1.5 pt-0.5">
          <div class="flex flex-1 rounded-lg overflow-hidden border text-[11px]" style="border-color: var(--border)">
            <button
              v-for="t in (['ink', 'warm', 'paper', 'auto'] as const)"
              :key="t"
              class="flex-1 py-1 cursor-pointer"
              :style="theme === t ? 'background: var(--accent); color: var(--accent-ink); font-weight: 600' : 'background: transparent; color: var(--fg-muted)'"
              @click="setTheme(t)"
            >
              {{ t === 'ink' ? '墨' : t === 'warm' ? '暖' : t === 'paper' ? '纸' : '自' }}
            </button>
          </div>
          <NmTooltip :text="audioMuted ? '取消静音' : '静音背景音'">
            <button
              class="p-1.5 rounded-lg border cursor-pointer inline-flex items-center justify-center"
              style="border-color: var(--border); color: var(--fg-muted)"
              @click="toggleAudioMute"
            >
              <NmIcon :name="audioMuted ? 'volume-mute' : 'volume'" :size="14" />
            </button>
          </NmTooltip>
        </div>

        <a
          href="/classic"
          class="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-xs hover:opacity-85 transition"
          style="border-color: var(--border); color: var(--fg-muted)"
        >
          <span>原版酒馆</span>
          <NmIcon name="external" :size="13" />
        </a>
      </div>
    </aside>

    <!-- ==================== 主工作视口 ==================== -->
    <div class="flex-1 min-w-0 flex flex-col overflow-hidden relative">
      <!-- L3 页内错误提示横幅 -->
      <div v-if="errorBanner" class="px-4 py-2 shrink-0 z-30">
        <NmAlert tone="error" closable @close="errorBanner = ''">
          {{ errorBanner }}
          <template #action>
            <button
              v-if="currentSaveId && !isGenerating"
              class="px-2 py-0.5 rounded-md border text-[11px] cursor-pointer"
              style="border-color: var(--danger); color: var(--danger)"
              @click="errorBanner = ''; sendTurn({ redo: turns[turns.length - 1]?.turn })"
            >
              重试
            </button>
          </template>
        </NmAlert>
      </div>

      <!-- ==================== 视图 1：对话（正文绝对居中 + 右侧对称叙忆库） ==================== -->
      <div v-if="nav === 'play'" class="flex-1 flex overflow-hidden relative">
        <!-- 手机端对话大厅 -->
        <aside
          v-if="isMobile && !currentSaveId"
          data-testid="saves-sidebar"
          class="w-full nm-surface flex flex-col shrink-0 overflow-hidden"
        >
          <div class="px-4 py-3 border-b flex items-center justify-between gap-2 nm-safe-top" style="border-color: var(--border)">
            <div class="flex items-center gap-2">
              <img :src="brandEmblemUrl" alt="叙忆" class="w-6 h-6 object-contain" />
              <span class="text-sm font-bold tracking-wider" style="color: var(--fg-strong); font-family: var(--font-prose)">叙忆</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs cursor-pointer"
                style="border-color: var(--border); color: var(--fg-muted)"
                @click="openStudioPage()"
              >
                <NmIcon name="feather" :size="12" />
                <span>工坊</span>
              </button>
              <button
                data-testid="btn-new-game"
                class="inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer"
                style="background: var(--accent); color: var(--accent-ink)"
                @click="showNewGameModal = true"
              >
                <NmIcon name="plus" :size="13" />
                <span>新对话</span>
              </button>
            </div>
          </div>

          <div class="px-3 pt-2.5">
            <input
              v-model="saveSearch"
              placeholder="搜索对话、角色卡…"
              class="w-full nm-soft border rounded-xl px-3 py-2 text-xs focus:outline-none"
            />
          </div>

          <div class="flex-1 overflow-y-auto p-3 space-y-2 pb-24">
            <div v-if="filteredSaves.length === 0" class="py-12 text-center space-y-3" style="color: var(--fg-muted)">
              <img :src="heroTavernUrl" alt="" class="w-64 mx-auto rounded-xl nm-hero-mask opacity-85" />
              <div class="text-xs">暂无对话记录，开启你的第一段故事</div>
              <button
                class="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                style="background: var(--accent); color: var(--accent-ink)"
                @click="showNewGameModal = true"
              >
                开启新对话
              </button>
            </div>
            <div
              v-for="s in filteredSaves"
              :key="s.saveId"
              class="w-full text-left p-3.5 rounded-xl border nm-soft space-y-1.5"
            >
              <div v-if="renamingSaveId === s.saveId" class="flex items-center gap-1.5">
                <input
                  v-model="renameDraft"
                  class="flex-1 min-w-0 nm-surface border rounded-lg px-2 py-1 text-xs"
                  @keydown.enter="commitRenameSave(s.saveId)"
                  @keydown.esc="renamingSaveId = ''"
                />
                <button class="text-xs px-2.5 py-1 rounded-lg cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="commitRenameSave(s.saveId)">保存</button>
              </div>
              <template v-else>
                <div class="flex items-center justify-between gap-2 cursor-pointer" @click="openSave(s.saveId)">
                  <span class="inline-flex items-center gap-1 text-sm font-medium truncate" style="color: var(--fg-strong)">
                    <NmIcon v-if="s.pinned" name="star" :size="12" style="color: var(--accent)" />
                    <span class="truncate">{{ s.displayName || s.saveId }}</span>
                  </span>
                  <span class="text-[11px] shrink-0" style="color: var(--accent)">
                    {{ formatTurnLabel(s.lastTurn ?? s.turns ?? 0) }}
                  </span>
                </div>
                <div class="flex items-center justify-between gap-2 text-xs" style="color: var(--fg-muted)">
                  <span class="truncate cursor-pointer" @click="openSave(s.saveId)">
                    {{ s.worldBook }} · {{ s.userRole }}
                  </span>
                  <div class="flex items-center gap-1 shrink-0">
                    <button class="p-1 rounded hover:bg-white/10 cursor-pointer" :title="s.pinned ? '取消置顶' : '置顶'" @click.stop="toggleSavePin(s)">
                      <NmIcon name="star" :size="12" :style="s.pinned ? 'color: var(--accent)' : ''" />
                    </button>
                    <button class="p-1 rounded hover:bg-white/10 cursor-pointer" title="重命名存档" @click.stop="startRenameSave(s)">
                      <NmIcon name="edit" :size="12" />
                    </button>
                    <NmPopconfirm title="删除这个存档？" desc="删除后该存档的对话记录与记忆快照将无法恢复。" confirm-text="确认删除" danger @confirm="deleteSave(s.saveId)">
                      <button class="p-1 rounded hover:bg-white/10 cursor-pointer" style="color: var(--danger)" title="删除存档">
                        <NmIcon name="trash" :size="12" />
                      </button>
                    </NmPopconfirm>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </aside>

        <!-- 中栏：绝对居中的沉浸式阅读舞台 -->
        <main
          v-if="!isMobile || Boolean(currentSaveId)"
          data-testid="center-reading-stage"
          class="flex-1 min-w-0 flex flex-col overflow-hidden relative nm-reading-stage"
        >
          <!-- 房间静谧顶栏 -->
          <header
            v-if="currentSaveId"
            class="h-12 px-3 sm:px-5 border-b nm-glass flex items-center justify-between gap-2 shrink-0 nm-safe-top"
          >
            <div class="flex items-center gap-2 min-w-0">
              <button
                v-if="isMobile"
                data-testid="btn-mobile-back"
                class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg nm-soft border text-xs cursor-pointer shrink-0"
                @click="leaveSaveOnMobile"
              >
                <NmIcon name="arrow-left" :size="13" />
                <span>对话列表</span>
              </button>
              <NmTooltip v-else :text="showLeftSidebar ? '收起左栏进入专注阅读' : '展开左侧栏'" side="bottom">
                <button
                  class="p-1.5 rounded-lg nm-soft border cursor-pointer shrink-0 inline-flex items-center justify-center"
                  :style="showLeftSidebar ? 'color: var(--accent); border-color: var(--accent-line)' : 'color: var(--fg-muted)'"
                  @click="showLeftSidebar = !showLeftSidebar"
                >
                  <NmIcon name="sidebar-left" :size="15" />
                </button>
              </NmTooltip>
              <div class="min-w-0">
                <div class="text-sm font-semibold truncate" style="color: var(--fg-strong)">{{ currentSaveId }}</div>
                <div class="text-[11px] truncate" style="color: var(--fg-muted)">
                  {{ saveConfig?.worldBook }} · {{ saveConfig?.userRole }}
                </div>
              </div>
            </div>

            <div class="flex items-center gap-1.5 text-xs shrink-0">
              <NmTooltip text="在右侧直接查阅当前世界书设定，不离开正文" side="bottom">
                <button
                  data-testid="btn-open-worldbook"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg nm-soft border cursor-pointer"
                  style="color: var(--fg-muted)"
                  @click="openWorldbookInDrawer"
                >
                  <NmIcon name="book" :size="13" />
                  <span class="hidden sm:inline">世界书</span>
                </button>
              </NmTooltip>
              <NmTooltip text="预览最终发送给模型的提示词与记忆顺序" side="bottom">
                <button
                  data-testid="btn-prompt-preview"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg nm-soft border cursor-pointer"
                  style="color: var(--fg-muted)"
                  @click="showPromptPreview = true"
                >
                  <NmIcon name="eye" :size="13" />
                  <span class="hidden sm:inline">预览</span>
                </button>
              </NmTooltip>
              <button
                v-for="fp in fullscreenCandidates"
                :key="fp.index"
                class="inline-flex items-center gap-1 px-2 py-1 rounded-lg border cursor-pointer"
                style="border-color: var(--accent-line); color: var(--accent)"
                @click="fullscreenPanel = fp"
              >
                <NmIcon name="expand" :size="13" />
                <span>整屏</span>
              </button>
              <button
                data-testid="btn-toggle-drawer"
                class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer"
                :style="showDrawer ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent)' : 'border-color: var(--border); color: var(--fg-muted)'"
                @click="showDrawer = !showDrawer"
              >
                <NmIcon name="sidebar-right" :size="14" />
                <span>叙忆栏</span>
              </button>
            </div>
          </header>

          <!-- 正文滚动区 -->
          <div ref="scrollEl" class="flex-1 overflow-y-auto px-5 sm:px-8 py-6" @scroll="onScrollBody">
            <!-- 空态欢迎画卷 -->
            <div v-if="!currentSaveId" class="max-w-lg mx-auto text-center py-10 space-y-5">
              <div class="relative mx-auto max-w-md overflow-hidden rounded-2xl">
                <img :src="heroTavernUrl" alt="叙忆夜灯书案" class="w-full h-auto block nm-hero-mask" />
              </div>
              <div class="space-y-2">
                <h1 class="text-2xl font-bold tracking-[0.12em]" style="color: var(--accent); font-family: var(--font-prose)">
                  叙忆
                </h1>
                <p class="text-xs leading-relaxed max-w-sm mx-auto" style="color: var(--fg-muted)">
                  静谧纯净的互动叙事空间：直接沿用你的酒馆预设与 API 连接，搭配三明月原创「叙忆」自动记忆系统与单尾状态栏。
                </p>
              </div>
              <button
                class="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-xs font-semibold cursor-pointer"
                style="background: var(--accent); color: var(--accent-ink)"
                @click="showNewGameModal = true"
              >
                <NmIcon name="plus" :size="14" />
                <span>开启新对话</span>
              </button>
            </div>

            <div v-else class="nm-read-col space-y-8 pb-12">
              <div v-if="hiddenTurnCount > 0" class="text-center">
                <button
                  class="px-3.5 py-1.5 rounded-full text-xs nm-soft border cursor-pointer"
                  style="color: var(--fg-muted)"
                  @click="visibleLimit += 35"
                >
                  向上展开更早的 {{ hiddenTurnCount }} 楼记录
                </button>
              </div>

              <article v-for="(t, tIdx) in visibleTurns" :key="t.turn" class="space-y-4">
                <div v-if="tIdx > 0" class="flex items-center justify-center gap-3 py-1 opacity-30" aria-hidden="true">
                  <span class="h-px flex-1 max-w-[120px]" style="background: var(--border-strong)"></span>
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                    <path d="M5 0.5L9.5 5L5 9.5L0.5 5Z" stroke="var(--accent)" stroke-width="0.9" />
                  </svg>
                  <span class="h-px flex-1 max-w-[120px]" style="background: var(--border-strong)"></span>
                </div>

                <div v-if="t.input" class="flex justify-end">
                  <div class="max-w-[84%] px-4 py-2.5 rounded-2xl nm-mine-bubble text-sm leading-relaxed">
                    <div class="text-[11px] mb-1 opacity-60">{{ saveConfig?.userRole || '玩家' }} · {{ formatTurnLabel(t.turn) }}</div>
                    <div class="whitespace-pre-wrap">{{ t.input }}</div>
                  </div>
                </div>

                <!-- 故事正文 -->
                <div v-if="editingTurn === t.turn" class="space-y-2">
                  <textarea
                    v-model="editingBodyDraft"
                    rows="8"
                    class="w-full nm-soft border rounded-xl p-3.5 text-sm leading-relaxed focus:outline-none"
                    style="font-family: var(--font-prose)"
                  ></textarea>
                  <div class="flex justify-end gap-2 text-xs">
                    <button class="px-3 py-1 rounded-lg border cursor-pointer" style="border-color: var(--border)" @click="editingTurn = null">取消</button>
                    <button class="px-3 py-1 rounded-lg cursor-pointer font-semibold" style="background: var(--accent); color: var(--accent-ink)" @click="saveEditedTurnBody(t.turn)">保存正文</button>
                  </div>
                </div>
                <div v-else class="nm-prose">
                  <!-- 最新一楼正则美化隔离沙箱（严格仅渲染最新一楼，历史楼层自动回退纯净文本） -->
                  <template
                    v-if="
                      tIdx === visibleTurns.length - 1 &&
                      !isGenerating &&
                      !pickMode &&
                      latestTurnRegexView &&
                      latestTurnRegexView.turn === t.turn &&
                      latestTurnRegexView.useSandbox &&
                      rawPlainViewTurn !== t.turn
                    "
                  >
                    <div class="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px]" style="color: var(--fg-muted)">
                      <span class="inline-flex items-center gap-1.5">
                        <NmIcon name="brush" :size="12" style="color: var(--accent)" />
                        <span>已启用沙箱渲染（仅最新一楼）</span>
                      </span>
                      <div class="flex items-center gap-1.5">
                        <button
                          data-testid="btn-regex-toggle-code"
                          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border cursor-pointer hover:opacity-85"
                          :style="
                            codeViewTurn === t.turn
                              ? 'border-color: var(--accent-line); color: var(--accent); background: var(--accent-soft)'
                              : 'border-color: var(--border); color: var(--fg-muted)'
                          "
                          @click="toggleCodeView(t.turn)"
                        >
                          <NmIcon name="code" :size="11" />
                          <span>{{ codeViewTurn === t.turn ? '收起代码' : '显示代码' }}</span>
                        </button>
                        <button
                          data-testid="btn-regex-toggle-plain"
                          class="px-2 py-0.5 rounded-lg border cursor-pointer hover:opacity-85"
                          style="border-color: var(--border); color: var(--fg-muted)"
                          @click="rawPlainViewTurn = t.turn"
                        >
                          切换纯文本
                        </button>
                      </div>
                    </div>
                    <RegexHtmlFrame
                      :turn="t.turn"
                      :html-content="latestTurnRegexView.result.output"
                      :raw-text="t.body"
                      :user-role="saveConfig?.userRole || '玩家'"
                      :char-name="presentNpcNames[0] || saveConfig?.worldBook || '角色'"
                      :theme="theme"
                      :font-size="fontSize"
                      :line-height="lineHeight"
                      :render-scripts="activeUserScripts"
                      @send-text="sendTurn({ text: $event })"
                      @set-input="inputText = $event"
                      @toast="showToast($event, 'info')"
                    />
                    <!-- 可展开代码检视与一键复制（同时看渲染效果 + 方便写卡/调正则复制源码） -->
                    <div
                      v-if="codeViewTurn === t.turn"
                      data-testid="turn-code-viewer"
                      class="mt-3 nm-soft border rounded-xl overflow-hidden text-xs"
                      style="border-color: var(--border)"
                    >
                      <div
                        class="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2"
                        style="border-color: var(--border); background: var(--bg-elev)"
                      >
                        <div class="flex items-center gap-1.5 text-[11px]">
                          <button
                            v-if="latestTurnRegexView.result.changed"
                            class="px-2 py-0.5 rounded-md cursor-pointer"
                            :style="codeViewTab === 'rendered' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
                            @click="codeViewTab = 'rendered'"
                          >
                            正则渲染后源码
                          </button>
                          <button
                            class="px-2 py-0.5 rounded-md cursor-pointer"
                            :style="codeViewTab === 'raw' || !latestTurnRegexView.result.changed ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
                            @click="codeViewTab = 'raw'"
                          >
                            AI 原始输出
                          </button>
                        </div>
                        <button
                          data-testid="btn-copy-turn-code"
                          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer text-[11px] font-medium"
                          style="border-color: var(--accent-line); color: var(--accent)"
                          @click="copyTurnCode(getLatestCodeSource(t))"
                        >
                          <NmIcon name="file" :size="11" />
                          <span>复制代码</span>
                        </button>
                      </div>
                      <pre
                        class="p-3 overflow-x-auto max-h-80 text-[11.5px] leading-relaxed font-mono whitespace-pre-wrap break-all select-all"
                        style="color: var(--fg)"
                      >{{ getLatestCodeSource(t) }}</pre>
                    </div>
                  </template>

                  <template v-else>
                    <div
                      v-if="
                        tIdx === visibleTurns.length - 1 &&
                        latestTurnRegexView &&
                        latestTurnRegexView.turn === t.turn &&
                        latestTurnRegexView.useSandbox &&
                        rawPlainViewTurn === t.turn
                      "
                      class="flex justify-end items-center gap-1.5 mb-2 text-[11px]"
                    >
                      <button
                        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border cursor-pointer"
                        style="border-color: var(--border); color: var(--fg-muted)"
                        @click="toggleCodeView(t.turn)"
                      >
                        <NmIcon name="code" :size="11" />
                        <span>{{ codeViewTurn === t.turn ? '收起代码' : '显示代码' }}</span>
                      </button>
                      <button
                        class="px-2 py-0.5 rounded-lg border cursor-pointer"
                        style="border-color: var(--accent-line); color: var(--accent)"
                        @click="rawPlainViewTurn = null"
                      >
                        切回沙箱渲染视图
                      </button>
                    </div>

                    <div
                      v-if="tIdx === visibleTurns.length - 1 && codeViewTurn === t.turn"
                      class="mb-3 nm-soft border rounded-xl overflow-hidden text-xs"
                      style="border-color: var(--border)"
                    >
                      <div
                        class="px-3 py-2 border-b flex items-center justify-between gap-2"
                        style="border-color: var(--border); background: var(--bg-elev)"
                      >
                        <span class="text-[11px]" style="color: var(--fg-muted)">本楼源码</span>
                        <button
                          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer text-[11px]"
                          style="border-color: var(--accent-line); color: var(--accent)"
                          @click="copyTurnCode(getLatestCodeSource(t))"
                        >
                          <NmIcon name="file" :size="11" />
                          <span>复制代码</span>
                        </button>
                      </div>
                      <pre
                        class="p-3 overflow-x-auto max-h-80 text-[11.5px] leading-relaxed font-mono whitespace-pre-wrap break-all select-all"
                        style="color: var(--fg)"
                      >{{ getLatestCodeSource(t) }}</pre>
                    </div>

                    <div v-if="splitStampAndBody(getTurnTextForProse(t, tIdx === visibleTurns.length - 1)).stamp" class="nm-stamp">
                      {{ splitStampAndBody(getTurnTextForProse(t, tIdx === visibleTurns.length - 1)).stamp }}
                    </div>

                    <template v-if="pickMode">
                      <p v-for="(para, pi) in splitBodyParagraphs(hideStreamingBodySignals(splitStampAndBody(getTurnTextForProse(t, tIdx === visibleTurns.length - 1)).rest, bodyStyles))" :key="pi" class="mb-4">
                        <span
                          v-for="(sent, si) in splitParagraphSentences(para)"
                          :key="si"
                          class="cursor-pointer rounded px-0.5 hover:underline transition"
                          :style="selectedQuote?.text === sent ? 'background: var(--accent); color: var(--accent-ink)' : ''"
                          @click="selectedQuote = { turn: t.turn, text: sent }"
                        >
                          {{ sent }}
                        </span>
                      </p>
                    </template>
                    <template v-else>
                      <div v-for="(blk, bi) in renderStyledBlocks(splitStampAndBody(getTurnTextForProse(t, tIdx === visibleTurns.length - 1)).rest, bodyStyles)" :key="bi" class="mb-4">
                        <div v-if="blk.kind === 'bubble'" class="inline-block max-w-[85%] nm-soft border rounded-2xl px-3.5 py-2 text-sm">
                          <div class="text-[11px] font-semibold mb-0.5" style="color: var(--accent)">{{ blk.speaker }}</div>
                          <div class="whitespace-pre-wrap">{{ blk.text }}</div>
                        </div>
                        <div v-else-if="blk.kind === 'mark'" class="nm-soft border-l-2 px-3 py-1.5 rounded-r text-xs" style="border-color: var(--accent)">
                          <span class="font-semibold mr-1.5" style="color: var(--accent)">{{ blk.badge }}</span>
                          <span>{{ blk.text }}</span>
                        </div>
                        <p v-else class="whitespace-pre-wrap">
                          <template v-for="(tok, ti) in tokenizeProseInline(blk.text)" :key="ti">
                            <span v-if="tok.kind === 'quote'" class="nm-quote">{{ tok.text }}</span>
                            <em v-else-if="tok.kind === 'em'" class="italic opacity-90">{{ tok.text }}</em>
                            <template v-else>{{ tok.text }}</template>
                          </template>
                        </p>
                      </div>
                    </template>
                  </template>
                </div>

                <!-- 划句浮条 -->
                <div
                  v-if="pickMode && selectedQuote && selectedQuote.turn === t.turn"
                  class="nm-soft border rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <span class="truncate">已选：「{{ selectedQuote.text }}」</span>
                  <div class="flex gap-1.5 shrink-0">
                    <button
                      class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg cursor-pointer font-semibold"
                      style="background: var(--accent); color: var(--accent-ink)"
                      @click="favoriteSentence(t.turn, selectedQuote.text)"
                    >
                      <NmIcon name="star" :size="12" />
                      <span>收藏</span>
                    </button>
                    <button
                      class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer"
                      style="border-color: var(--border)"
                      @click="runLens('zoom', t.turn, selectedQuote.text)"
                    >
                      <NmIcon name="eye" :size="12" />
                      <span>特写续写</span>
                    </button>
                  </div>
                </div>

                <!-- 本楼插画 -->
                <div v-if="turnIllusUrls[`T${t.turn}`]?.length" class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <figure
                    v-for="(img, ii) in turnIllusUrls[`T${t.turn}`]"
                    :key="`${img.seed}-${ii}`"
                    class="nm-surface border rounded-xl overflow-hidden"
                  >
                    <img :src="img.url" :alt="img.caption || '插画'" class="w-full h-auto block" />
                    <figcaption class="px-3 py-1.5 text-[11px] flex justify-between items-center gap-2" style="color: var(--fg-muted)">
                      <span class="truncate">{{ img.caption || `种子 ${img.seed}` }}</span>
                      <span class="inline-flex items-center gap-2 shrink-0">
                        <button class="underline cursor-pointer" @click="drawTurnIllus(t.turn, ii, false)">重绘此张</button>
                        <button class="underline cursor-pointer" style="color: var(--danger)" @click="deleteTurnIllus(t.turn, ii, img.seed)">删除</button>
                      </span>
                    </figcaption>
                  </figure>
                </div>

                <!-- 楼层克制操作条（开场白支持编辑与生图；正文楼支持切版/重写/生图/编辑/退回） -->
                <div class="flex flex-wrap items-center gap-3.5 text-xs pt-0.5 opacity-60 hover:opacity-100 transition" style="color: var(--fg-muted)">
                  <span v-if="t.turn > 0 && getTurnVersionCount(t) > 1" class="inline-flex items-center gap-1">
                    <button
                      class="p-0.5 rounded nm-soft cursor-pointer"
                      :disabled="getTurnVersionCurrent(t) <= 1"
                      @click="switchVersion(t.turn, getTurnVersionCurrent(t) - 1)"
                    >
                      <NmIcon name="chevron-left" :size="12" />
                    </button>
                    <span class="font-mono text-[11px]">{{ getTurnVersionCurrent(t) }}/{{ getTurnVersionCount(t) }}</span>
                    <button
                      class="p-0.5 rounded nm-soft cursor-pointer"
                      :disabled="getTurnVersionCurrent(t) >= getTurnVersionCount(t)"
                      @click="switchVersion(t.turn, getTurnVersionCurrent(t) + 1)"
                    >
                      <NmIcon name="chevron-right" :size="12" />
                    </button>
                  </span>
                  <button v-if="t.turn > 0" class="inline-flex items-center gap-1 hover:underline cursor-pointer" :disabled="isGenerating" @click="sendTurn({ redo: t.turn })">
                    <NmIcon name="refresh" :size="12" />
                    <span>重写</span>
                  </button>
                  <button
                    class="inline-flex items-center gap-1 hover:underline cursor-pointer"
                    :disabled="isGenerating || drawingTurn === t.turn"
                    @click="drawTurnIllus(t.turn, -1, false)"
                  >
                    <NmIcon name="brush" :size="12" />
                    <span>{{ drawingTurn === t.turn ? '绘制中…' : (turnIllusUrls[`T${t.turn}`]?.length ? '再画一张' : '生成插画') }}</span>
                  </button>
                  <button class="inline-flex items-center gap-1 hover:underline cursor-pointer" :disabled="isGenerating" @click="startEditTurnBody(t)">
                    <NmIcon name="edit" :size="12" />
                    <span>编辑</span>
                  </button>
                  <NmPopconfirm
                    v-if="t.turn > 0"
                    :title="`退回至${formatTurnLabel(t.turn)}？`"
                    desc="该楼之后的对话、变量与记忆状态将回退清除，无法撤销。"
                    confirm-text="确认退回"
                    align="left"
                    @confirm="doRewind(t.turn)"
                  >
                    <button data-testid="btn-rewind-turn" class="inline-flex items-center gap-1 hover:underline cursor-pointer" :disabled="isGenerating">
                      <NmIcon name="rewind" :size="12" />
                      <span>退回此楼</span>
                    </button>
                  </NmPopconfirm>
                </div>
              </article>

              <!-- 单尾状态栏（全场仅 1 份，只挂最后一楼末尾） -->
              <div v-if="tailPanels.length > 0 && saveConfig" data-testid="tail-sandbox-status-bar" class="space-y-3 pt-2">
                <CardHost
                  v-for="p in tailPanels"
                  :key="p.index"
                  :ref="(el: any) => { if (el) tailHostRefs[p.name] = el; }"
                  :save-id="currentSaveId"
                  :world-book="saveConfig.worldBook"
                  :user-role="saveConfig.userRole"
                  :panel-index="p.index"
                  :panel-name="p.name"
                  :spot="p.spot"
                  :theme="theme"
                  :vars-snapshot="varsObj"
                  @vars-updated="varsObj = $event"
                  @send-turn="sendTurn({ text: $event.text, narr: $event.narr })"
                  @buttons-changed="onPanelButtonsChanged"
                  @toast="(m) => showToast(m, 'info')"
                />
              </div>
              <div v-else-if="showGenericTailStatusBar" class="pt-2">
                <GenericStatusBar :schema="varSchema" :values="varsObj" />
              </div>

              <!-- 实时流式输出区 -->
              <div v-if="isGenerating || streamingBody" class="space-y-2 border-t pt-4" style="border-color: var(--border)">
                <div class="text-xs flex items-center gap-2" style="color: var(--accent)">
                  <span class="inline-block w-1.5 h-1.5 rounded-full animate-pulse" style="background: var(--accent)"></span>
                  <span>{{ phaseText || '正在生成…' }}</span>
                </div>
                <details v-if="streamingThink" class="text-xs nm-soft p-2.5 rounded-lg border">
                  <summary class="cursor-pointer" style="color: var(--fg-muted)">思考过程</summary>
                  <pre class="mt-2 whitespace-pre-wrap opacity-80">{{ streamingThink }}</pre>
                </details>
                <div class="nm-prose whitespace-pre-wrap">{{ hideStreamingBodySignals(streamingBody, bodyStyles) }}</div>
              </div>
            </div>
          </div>

          <!-- 悬浮回底 -->
          <button
            v-if="showJumpBottom && currentSaveId"
            class="absolute right-5 bottom-36 z-20 inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs shadow-lg border cursor-pointer nm-glass"
            style="color: var(--accent); border-color: var(--accent-line)"
            @click="scrollToBottom"
          >
            <NmIcon name="arrow-down" :size="13" />
            <span>回到底部</span>
          </button>

          <!-- 底部输入停靠区（干净通用，彻底移除私人档位按钮） -->
          <div v-if="currentSaveId" class="border-t nm-glass px-3.5 sm:px-6 pt-2.5 nm-safe-bottom shrink-0 space-y-2">
            <div class="nm-read-col space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-1.5 text-xs" style="color: var(--fg-muted)">
                <div class="flex flex-wrap items-center gap-1.5">
                  <NmTooltip text="点选正文中的任意句子进行收藏或特写续写">
                    <button
                      class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border cursor-pointer transition"
                      :style="pickMode ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)' : 'border-color: var(--border)'"
                      @click="pickMode = !pickMode; selectedQuote = null"
                    >
                      <NmIcon name="quote" :size="12" />
                      <span>{{ pickMode ? '划句中' : '划句' }}</span>
                    </button>
                  </NmTooltip>

                  <NmTooltip text="停留在当前时刻细写画面，不推进时间">
                    <button
                      class="px-2 py-0.5 rounded-md border cursor-pointer"
                      style="border-color: var(--border)"
                      :disabled="isGenerating || turns.length === 0"
                      @click="runLens('hold')"
                    >
                      慢镜头
                    </button>
                  </NmTooltip>

                  <NmTooltip v-if="presentNpcNames.length > 0" text="切换在场角色的视角补写这一刻">
                    <button
                      class="px-2 py-0.5 rounded-md border cursor-pointer hidden sm:inline-block"
                      style="border-color: var(--border)"
                      :disabled="isGenerating || turns.length === 0"
                      @click="runLens('her')"
                    >
                      {{ lensHerChar || presentNpcNames[0] }}视角
                    </button>
                  </NmTooltip>
                </div>

                <!-- 预设快切 + 柔和冲突徽章（点击直达预设页开关条目） -->
                <div class="flex items-center gap-1.5">
                  <select
                    v-if="stPresets.length > 0"
                    data-testid="play-preset-select"
                    :value="selectedStPreset"
                    aria-label="切换聊天预设"
                    class="nm-soft border rounded-md px-2 py-0.5 text-[11px] max-w-[160px] sm:max-w-[220px]"
                    @change="onSelectPreset(($event.target as HTMLSelectElement).value)"
                  >
                    <option v-for="p in stPresets" :key="p.name" :value="p.name">{{ p.name }}</option>
                  </select>
                  <NmTooltip v-if="activeConflictCount > 0" text="已自动停用与叙忆冲突的旧指令，点击前往预设页查看或恢复">
                    <button
                      data-testid="btn-conflict-badge"
                      class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] cursor-pointer"
                      style="border-color: var(--ok); color: var(--ok)"
                      @click="nav = 'presets'"
                    >
                      <NmIcon name="shield" :size="12" />
                      <span>已停用 {{ activeConflictCount }} 冲突</span>
                    </button>
                  </NmTooltip>
                </div>
              </div>

              <!-- 沙箱卡片注册的底部快捷按钮栏 -->
              <div v-if="allPanelButtons.length > 0" class="flex flex-wrap gap-1.5">
                <button
                  v-for="(btn, bi) in allPanelButtons"
                  :key="`${btn.panelName}_${btn.name}_${bi}`"
                  class="px-2.5 py-1 rounded-lg nm-soft border text-xs cursor-pointer hover:opacity-90"
                  style="border-color: var(--accent-line); color: var(--accent)"
                  @click="clickPanelButton(btn)"
                >
                  {{ btn.name }}
                </button>
              </div>

              <div class="flex items-end gap-2">
                <textarea
                  ref="inputAreaRef"
                  v-model="inputText"
                  rows="1"
                  placeholder="输入你的行动、对话，或（场外指令）… Ctrl+Enter 发送"
                  class="flex-1 nm-soft border rounded-xl px-3.5 py-2.5 text-sm resize-none focus:outline-none leading-snug"
                  @input="autoResizeInput"
                  @keydown.ctrl.enter.prevent="isGenerating ? stopCurrentTurn() : sendTurn()"
                ></textarea>
                <button
                  data-testid="btn-send"
                  class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl font-semibold text-sm cursor-pointer shrink-0"
                  :style="isGenerating ? 'background: var(--danger); color: #fff' : 'background: var(--accent); color: var(--accent-ink)'"
                  @click="isGenerating ? stopCurrentTurn() : sendTurn()"
                >
                  <NmIcon :name="isGenerating ? 'stop' : 'send'" :size="14" />
                  <span>{{ isGenerating ? '停止' : '发送' }}</span>
                </button>
              </div>
            </div>
          </div>
        </main>

        <!-- 右栏：对称叙忆栏（含本页世界书快查与用户画像） -->
        <template v-if="showDrawer && currentSaveId && saveConfig">
          <div
            v-if="viewportW < 1024"
            class="fixed inset-0 z-40 bg-black/55 flex justify-end"
            @click.self="showDrawer = false"
          >
            <LifecycleDrawer
              ref="drawerRef"
              :save-id="currentSaveId"
              :world-book="saveConfig.worldBook"
              :user-role="saveConfig.userRole"
              :theme="theme"
              :scene-text="sceneText"
              :vars-obj="varsObj"
              :var-schema="varSchema"
              :characters="characters"
              :drawer-panels="drawerPanels"
              :persona-roles="personaRoles"
              :st-personas="stNativePersonas"
              show-close
              @close="showDrawer = false"
              @open-studio="openStudioPage($event)"
              @refresh-save="openSave(currentSaveId)"
              @toast="(m) => showToast(m, 'info')"
              @vars-updated="varsObj = $event"
              @send-turn="sendTurn({ text: $event.text, narr: $event.narr })"
            />
          </div>
          <LifecycleDrawer
            v-else
            ref="drawerRef"
            :save-id="currentSaveId"
            :world-book="saveConfig.worldBook"
            :user-role="saveConfig.userRole"
            :theme="theme"
            :scene-text="sceneText"
            :vars-obj="varsObj"
            :var-schema="varSchema"
            :characters="characters"
            :drawer-panels="drawerPanels"
            :persona-roles="personaRoles"
            :st-personas="stNativePersonas"
            @open-studio="openStudioPage($event)"
            @refresh-save="openSave(currentSaveId)"
            @toast="(m) => showToast(m, 'info')"
            @vars-updated="varsObj = $event"
            @send-turn="sendTurn({ text: $event.text, narr: $event.narr })"
          />
        </template>
      </div>

      <!-- ==================== 视图 2：多卡搜索/筛选/分页 + 父子级「正在玩的卡」 ==================== -->
      <CardsLibraryView
        v-else-if="nav === 'cards'"
        :worlds="worlds"
        :st-library-cards="stLibraryCards"
        :active-cards="activeCards"
        @start-new-game="openNewGameForWorld"
        @resume-save="openSave($event, true)"
        @open-studio="openStudioPage($event || '')"
        @sync-st="syncWorldCardToSt"
        @import-st-card="importFromStLibrary"
        @upload-png="onUploadStPng"
        @toggle-favorite="toggleWorldFavorite"
        @delete-world="deleteWorldCard"
      />

      <!-- ==================== 视图 3：酒馆式「预设 / 正则 / 脚本」工作台 ==================== -->
      <PresetManager
        v-else-if="nav === 'presets'"
        :presets="stPresets"
        :selected-preset="selectedStPreset"
        :has-active-save="Boolean(currentSaveId)"
        :active-world="saveConfig?.worldBook || ''"
        @update:selected-preset="onSelectPreset"
        @refresh-presets="refreshAll(false)"
        @extensions-changed="refreshExtensions"
        @open-studio="openStudioPage($event)"
        @open-preview="showPromptPreview = true"
        @toast="({ text, tone }) => showToast(text, tone || 'info')"
      />

      <!-- ==================== 视图 4：设置 ==================== -->
      <main v-else class="flex-1 overflow-y-auto p-4 sm:p-7 pb-24 lg:pb-10 nm-safe-top nm-reading-stage">
        <div class="max-w-4xl mx-auto space-y-5">
          <!-- 0. 版本与在线更新 -->
          <section data-testid="settings-updater" class="nm-surface border rounded-2xl p-5 space-y-3 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <h2 class="text-sm font-bold" style="color: var(--fg-strong)">版本与在线更新</h2>
                <span
                  v-if="updateInfo?.hasUpdate && !updateAppliedNotice"
                  class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold"
                  style="background: var(--accent); color: var(--accent-ink)"
                >
                  发现新版本
                </span>
                <span
                  v-else-if="updateInfo?.ok && !updateInfo.hasUpdate"
                  class="px-2 py-0.5 rounded-full text-[10.5px]"
                  style="background: var(--bg-soft); color: var(--ok)"
                >
                  已是最新
                </span>
              </div>
              <div class="flex items-center gap-2">
                <button
                  data-testid="btn-check-update"
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border cursor-pointer disabled:opacity-50"
                  style="border-color: var(--border)"
                  :disabled="checkingUpdate || applyingUpdate"
                  @click="checkPluginUpdate(true)"
                >
                  <NmIcon name="refresh" :size="12" />
                  <span>{{ checkingUpdate ? '检查中…' : '检查更新' }}</span>
                </button>
                <NmPopconfirm
                  v-if="updateInfo?.hasUpdate && !updateAppliedNotice"
                  title="原地更新叙忆到最新版本？"
                  desc="仅更新插件程序与界面文件，不卸载、不改动你的存档、角色卡与预设；完成后重启 SillyTavern 即生效。"
                  confirm-text="立即更新"
                  @confirm="applyPluginUpdateNow"
                >
                  <button
                    data-testid="btn-apply-update"
                    class="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer disabled:opacity-50"
                    style="background: var(--accent); color: var(--accent-ink)"
                    :disabled="applyingUpdate"
                  >
                    <NmIcon name="download" :size="12" />
                    <span>{{ applyingUpdate ? '正在更新…' : '一键更新' }}</span>
                  </button>
                </NmPopconfirm>
              </div>
            </div>

            <NmAlert v-if="updateAppliedNotice" tone="success">{{ updateAppliedNotice }}</NmAlert>
            <NmAlert v-else-if="updateInfo && !updateInfo.ok && updateInfo.error" tone="warning">
              无法连接 GitHub 检查更新（{{ updateInfo.error }}），不影响本地离线游玩。
            </NmAlert>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div class="nm-soft border rounded-xl px-3 py-2 space-y-0.5" style="border-color: var(--border)">
                <div style="color: var(--fg-muted)">当前已安装版本</div>
                <div class="font-mono font-semibold" style="color: var(--fg-strong)">
                  v{{ updateInfo?.currentVersion || kernel?.pluginVersion || kernel?.plugin?.version || '0.1.0' }}
                  <span class="opacity-70 ml-1">({{ updateInfo?.currentCommitShort || kernel?.pluginCommit || 'local' }})</span>
                </div>
              </div>
              <div class="nm-soft border rounded-xl px-3 py-2 space-y-0.5" style="border-color: var(--border)">
                <div style="color: var(--fg-muted)">GitHub 最新成品版（dist-plugin）</div>
                <div class="font-mono font-semibold" style="color: var(--fg-strong)">
                  <template v-if="updateInfo?.latestCommitShort">
                    v{{ updateInfo.latestVersion }}
                    <span class="opacity-70 ml-1">({{ updateInfo.latestCommitShort }})</span>
                  </template>
                  <span v-else class="font-sans font-normal" style="color: var(--fg-muted)">尚未检查</span>
                </div>
              </div>
            </div>

            <div v-if="updateInfo?.latestMessage" class="text-[11.5px] leading-relaxed" style="color: var(--fg-muted)">
              最近更新说明：<span style="color: var(--fg)">{{ updateInfo.latestMessage }}</span>
            </div>
            <div class="text-[11px]" style="color: var(--fg-muted)">
              原地更新无需卸载重装，不会覆盖任何存档、角色卡或预设。也可在 SillyTavern 的 <code>config.yaml</code> 中开启 <code>enableServerPluginsAutoUpdate: true</code>，让酒馆启动时自动拉取更新。
            </div>
          </section>

          <!-- 1. 外观与阅读排版 -->
          <section class="nm-surface border rounded-2xl p-5 space-y-3 text-xs">
            <h2 class="text-sm font-bold" style="color: var(--fg-strong)">外观与阅读排版</h2>
            <div class="flex flex-wrap items-center gap-2">
              <span style="color: var(--fg-muted)">配色主题：</span>
              <button
                v-for="t in (['ink', 'warm', 'paper', 'auto'] as const)"
                :key="t"
                class="px-3 py-1 rounded-lg border cursor-pointer"
                :style="theme === t ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)' : 'border-color: var(--border)'"
                @click="setTheme(t)"
              >
                {{ t === 'ink' ? '墨夜' : t === 'warm' ? '暖咖' : t === 'paper' ? '纸白' : '跟随系统' }}
              </button>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <label class="space-y-1">
                <div class="flex justify-between"><span>正文字号</span><span class="font-mono">{{ fontSize }}px</span></div>
                <input v-model.number="fontSize" type="range" min="13" max="24" step="0.5" class="w-full" @input="applyTypography" />
              </label>
              <label class="space-y-1">
                <div class="flex justify-between"><span>行高</span><span class="font-mono">{{ lineHeight }}</span></div>
                <input v-model.number="lineHeight" type="range" min="1.45" max="2.3" step="0.05" class="w-full" @input="applyTypography" />
              </label>
              <label class="space-y-1">
                <div class="flex justify-between"><span>正文最大宽度</span><span class="font-mono">{{ readWidth }}px</span></div>
                <input v-model.number="readWidth" type="range" min="580" max="1040" step="20" class="w-full" @input="applyTypography" />
              </label>
            </div>
          </section>

          <!-- 2. 用户人设（我的身份卡） -->
          <PersonaManager
            @updated="applyPersonasState($event)"
            @toast="({ text, tone }) => showToast(text, tone || 'info')"
          />

          <!-- 3. 多渠道 API、分槽位策略与后台并发 -->
          <ChannelManager
            @updated="engineInfo = $event"
            @toast="({ text, tone }) => showToast(text, tone || 'info')"
          />

          <!-- 3. 插画生成（NovelAI） -->
          <section class="nm-surface border rounded-2xl p-5 space-y-3">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-bold" style="color: var(--fg-strong)">插画生成（NovelAI）</h2>
              <button class="px-2.5 py-1 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="checkNaiQuota">
                查询剩余点数
              </button>
            </div>
            <div class="text-xs" style="color: var(--fg-muted)">
              密钥状态：
              <b :style="{ color: 'var(--fg)' }">
                {{
                  naiConfig.tokenSource === 'narramem'
                    ? `已配置叙忆独立密钥 (${naiConfig.maskedToken})`
                    : naiConfig.tokenSource === 'st-novel'
                      ? `已自动复用原版酒馆 NovelAI 密钥 (${naiConfig.maskedToken})`
                      : '未配置'
                }}
              </b>
              <span v-if="naiQuotaText" class="ml-3" style="color: var(--accent)">{{ naiQuotaText }}</span>
            </div>
            <NmAlert v-if="naiWarning" tone="warning">{{ naiWarning }}</NmAlert>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
              <select v-model="naiConfig.model" class="nm-soft border rounded-lg px-3 py-2">
                <option value="nai-diffusion-4-5-full">NAI Diffusion 4.5 Full</option>
                <option value="nai-diffusion-4-5-curated">NAI Diffusion 4.5 Curated</option>
                <option value="nai-diffusion-5-full">NAI Diffusion 5 Full</option>
                <option value="nai-diffusion-5-full-medium">NAI Diffusion 5 Full Medium（14步）</option>
              </select>
              <input v-model="naiConfig.token" type="password" placeholder="NovelAI Token（留空自动复用原版酒馆密钥）" class="nm-soft border rounded-lg px-3 py-2" />
              <div class="flex gap-2">
                <input v-model.number="naiConfig.width" type="number" step="64" placeholder="宽" class="w-1/3 nm-soft border rounded-lg px-2 py-2" />
                <input v-model.number="naiConfig.height" type="number" step="64" placeholder="高" class="w-1/3 nm-soft border rounded-lg px-2 py-2" />
                <input v-model.number="naiConfig.steps" type="number" placeholder="步数" class="w-1/3 nm-soft border rounded-lg px-2 py-2" />
              </div>
              <input v-model="naiConfig.artistPrefix" placeholder="全局画风前缀（选填）" class="nm-soft border rounded-lg px-3 py-2" />
              <input v-model="naiConfig.negativePrompt" placeholder="全局负面提示词（选填）" class="md:col-span-2 nm-soft border rounded-lg px-3 py-2" />
              <button class="md:col-span-2 rounded-lg px-3 py-2 font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="saveNaiSettings">
                保存插画参数
              </button>
            </div>
          </section>

          <!-- 4. 启动入口设置 -->
          <section class="nm-surface border rounded-2xl p-5 space-y-3">
            <h2 class="text-sm font-bold" style="color: var(--fg-strong)">启动入口设置</h2>
            <div class="text-xs space-y-1" style="color: var(--fg-muted)">
              <div>
                当前状态：
                <b :style="{ color: 'var(--fg)' }">
                  {{ kernel?.takeover.enabled ? '默认打开叙忆（随时可访问 /classic 回到原版酒馆）' : '默认打开原版酒馆（通过顶栏「叙忆」入口进入）' }}
                </b>
              </div>
              <div>原文件备份状态：<b :style="{ color: 'var(--ok)' }">{{ kernel?.takeover.integrity === 'patched-intact' || kernel?.takeover.integrity === 'clean' ? '完好，可一键恢复原版' : kernel?.takeover.integrity }}</b></div>
            </div>
            <div class="flex flex-wrap gap-2 pt-1 text-xs">
              <button
                class="px-3.5 py-1.5 rounded-lg cursor-pointer font-semibold"
                style="background: var(--accent); color: var(--accent-ink)"
                @click="pendingTakeoverAction = 'enable'"
              >
                设为默认进入叙忆
              </button>
              <button
                class="px-3.5 py-1.5 rounded-lg border cursor-pointer"
                style="border-color: var(--border)"
                @click="pendingTakeoverAction = 'disable'"
              >
                还原为原版酒馆入口
              </button>
            </div>
          </section>

          <!-- 5. 关于与原创记忆架构署名 -->
          <section class="nm-surface border rounded-2xl p-5 space-y-2 text-xs">
            <h2 class="text-sm font-bold" style="color: var(--fg-strong)">关于叙忆（Narramem）与原创署名</h2>
            <p class="leading-relaxed" style="color: var(--fg-muted)">
              <b :style="{ color: 'var(--fg)' }">「叙忆（Narramem）」原创记忆架构</b>（三轨并发誊录、六组白名单落盘、用户画像归纳、时间线压缩、长局档案整理回滚、局部补算与 60 轮快照回退）由原作者 <b :style="{ color: 'var(--accent)' }">三明月 (sanmingyue)</b> 独立原创设计。
            </p>
            <p class="leading-relaxed" style="color: var(--fg-muted)">
              任何引用、适配或基于本项目二次开发，均必须显著保留原作者「三明月 (sanmingyue)」对「叙忆」记忆结构的署名；未经原作者书面授权，不得用于商业用途或篡改归属声明。
            </p>
          </section>
        </div>
      </main>

      <!-- 移动端底部毛玻璃主导航 -->
      <nav
        v-if="isMobile && !hideMobileTabs"
        data-testid="mobile-bottom-tabs"
        class="fixed left-0 right-0 bottom-0 z-30 border-t nm-glass flex items-stretch justify-around px-2 pt-1.5 nm-safe-bottom"
      >
        <button
          v-for="item in ([
            { id: 'play', icon: 'play', label: '对话' },
            { id: 'cards', icon: 'cards', label: '角色卡' },
            { id: 'presets', icon: 'layers', label: '预设' },
            { id: 'settings', icon: 'settings', label: '设置' },
          ] as const)"
          :key="item.id"
          :data-testid="`mobile-nav-${item.id}`"
          class="flex-1 flex flex-col items-center justify-center py-1.5 rounded-lg text-[11px] gap-1 cursor-pointer"
          :style="nav === item.id ? 'color: var(--accent); background: var(--accent-soft); font-weight: 600' : 'color: var(--fg-muted)'"
          @click="nav = item.id"
        >
          <span class="relative inline-flex">
            <NmIcon :name="item.icon" :size="17" />
            <span
              v-if="item.id === 'settings' && updateInfo?.hasUpdate && !updateAppliedNotice"
              class="absolute -top-0.5 -right-1 w-2 h-2 rounded-full"
              style="background: var(--accent)"
            />
          </span>
          <span>{{ item.label }}</span>
        </button>
      </nav>
    </div>

    <!-- 悬浮 / 整屏沙箱面板 -->
    <template v-if="currentSaveId && saveConfig">
      <CardHost
        v-for="p in floatPanels"
        :key="`float_${p.index}`"
        :save-id="currentSaveId"
        :world-book="saveConfig.worldBook"
        :user-role="saveConfig.userRole"
        :panel-index="p.index"
        :panel-name="p.name"
        spot="悬浮"
        :theme="theme"
        :vars-snapshot="varsObj"
        @vars-updated="varsObj = $event"
        @send-turn="sendTurn({ text: $event.text, narr: $event.narr })"
      />
      <CardHost
        v-if="fullscreenPanel"
        :save-id="currentSaveId"
        :world-book="saveConfig.worldBook"
        :user-role="saveConfig.userRole"
        :panel-index="fullscreenPanel.index"
        :panel-name="fullscreenPanel.name"
        spot="整屏"
        :theme="theme"
        :vars-snapshot="varsObj"
        @vars-updated="varsObj = $event"
        @send-turn="sendTurn({ text: $event.text, narr: $event.narr })"
        @exit-fullscreen="fullscreenPanel = null"
      />
    </template>

    <!-- L5 Modal：提示词组装预览 -->
    <PromptPreviewModal
      :open="showPromptPreview"
      :save-id="currentSaveId"
      :st-preset-name="selectedStPreset"
      :input-text="inputText"
      :muted-identifiers="mutedIds"
      :unmuted-identifiers="unmutedIds"
      @close="showPromptPreview = false"
      @toggle-unmute="toggleUnmuteConflict"
    />

    <!-- L5 Modal：开启新对话 -->
    <NmModal
      :open="showNewGameModal"
      title="开启新对话"
      subtitle="直接加载角色卡开场白与初始状态，不消耗模型额度"
      max-width="md"
      @close="showNewGameModal = false"
    >
      <div class="space-y-3 text-xs">
        <div>
          <label class="block mb-1" style="color: var(--fg-muted)">选择角色卡 / 世界书</label>
          <select v-model="newWorld" class="w-full nm-soft border rounded-lg px-3 py-2" @change="onWorldChange">
            <option v-for="w in worlds" :key="w.name" :value="w.name">
              {{ w.name }}（{{ w.cards }} 条设定{{ w.hasVars ? ' · 含状态栏' : '' }}）
            </option>
          </select>
        </div>
        <div v-if="selectedWorldObj && selectedWorldObj.openings.length > 0">
          <label class="block mb-1" style="color: var(--fg-muted)">选择开场白</label>
          <select v-model="newOpening" class="w-full nm-soft border rounded-lg px-3 py-2">
            <option v-for="op in selectedWorldObj.openings" :key="op" :value="op">{{ op }}</option>
          </select>
        </div>

        <!-- 用户人设 / 我的身份卡选择 -->
        <div class="space-y-1.5 pt-1 border-t" style="border-color: var(--border)">
          <div class="flex items-center justify-between gap-2">
            <label style="color: var(--fg-muted)">选择用户人设 / 身份卡</label>
            <button
              type="button"
              class="text-[11px] underline cursor-pointer"
              style="color: var(--accent)"
              @click="showNewGameModal = false; nav = 'settings'"
            >
              管理身份卡
            </button>
          </div>
          <select
            data-testid="new-game-persona-select"
            :value="newRoleSource"
            class="w-full nm-soft border rounded-lg px-3 py-2"
            @change="selectNewGamePersona(($event.target as HTMLSelectElement).value)"
          >
            <option value="">临时手填称呼（不绑定身份卡）</option>
            <optgroup v-if="personaRoles.length > 0" label="叙忆身份卡">
              <option v-for="r in personaRoles" :key="r.name" :value="`narramem:${r.name}`">
                {{ r.name }}{{ r.isDefault ? '（默认）' : '' }} · {{ r.mode === 'narrator' ? '旁白/观察者' : '具体角色' }}{{ r.summary ? ` — ${r.summary}` : '' }}
              </option>
            </optgroup>
            <optgroup v-if="stNativePersonas.length > 0" label="原版酒馆人设">
              <option v-for="sp in stNativePersonas" :key="sp.avatarKey" :value="`st:${sp.avatarKey}`">
                酒馆人设：{{ sp.name }}{{ sp.isDefault ? '（默认）' : '' }}
              </option>
            </optgroup>
          </select>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label class="block mb-1" style="color: var(--fg-muted)">本局称呼（替换 {{ '{' }}{{ '{' }}user{{ '}' }}{{ '}' }}）</label>
            <input v-model="newRole" class="w-full nm-soft border rounded-lg px-3 py-2" />
          </div>
          <div>
            <label class="block mb-1" style="color: var(--fg-muted)">身份模式</label>
            <select v-model="newRoleMode" class="w-full nm-soft border rounded-lg px-3 py-2">
              <option value="character">具体角色（亲自入场互动）</option>
              <option value="narrator">旁白 / 观察者（不强行入场）</option>
            </select>
          </div>
        </div>

        <details :open="Boolean(newRoleBody)" class="nm-soft border rounded-xl p-2.5" style="border-color: var(--border)">
          <summary class="cursor-pointer select-none text-[11px]" style="color: var(--fg-muted)">
            {{ newRoleBody ? `本局注入人设正文（${newRoleBody.length} 字，可微调）` : '展开补充本局临时人设设定（选填）' }}
          </summary>
          <textarea
            v-model="newRoleBody"
            rows="4"
            placeholder="外貌、性格、行事习惯、底线等（仅影响本局，不改原身份卡）…"
            class="w-full mt-2 nm-surface border rounded-lg p-2 text-[11.5px] leading-relaxed"
          ></textarea>
        </details>
      </div>
      <template #footer>
        <button class="px-3.5 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="showNewGameModal = false">取消</button>
        <button data-testid="btn-confirm-bootstrap" class="px-4 py-1.5 rounded-lg text-xs cursor-pointer font-semibold" style="background: var(--accent); color: var(--accent-ink)" @click="createNewSave">
          开始对话
        </button>
      </template>
    </NmModal>

    <!-- L5 Modal：老卡 PNG 导入诊断报告 -->
    <NmModal
      :open="Boolean(importReport)"
      :title="`角色卡导入完成：${importReport?.worldName || ''}`"
      :subtitle="importReport?.readyToPlay ? '已自动整理为叙忆结构，可直接开始对话' : '包含旧式脚本或变量规则，建议在角色卡工坊完成转换'"
      max-width="md"
      @close="importReport = null"
    >
      <div v-if="importReport" class="space-y-3 text-xs">
        <div v-if="importReport.stats" class="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <div class="nm-soft border rounded-xl p-2.5">
            <div style="color: var(--fg-muted)">常驻设定</div>
            <div class="font-semibold mt-0.5">{{ importReport.stats.constantEntries }} 条</div>
          </div>
          <div class="nm-soft border rounded-xl p-2.5">
            <div style="color: var(--fg-muted)">关键词触发</div>
            <div class="font-semibold mt-0.5">{{ importReport.stats.keywordEntries }} 条</div>
          </div>
          <div class="nm-soft border rounded-xl p-2.5">
            <div style="color: var(--fg-muted)">待转换旧项</div>
            <div class="font-semibold mt-0.5" style="color: var(--accent)">
              {{ (importReport.stats.pendingConvertEntries || 0) + (importReport.stats.pendingScripts || 0) }} 项
            </div>
          </div>
        </div>
        <div v-if="importReport.legacyNotes.length > 0" class="nm-soft border rounded-xl p-3 space-y-1">
          <div v-for="(note, i) in importReport.legacyNotes" :key="i">· {{ note }}</div>
        </div>
      </div>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="importReport = null">关闭</button>
        <button
          v-if="importReport"
          class="px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
          style="background: var(--accent); color: var(--accent-ink)"
          @click="const w = importReport.worldName; importReport = null; openStudioPage(w)"
        >
          在角色卡工坊中转换/查看
        </button>
      </template>
    </NmModal>

    <!-- L5 Modal：切换启动入口确认（需重启酒馆说明） -->
    <NmModal
      :open="Boolean(pendingTakeoverAction)"
      :title="pendingTakeoverAction === 'enable' ? '设为默认进入叙忆？' : '还原为原版 SillyTavern 启动入口？'"
      subtitle="变更将在重启 SillyTavern 后生效，你的全部存档与原版数据不受影响"
      max-width="sm"
      @close="pendingTakeoverAction = null"
    >
      <p class="text-xs leading-relaxed" style="color: var(--fg-muted)">
        {{
          pendingTakeoverAction === 'enable'
            ? '启用后，直接打开酒馆首页将进入叙忆纯净界面；你随时可以通过顶部或 /classic 路径切回原版 SillyTavern。'
            : '还原后，将逐字节恢复原版 SillyTavern 启动文件，首页恢复原版界面；叙忆仍可通过扩展入口访问。'
        }}
      </p>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="pendingTakeoverAction = null">取消</button>
        <button
          class="px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
          style="background: var(--accent); color: var(--accent-ink)"
          @click="confirmTakeoverAction"
        >
          确认切换
        </button>
      </template>
    </NmModal>

    <!-- L2 右下角堆栈式轻提示 -->
    <NmToastHost :items="toasts" />
  </div>
</template>
