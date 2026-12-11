<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { apiRequest, streamNdjson } from '../api/client';
import LegacyMigrationWizard from './LegacyMigrationWizard.vue';
import NmIcon from './NmIcon.vue';
import StudioVisualEditor from './StudioVisualEditor.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';
import NmTooltip from './ui/NmTooltip.vue';

interface WorldInfo {
  name: string;
  cards: number;
  summary: string;
  openings: string[];
  stSynced?: boolean;
  stFileName?: string;
}

interface PresetOption {
  name: string;
  builtin?: boolean;
}

interface StagedProposal {
  path: string;
  beforeContent: string;
  newContent: string;
  isNew: boolean;
  isDelete?: boolean;
  issues?: Array<{ severity: string; message: string }>;
}

const props = defineProps<{
  worlds: WorldInfo[];
  presets?: PresetOption[];
  initialWorld?: string;
  initialPrompt?: string;
  standalone?: boolean;
}>();

const emit = defineEmits<{
  (e: 'refresh-worlds'): void;
  (e: 'play-world', worldName: string): void;
  (e: 'toast', msg: string): void;
  (e: 'back'): void;
}>();

// 手机端三页切换：文件 / 编辑与预览 / 对话
const mobileCol = ref<'tree' | 'editor' | 'chat'>('chat');
const centerView = ref<'editor' | 'legacy' | 'audit' | 'guides'>('editor');
const legacyWizardRef = ref<InstanceType<typeof LegacyMigrationWizard> | null>(null);

// 伪 IDE 双模式：真 Coding Agent（默认） / 按次兼容伪 Agent（支持选套玩家酒馆预设壳）
const studioMode = ref<'agent' | 'pseudo'>('agent');
const presetShellName = ref<string>('default');
const confirmBeforeWrite = ref<boolean>(false);

const selectedWorld = ref(props.initialWorld || '');
const cardSearch = ref('');
const newWorldName = ref('');
const quickNewName = ref('');

const files = ref<Array<{ path: string; size: number; isPending: boolean }>>([]);
const touchedFiles = ref<Set<string>>(new Set());
const activeFilePath = ref('');
const activeFileContent = ref('');
const selectedSnippet = ref('');
const syncingSt = ref(false);

const history = ref<Array<{
  ts: string;
  role: 'user' | 'assistant';
  content: string;
  actions?: Array<{ cmd: string; target: string; ok: boolean; detail: string; file?: string }>;
  changedFiles?: string[];
  turnId?: number;
}>>([]);
const auditReport = ref<{ errorCount: number; warningCount: number; issues: any[] } | null>(null);
const guides = ref<Array<{ id: string; title: string; summary: string; content: string }>>([]);
const activeGuideId = ref('写卡必读');

// 对话与流式实时工具轨迹
const chatInput = ref('');
const attachments = ref<Array<{ name: string; content: string }>>([]);
const isRunning = ref(false);
const phaseText = ref('');
const liveActions = ref<Array<{ cmd: string; target: string; ok: boolean; detail: string; file?: string }>>([]);
const chatScrollEl = ref<HTMLElement | null>(null);
let abortCtrl: AbortController | null = null;

// 写前确认模式暂存草案（红绿 Diff）
const pendingProposals = ref<StagedProposal[]>([]);
const activeProposalIdx = ref(0);

const currentWorldInfo = computed(() => props.worlds.find((w) => w.name === selectedWorld.value) || null);

const filteredWorlds = computed(() => {
  const q = cardSearch.value.trim().toLowerCase();
  if (!q) return props.worlds;
  return props.worlds.filter((w) => w.name.toLowerCase().includes(q) || (w.summary || '').toLowerCase().includes(q));
});

const currentProposal = computed(() => {
  if (!pendingProposals.value.length) return null;
  const byFile = pendingProposals.value.find((p) => p.path === activeFilePath.value);
  return byFile || pendingProposals.value[activeProposalIdx.value] || null;
});

const hasPendingLegacy = computed(() =>
  files.value.some((f) => f.isPending || f.path === '_原卡.json' || f.path === '_导入报告.json'),
);

const groupedFiles = computed(() => {
  const groups: Array<{ label: string; items: typeof files.value }> = [
    { label: '世界与设定', items: [] },
    { label: '角色与身份', items: [] },
    { label: '变量与状态栏', items: [] },
    { label: '开场白', items: [] },
    { label: '面板与脚本', items: [] },
    { label: '老卡原始资料', items: [] },
  ];
  for (const f of files.value) {
    if (f.isPending || f.path === '_原卡.json' || f.path === '_导入报告.json') groups[5]!.items.push(f);
    else if (f.path === '变量.md') groups[2]!.items.push(f);
    else if (f.path.includes('开场白')) groups[3]!.items.push(f);
    else if (f.path.includes('人物') || f.path.includes('角色') || f.path.startsWith('身份_')) groups[1]!.items.push(f);
    else if (/\.(html|css|js|mjs)$/i.test(f.path)) groups[4]!.items.push(f);
    else groups[0]!.items.push(f);
  }
  return groups.filter((g) => g.items.length > 0);
});

const starterPrompts = computed(() => {
  if (hasPendingLegacy.value) {
    return [
      '帮我检查这张老卡里有哪些 MVU 变量和状态栏，只先整理一份干净的 变量.md。',
      '只帮我把默认开场白改成符合叙忆格式的开场白并补齐 ## 开局 初始状态。',
      '帮我把当前打开的这份待转化文件改成叙忆原生语法，不要动其他文件。',
      '帮我全面体检当前卡，直接修好所有硬错误。',
    ];
  }
  return [
    '我想从零做一张古代雨夜茶馆武侠卡，带银两和人物好感单尾状态栏，帮我建卡并写出完整设定与开场白。',
    '帮我给当前这张卡加一位性格鲜明的新角色，并顺手补一条她专属的触发事件。',
    '给当前这张卡加上一套变量与简洁单尾状态栏，并同步补进开场白的 ## 开局。',
    '帮我全面体检一下当前这张卡，把死条目或格式问题直接修好。',
  ];
});

async function scrollChat() {
  await nextTick();
  if (chatScrollEl.value) chatScrollEl.value.scrollTop = chatScrollEl.value.scrollHeight;
}

async function loadMeta() {
  const res = await apiRequest<{ guides: any[] }>('/studio/guides').catch(() => ({ guides: [] }));
  guides.value = res.guides || [];
  if (guides.value.length && !guides.value.some((g) => g.id === activeGuideId.value)) {
    activeGuideId.value = guides.value[0]!.id;
  }
}

async function selectWorld(name: string, autoOpenFile = true) {
  selectedWorld.value = name;
  activeFilePath.value = '';
  activeFileContent.value = '';
  selectedSnippet.value = '';
  pendingProposals.value = [];
  touchedFiles.value = new Set();

  if (!name) {
    files.value = [];
    auditReport.value = null;
    const cRes = await apiRequest<{ history: any[] }>('/studio/chat').catch(() => ({ history: [] }));
    history.value = cRes.history || [];
    await scrollChat();
    return;
  }

  const w = encodeURIComponent(name);
  const [fRes, cRes, aRes] = await Promise.all([
    apiRequest<{ files: any[] }>(`/studio/worlds/${w}/files`).catch(() => ({ files: [] })),
    apiRequest<{ history: any[] }>(`/studio/worlds/${w}/chat`).catch(() => ({ history: [] })),
    apiRequest<{ report: any }>(`/studio/worlds/${w}/audit`).catch(() => ({ report: null })),
  ]);
  files.value = fRes.files || [];
  history.value = cRes.history || [];
  auditReport.value = aRes.report;

  if (autoOpenFile) {
    const hasLegacyRaw = files.value.some((x) => x.path === '_原卡.json');
    if (hasLegacyRaw) {
      centerView.value = 'legacy';
      mobileCol.value = 'editor';
    } else {
      const preferred =
        files.value.find((x) => x.path === '变量.md') ||
        files.value.find((x) => !x.isPending && x.path.endsWith('.md')) ||
        files.value.find((x) => x.path === '_卡片信息.json');
      if (preferred) {
        await openFile(preferred.path, false);
      }
    }
  }
  await scrollChat();
}

async function createBlankWorld() {
  const name = newWorldName.value.trim();
  if (!name) return;
  try {
    const res = await apiRequest<{ worldName: string; stSynced?: boolean }>('/studio/worlds/create', {
      method: 'POST',
      body: { worldName: name },
    });
    newWorldName.value = '';
    emit('refresh-worlds');
    emit('toast', `已新建角色卡「${res.worldName}」${res.stSynced ? '（已同步至酒馆卡库）' : ''}`);
    await selectWorld(res.worldName);
    mobileCol.value = 'chat';
  } catch (err: any) {
    emit('toast', `新建失败：${err?.message || String(err)}`);
  }
}

async function onUploadOldPngInStudio(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const res = await apiRequest<{ worldName: string; lossless?: boolean; readyToPlay?: boolean }>('/worlds/import-st-png', {
      method: 'POST',
      body: { pngBase64: base64 },
    });
    emit('refresh-worlds');
    if (res.lossless) {
      emit('toast', `已 100% 无损还原叙忆角色卡「${res.worldName}」，可直接开玩或继续编辑`);
    } else {
      emit('toast', `已拆包导入「${res.worldName}」，已打开「老卡分步移植」可视化向导`);
    }
    await selectWorld(res.worldName);
    if (!res.lossless) {
      centerView.value = 'legacy';
      mobileCol.value = 'editor';
    } else {
      mobileCol.value = 'chat';
    }
  } catch (err: any) {
    emit('toast', `导入失败：${err?.message || String(err)}`);
  } finally {
    input.value = '';
  }
}

async function createTemplate(templateType: 'world' | 'character' | 'lore' | 'vars' | 'opening') {
  if (!selectedWorld.value) return;
  try {
    const res = await apiRequest<{ path: string; content: string }>(
      `/studio/worlds/${encodeURIComponent(selectedWorld.value)}/template`,
      {
        method: 'POST',
        body: { templateType, name: quickNewName.value.trim() || undefined },
      },
    );
    quickNewName.value = '';
    emit('refresh-worlds');
    emit('toast', `已新建 ${res.path}`);
    await selectWorld(selectedWorld.value, false);
    await openFile(res.path, true);
  } catch (err: any) {
    emit('toast', `新建文件失败：${err?.message || String(err)}`);
  }
}

async function openFile(relPath: string, switchMobile = true) {
  if (!selectedWorld.value || !relPath) return;
  const staged = pendingProposals.value.find((p) => p.path === relPath);
  if (staged && !staged.isDelete) {
    activeFilePath.value = staged.path;
    activeFileContent.value = staged.newContent;
    centerView.value = 'editor';
    if (switchMobile) mobileCol.value = 'editor';
    return;
  }
  try {
    const res = await apiRequest<{ path: string; content: string }>(
      `/studio/worlds/${encodeURIComponent(selectedWorld.value)}/file?path=${encodeURIComponent(relPath)}`,
    );
    activeFilePath.value = res.path;
    activeFileContent.value = res.content;
    selectedSnippet.value = '';
    centerView.value = 'editor';
    if (switchMobile) mobileCol.value = 'editor';
  } catch {
    // 忽略不存在文件
  }
}

async function saveActiveFile() {
  if (!selectedWorld.value || !activeFilePath.value) return;
  try {
    const res = await apiRequest<{ issues: any[]; stSynced?: boolean }>(
      `/studio/worlds/${encodeURIComponent(selectedWorld.value)}/file`,
      {
        method: 'PUT',
        body: { path: activeFilePath.value, content: activeFileContent.value },
      },
    );
    const errs = (res.issues || []).filter((x: any) => x.level === 'error').length;
    emit('toast', errs > 0 ? `已保存 ${activeFilePath.value}（发现 ${errs} 处硬错误）` : `已保存 ${activeFilePath.value}${res.stSynced ? ' · 已同步酒馆卡库' : ''}`);
    emit('refresh-worlds');
    await refreshFileTreeAndAudit();
  } catch (err: any) {
    emit('toast', `保存文件失败：${err?.message || String(err)}`);
  }
}

async function deleteActiveFile() {
  if (!selectedWorld.value || !activeFilePath.value) return;
  const target = activeFilePath.value;
  try {
    await apiRequest(`/studio/worlds/${encodeURIComponent(selectedWorld.value)}/file?path=${encodeURIComponent(target)}`, {
      method: 'DELETE',
    });
    activeFilePath.value = '';
    activeFileContent.value = '';
    emit('toast', `已删除 ${target}（已留历史备份）`);
    emit('refresh-worlds');
    await refreshFileTreeAndAudit();
  } catch (err: any) {
    emit('toast', `删除文件失败：${err?.message || String(err)}`);
  }
}

async function refreshFileTreeAndAudit() {
  if (!selectedWorld.value) return;
  const w = encodeURIComponent(selectedWorld.value);
  const [fRes, aRes] = await Promise.all([
    apiRequest<{ files: any[] }>(`/studio/worlds/${w}/files`).catch(() => ({ files: [] })),
    apiRequest<{ report: any }>(`/studio/worlds/${w}/audit`).catch(() => ({ report: null })),
  ]);
  files.value = fRes.files || [];
  auditReport.value = aRes.report;
}

async function runAudit() {
  if (!selectedWorld.value) return;
  try {
    const res = await apiRequest<{ report: any }>(`/studio/worlds/${encodeURIComponent(selectedWorld.value)}/audit`);
    auditReport.value = res.report;
    centerView.value = 'audit';
    mobileCol.value = 'editor';
    emit('toast', `全卡体检完成：硬错误 ${res.report.errorCount} 处 · 提醒 ${res.report.warningCount} 条`);
  } catch (err: any) {
    emit('toast', `全卡体检失败：${err?.message || String(err)}`);
  }
}

async function syncToStLibrary() {
  if (!selectedWorld.value || syncingSt.value) return;
  syncingSt.value = true;
  try {
    const res = await apiRequest<{ fileName: string }>(`/studio/worlds/${encodeURIComponent(selectedWorld.value)}/sync-st`, {
      method: 'POST',
    });
    emit('refresh-worlds');
    emit('toast', `已无损同步到酒馆角色卡库（${res.fileName}，已挂金色「叙忆」标签）`);
  } catch (err: any) {
    emit('toast', `同步失败：${err?.message || String(err)}`);
  } finally {
    syncingSt.value = false;
  }
}

async function applyPendingProposals() {
  if (!selectedWorld.value || pendingProposals.value.length === 0) return;
  try {
    const res = await apiRequest<{ applied: string[]; audit: any; stSynced?: boolean }>(
      `/studio/worlds/${encodeURIComponent(selectedWorld.value)}/apply-proposals`,
      {
        method: 'POST',
        body: {
          items: pendingProposals.value.map((p) => ({
            path: p.path,
            content: p.newContent,
            isDelete: p.isDelete,
          })),
        },
      },
    );
    const saved = res.applied || [];
    pendingProposals.value = [];
    auditReport.value = res.audit;
    emit('refresh-worlds');
    await refreshFileTreeAndAudit();
    if (activeFilePath.value) await openFile(activeFilePath.value, false);
    emit('toast', `已保存 ${saved.length} 份文件${res.stSynced ? '并同步至酒馆卡库' : ''}`);
  } catch (err: any) {
    emit('toast', `保存失败：${err?.message || String(err)}`);
  }
}

async function onUploadAttachment(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const list = Array.from(input.files || []);
  for (const f of list.slice(0, 4)) {
    const text = await f.text().catch(() => '');
    if (text.trim()) {
      attachments.value.push({ name: f.name, content: text.slice(0, 12000) });
    }
  }
  input.value = '';
}

function stopRunning() {
  if (abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
  }
}

async function sendChat(
  overrideText?: string,
  stepOpts?: { freshContext?: boolean; attachments?: Array<{ name: string; content: string }> },
) {
  const msg = (overrideText ?? chatInput.value).trim();
  if (!msg || isRunning.value) return;

  chatInput.value = '';
  isRunning.value = true;
  phaseText.value = studioMode.value === 'agent' ? 'Agent 正在读取上下文并规划操作…' : '按次引擎正在思考…';
  liveActions.value = [];
  abortCtrl = new AbortController();

  history.value.push({ ts: new Date().toISOString(), role: 'user', content: msg });
  await scrollChat();

  const endpoint = selectedWorld.value
    ? `/studio/worlds/${encodeURIComponent(selectedWorld.value)}/chat`
    : '/studio/chat';
  const sendAttachments = stepOpts?.attachments && stepOpts.attachments.length > 0
    ? stepOpts.attachments
    : attachments.value.length > 0
      ? attachments.value
      : undefined;

  try {
    for await (const ev of streamNdjson(
      endpoint,
      {
        message: msg,
        mode: studioMode.value,
        confirmBeforeWrite: confirmBeforeWrite.value,
        freshContext: Boolean(stepOpts?.freshContext),
        presetShellName: studioMode.value === 'pseudo' ? presetShellName.value : undefined,
        watchingFile: stepOpts?.freshContext ? undefined : activeFilePath.value || undefined,
        selectedText: stepOpts?.freshContext ? undefined : selectedSnippet.value || undefined,
        attachments: sendAttachments,
      },
      abortCtrl.signal,
    )) {
      if (ev.type === 'phase') {
        phaseText.value = ev.text;
      } else if (ev.type === 'action') {
        liveActions.value.push({
          cmd: ev.cmd,
          target: ev.target,
          ok: ev.ok,
          detail: ev.detail,
          file: ev.file,
        });
        await scrollChat();
      } else if (ev.type === 'card_created' && ev.worldName) {
        selectedWorld.value = ev.worldName;
        emit('refresh-worlds');
        emit('toast', `AI 已自动新建角色卡「${ev.worldName}」`);
      } else if (ev.type === 'file_changed' && ev.path) {
        touchedFiles.value = new Set([...touchedFiles.value, ev.path]);
        await refreshFileTreeAndAudit();
        if (!ev.deleted && !ev.pending && (!activeFilePath.value || activeFilePath.value === ev.path)) {
          await openFile(ev.path, false);
        }
      } else if (ev.type === 'proposals' && Array.isArray(ev.items)) {
        pendingProposals.value = ev.items;
        activeProposalIdx.value = 0;
        if (ev.items[0]) {
          activeFilePath.value = ev.items[0].path;
          activeFileContent.value = ev.items[0].newContent;
          centerView.value = 'editor';
        }
      } else if (ev.type === 'error') {
        history.value.push({ ts: new Date().toISOString(), role: 'assistant', content: `处理中断：${ev.message}` });
      } else if (ev.type === 'done') {
        if (ev.worldName && ev.worldName !== selectedWorld.value) {
          selectedWorld.value = ev.worldName;
        }
        history.value.push({
          ts: new Date().toISOString(),
          role: 'assistant',
          content: ev.reply,
          actions: [...liveActions.value],
          changedFiles: ev.changedFiles || [],
          turnId: ev.turnId,
        });
        if (ev.audit) auditReport.value = ev.audit;
        emit('refresh-worlds');
        if (selectedWorld.value) {
          await refreshFileTreeAndAudit();
          await legacyWizardRef.value?.reload?.();
          if (ev.changedFiles?.length && !confirmBeforeWrite.value && centerView.value !== 'legacy') {
            await openFile(ev.changedFiles[ev.changedFiles.length - 1], false);
          }
        }
        if (ev.stSynced) {
          emit('toast', `已自动同步「${selectedWorld.value}」至酒馆卡库（含金色「叙忆」标签）`);
        }
      }
      await scrollChat();
    }
    attachments.value = [];
    selectedSnippet.value = '';
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      history.value.push({ ts: new Date().toISOString(), role: 'assistant', content: '已手动停止本轮生成。' });
    } else {
      history.value.push({ ts: new Date().toISOString(), role: 'assistant', content: `请求出错：${err?.message || String(err)}` });
    }
  } finally {
    isRunning.value = false;
    phaseText.value = '';
    liveActions.value = [];
    abortCtrl = null;
    await scrollChat();
  }
}

async function startFreshChat() {
  const endpoint = selectedWorld.value
    ? `/studio/worlds/${encodeURIComponent(selectedWorld.value)}/chat`
    : '/studio/chat';
  try {
    await apiRequest(endpoint, { method: 'DELETE' });
    history.value = [];
    emit('toast', '已开启新对话（旧记录已归档保留）');
  } catch (err: any) {
    emit('toast', `开启新对话失败：${err?.message || String(err)}`);
  }
}

async function undoLastTurn() {
  if (!selectedWorld.value) return;
  try {
    const res = await apiRequest<{ undoneTurns: number; restoredFiles: string[] }>(
      `/studio/worlds/${encodeURIComponent(selectedWorld.value)}/undo`,
      { method: 'POST', body: {} },
    );
    if (res.undoneTurns === 0) {
      emit('toast', '当前没有可撤回的修改轮次');
    } else {
      emit('toast', `已撤回上轮修改，恢复 ${res.restoredFiles.length} 份文件`);
      emit('refresh-worlds');
      await selectWorld(selectedWorld.value);
    }
  } catch (err: any) {
    emit('toast', `撤回失败：${err?.message || String(err)}`);
  }
}

watch(
  () => props.initialWorld,
  (val) => {
    if (val && val !== selectedWorld.value) {
      selectWorld(val);
    }
  },
);

watch(
  () => props.initialPrompt,
  (val) => {
    if (val) {
      chatInput.value = val;
    }
  },
);

onMounted(async () => {
  await loadMeta();
  if (props.initialPrompt) chatInput.value = props.initialPrompt;
  await selectWorld(selectedWorld.value || '');
});
</script>

<template>
  <div class="flex-1 flex flex-col min-h-0 overflow-hidden text-xs nm-reading-stage">
    <!-- 独立整页模式顶栏：专注伪 IDE 写卡环境，随时一键返回日常对话 -->
    <header
      v-if="standalone"
      data-testid="studio-standalone-header"
      class="h-12 px-3.5 sm:px-5 border-b nm-glass flex items-center justify-between gap-2 shrink-0"
    >
      <div class="flex items-center gap-2.5 min-w-0">
        <button
          data-testid="btn-studio-back"
          class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border cursor-pointer hover:opacity-90 shrink-0"
          style="border-color: var(--border); color: var(--fg)"
          @click="emit('back')"
        >
          <NmIcon name="arrow-left" :size="13" />
          <span>返回对话</span>
        </button>
        <div class="flex items-center gap-2 min-w-0">
          <NmIcon name="feather" :size="15" style="color: var(--accent)" />
          <span class="font-bold text-sm truncate" style="color: var(--fg-strong); font-family: var(--font-prose)">角色卡工坊</span>
          <span v-if="selectedWorld" class="hidden sm:inline text-xs truncate" style="color: var(--fg-muted)">· {{ selectedWorld }}</span>
          <span
            v-if="currentWorldInfo?.stSynced"
            class="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] border shrink-0"
            style="border-color: var(--accent-line); background: var(--accent-soft); color: var(--accent)"
          >
            已同步酒馆卡库
          </span>
        </div>
      </div>

      <div v-if="selectedWorld" class="flex items-center gap-1.5 shrink-0">
        <NmTooltip text="扫描死条目、变量语法与开场白规范">
          <button
            data-testid="btn-studio-audit"
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg nm-soft border cursor-pointer"
            @click="runAudit"
          >
            <NmIcon name="shield" :size="12" />
            <span class="hidden sm:inline">全卡体检</span>
          </button>
        </NmTooltip>

        <NmTooltip text="打包为带封面和金色「叙忆」标签的标准 PNG，直接写入酒馆角色卡库">
          <button
            data-testid="btn-studio-sync-st"
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg nm-soft border cursor-pointer"
            :disabled="syncingSt"
            @click="syncToStLibrary"
          >
            <NmIcon name="sparkles" :size="12" style="color: var(--accent)" />
            <span class="hidden md:inline">{{ syncingSt ? '同步中…' : '同步到酒馆' }}</span>
          </button>
        </NmTooltip>

        <NmPopconfirm title="撤回上一轮 AI 写入？" desc="将恢复上一轮修改前的全部文件内容。" confirm-text="确认撤回" @confirm="undoLastTurn">
          <button class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg nm-soft border cursor-pointer">
            <NmIcon name="undo" :size="12" />
            <span class="hidden xl:inline">撤回上轮</span>
          </button>
        </NmPopconfirm>

        <a
          data-testid="btn-studio-export-png"
          :href="`/api/plugins/narramem/studio/worlds/${encodeURIComponent(selectedWorld)}/export-png`"
          class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg nm-soft border"
          download
        >
          <NmIcon name="download" :size="12" />
          <span class="hidden md:inline">导出 PNG</span>
        </a>

        <button
          data-testid="btn-studio-play-now"
          class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg cursor-pointer font-semibold"
          style="background: var(--accent); color: var(--accent-ink)"
          @click="emit('play-world', selectedWorld)"
        >
          <NmIcon name="play" :size="11" />
          <span>立即开玩</span>
        </button>
      </div>
    </header>

    <!-- 手机端三页顶部切换栏 -->
    <div class="flex lg:hidden border-b nm-surface shrink-0" style="border-color: var(--border)">
      <button
        v-for="tab in ([
          { id: 'tree', icon: 'layers', label: `文件${selectedWorld ? ` (${files.length})` : ''}` },
          { id: 'editor', icon: 'layout', label: pendingProposals.length ? `预览 (${pendingProposals.length})` : '编辑与预览' },
          { id: 'chat', icon: 'bot', label: studioMode === 'agent' ? 'Agent 对话' : '按次对话' },
        ] as const)"
        :key="tab.id"
        class="flex-1 py-2.5 inline-flex items-center justify-center gap-1.5 font-medium cursor-pointer border-b-2 transition"
        :style="mobileCol === tab.id ? 'border-color: var(--accent); color: var(--accent)' : 'border-color: transparent; color: var(--fg-muted)'"
        @click="mobileCol = tab.id"
      >
        <NmIcon :name="tab.icon" :size="13" />
        <span>{{ tab.label }}</span>
      </button>
    </div>

    <!-- 主三栏伪 IDE 容器（左：卡与文件树 ｜ 中：编辑/Diff/预览 ｜ 右：大白话对话与实时工具轨迹） -->
    <div class="flex-1 flex min-h-0 overflow-hidden">
      <!-- ==================== 左栏：作品切换 + 文件树 ==================== -->
      <aside
        :class="mobileCol === 'tree' ? 'flex w-full lg:w-[252px] 2xl:w-[272px]' : 'hidden lg:flex lg:w-[252px] 2xl:w-[272px]'"
        class="nm-surface border-r flex-col shrink-0 overflow-hidden"
      >
        <!-- 上半：角色卡切换与导入 -->
        <div class="h-[38%] min-h-[150px] flex flex-col border-b overflow-hidden" style="border-color: var(--border)">
          <div class="p-2.5 border-b space-y-2 shrink-0" style="border-color: var(--border)">
            <div class="flex items-center justify-between gap-1">
              <span class="font-semibold text-[12px]" style="color: var(--fg-strong)">我的角色卡</span>
              <label
                data-testid="studio-upload-png-label"
                class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border cursor-pointer text-[11px]"
                style="border-color: var(--accent-line); color: var(--accent)"
                title="导入传统酒馆 PNG 老卡转化，或导入叙忆分享 PNG 无损还原"
              >
                <NmIcon name="upload" :size="11" />
                <span>导入 PNG</span>
                <input data-testid="studio-upload-png" type="file" accept="image/png" class="hidden" @change="onUploadOldPngInStudio" />
              </label>
            </div>

            <div class="flex gap-1">
              <input
                v-model="newWorldName"
                placeholder="输入新卡名新建…"
                class="flex-1 min-w-0 nm-soft border rounded-md px-2 py-1 text-[11px]"
                @keydown.enter="createBlankWorld"
              />
              <button
                data-testid="btn-studio-create"
                class="inline-flex items-center gap-0.5 px-2 py-1 rounded-md cursor-pointer shrink-0 font-semibold text-[11px]"
                style="background: var(--accent); color: var(--accent-ink)"
                @click="createBlankWorld"
              >
                <NmIcon name="plus" :size="11" />
                <span>新建</span>
              </button>
            </div>

            <input
              v-if="worlds.length > 5"
              v-model="cardSearch"
              placeholder="搜索角色卡…"
              class="w-full nm-soft border rounded-md px-2 py-1 text-[11px]"
            />
          </div>

          <div class="flex-1 overflow-y-auto p-1.5 space-y-1">
            <button
              class="w-full text-left px-2 py-1.5 rounded-lg border cursor-pointer transition flex items-center gap-1.5"
              :style="!selectedWorld ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent)' : 'border-color: transparent; color: var(--fg-muted)'"
              @click="selectWorld('')"
            >
              <NmIcon name="sparkles" :size="12" />
              <span class="truncate">暂不选卡 · 先聊想法再建卡</span>
            </button>

            <button
              v-for="w in filteredWorlds"
              :key="w.name"
              class="w-full text-left px-2 py-1.5 rounded-lg border cursor-pointer transition flex items-center justify-between gap-1.5"
              :style="selectedWorld === w.name ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--fg-strong)' : 'border-color: transparent'"
              @click="selectWorld(w.name)"
            >
              <span class="truncate font-medium">{{ w.name }}</span>
              <span
                v-if="w.stSynced"
                class="w-1.5 h-1.5 rounded-full shrink-0"
                style="background: var(--accent)"
                title="已同步到原生酒馆角色卡库"
              ></span>
            </button>
          </div>
        </div>

        <!-- 下半：当前卡分组文件树 -->
        <div class="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div v-if="selectedWorld" class="p-2 border-b space-y-1.5 shrink-0" style="border-color: var(--border)">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-[11px]" style="color: var(--fg-muted)">目录文件 ({{ files.length }})</span>
              <input
                v-model="quickNewName"
                placeholder="文件名(选填)"
                class="w-28 nm-soft border rounded px-1.5 py-0.5 text-[10px]"
              />
            </div>
            <div class="flex flex-wrap gap-1 text-[10px]">
              <button class="px-1.5 py-0.5 rounded nm-soft border cursor-pointer" @click="createTemplate('world')">+世界</button>
              <button class="px-1.5 py-0.5 rounded nm-soft border cursor-pointer" @click="createTemplate('character')">+角色</button>
              <button class="px-1.5 py-0.5 rounded nm-soft border cursor-pointer" @click="createTemplate('lore')">+条目</button>
              <button data-testid="btn-tpl-vars" class="px-1.5 py-0.5 rounded nm-soft border cursor-pointer" @click="createTemplate('vars')">+变量栏</button>
              <button class="px-1.5 py-0.5 rounded nm-soft border cursor-pointer" @click="createTemplate('opening')">+开场白</button>
            </div>
          </div>

          <div class="flex-1 overflow-y-auto p-2 space-y-3">
            <div v-if="!selectedWorld" class="p-3 text-center leading-relaxed" style="color: var(--fg-muted)">
              你不用急着手动建文件。直接在右侧用大白话聊设定，方向定好后 AI 会自己替你建卡、写文件并跑体检。
            </div>
            <div v-for="g in groupedFiles" :key="g.label" class="space-y-0.5">
              <div class="px-1 text-[10px] font-semibold tracking-wider" style="color: var(--fg-muted)">{{ g.label }}</div>
              <button
                v-for="f in g.items"
                :key="f.path"
                class="w-full text-left px-2 py-1.5 rounded-lg border cursor-pointer flex items-center justify-between gap-1.5"
                :style="
                  activeFilePath === f.path
                    ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--fg-strong)'
                    : 'border-color: transparent'
                "
                @click="openFile(f.path, true)"
              >
                <span class="flex items-center gap-1.5 min-w-0">
                  <span
                    v-if="touchedFiles.has(f.path) || pendingProposals.some((p) => p.path === f.path)"
                    class="w-1.5 h-1.5 rounded-full shrink-0"
                    style="background: var(--accent)"
                  ></span>
                  <span class="truncate" :class="f.isPending ? 'text-amber-300' : ''">{{ f.path }}</span>
                </span>
                <span class="opacity-50 shrink-0 text-[10px]">{{ Math.max(1, Math.round(f.size / 1024)) }}K</span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      <!-- ==================== 中栏：编辑器 / 红绿 Diff / 状态栏预览 / 体检 / 必读 ==================== -->
      <main
        :class="mobileCol === 'editor' ? 'flex flex-1' : 'hidden lg:flex lg:flex-1'"
        class="min-w-0 flex-col overflow-hidden border-r"
        style="border-color: var(--border)"
      >
        <!-- 写前确认模式暂存条 -->
        <div
          v-if="pendingProposals.length > 0"
          data-testid="proposal-confirm-bar"
          class="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
          style="background: rgba(215, 161, 83, 0.14); border-color: var(--accent-line)"
        >
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold" style="color: var(--accent)">待确认修改（{{ pendingProposals.length }} 份）：</span>
            <button
              v-for="(p, idx) in pendingProposals"
              :key="p.path"
              class="px-2 py-0.5 rounded border cursor-pointer text-[11px]"
              :style="activeProposalIdx === idx ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)' : 'border-color: var(--border)'"
              @click="activeProposalIdx = idx; activeFilePath = p.path; activeFileContent = p.newContent; centerView = 'editor'"
            >
              {{ p.isDelete ? '[删] ' : p.isNew ? '[新] ' : '[改] ' }}{{ p.path }}
            </button>
          </div>
          <div class="flex gap-1.5">
            <NmPopconfirm title="放弃全部待确认修改？" desc="尚未保存，放弃后可直接继续对话重新生成。" confirm-text="确认放弃" @confirm="pendingProposals = []">
              <button class="px-2.5 py-1 rounded-lg border cursor-pointer" style="border-color: var(--border)">放弃</button>
            </NmPopconfirm>
            <button
              data-testid="btn-apply-proposals"
              class="inline-flex items-center gap-1 px-3 py-1 rounded-lg font-semibold cursor-pointer"
              style="background: var(--ok); color: #0f1013"
              @click="applyPendingProposals"
            >
              <NmIcon name="check" :size="13" />
              <span>确认保存</span>
            </button>
          </div>
        </div>

        <!-- 中栏视图切换 -->
        <div class="px-3 py-1.5 border-b nm-surface flex items-center gap-1.5 shrink-0 flex-wrap">
          <button
            v-if="hasPendingLegacy"
            data-testid="tab-studio-legacy"
            class="px-2.5 py-1 rounded-md cursor-pointer inline-flex items-center gap-1"
            :style="centerView === 'legacy' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
            @click="centerView = 'legacy'"
          >
            <NmIcon name="layers" :size="12" />
            <span>老卡分步移植</span>
          </button>
          <button
            class="px-2.5 py-1 rounded-md cursor-pointer"
            :style="centerView === 'editor' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
            @click="centerView = 'editor'"
          >
            {{ activeFilePath ? `编辑 · ${activeFilePath}` : '工作区概览' }}
          </button>
          <button
            class="px-2.5 py-1 rounded-md cursor-pointer flex items-center gap-1"
            :style="centerView === 'audit' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
            @click="centerView = 'audit'"
          >
            <span>全卡体检</span>
            <span
              v-if="auditReport"
              class="px-1.5 rounded-full text-[10px]"
              :style="auditReport.errorCount > 0 ? 'background: var(--danger); color: #fff' : 'background: var(--ok); color: #111'"
            >
              {{ auditReport.errorCount }}
            </span>
          </button>
          <button
            class="px-2.5 py-1 rounded-md cursor-pointer"
            :style="centerView === 'guides' ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600' : 'color: var(--fg-muted)'"
            @click="centerView = 'guides'"
          >
            写卡必读
          </button>
        </div>

        <!-- 视图 0：ST 老卡可视化分步移植向导（0 Token 直转 + 小批独立上下文送 AI） -->
        <LegacyMigrationWizard
          v-if="centerView === 'legacy' && selectedWorld"
          ref="legacyWizardRef"
          :world-name="selectedWorld"
          :is-ai-running="isRunning"
          @run-ai-step="(payload) => { mobileCol = 'chat'; sendChat(payload.prompt, { freshContext: payload.freshContext, attachments: payload.attachments }); }"
          @open-file="(p) => openFile(p, true)"
          @refresh-files="refreshFileTreeAndAudit(); emit('refresh-worlds')"
          @run-audit="runAudit"
          @sync-st="syncToStLibrary"
          @play-world="(w) => emit('play-world', w)"
          @toast="(m) => emit('toast', m)"
        />

        <!-- 视图 A：可视化表单 / 源码 / 红绿 Diff / 历史版本 -->
        <StudioVisualEditor
          v-else-if="centerView === 'editor' && selectedWorld && activeFilePath"
          :world-name="selectedWorld"
          :file-path="activeFilePath"
          :content="activeFileContent"
          :proposal-old="currentProposal?.path === activeFilePath ? currentProposal.beforeContent : undefined"
          :proposal-new="currentProposal?.path === activeFilePath ? currentProposal.newContent : undefined"
          @update:content="activeFileContent = $event; if (currentProposal && currentProposal.path === activeFilePath) currentProposal.newContent = $event"
          @selection-change="selectedSnippet = $event"
          @save="saveActiveFile"
          @delete="deleteActiveFile"
          @restored="selectWorld(selectedWorld)"
          @toast="emit('toast', $event)"
        />

        <!-- 视图 A-空态：工作区概览 -->
        <div v-else-if="centerView === 'editor'" class="flex-1 overflow-y-auto p-6 flex items-center justify-center">
          <div class="max-w-md w-full nm-surface border rounded-2xl p-6 space-y-4 text-center">
            <div class="inline-flex items-center justify-center w-11 h-11 rounded-2xl mx-auto" style="background: var(--accent-soft); color: var(--accent)">
              <NmIcon name="feather" :size="20" />
            </div>
            <div class="space-y-1.5">
              <h2 class="text-base font-bold" style="color: var(--fg-strong); font-family: var(--font-prose)">
                {{ selectedWorld ? `当前角色卡：${selectedWorld}` : '欢迎来到叙忆伪 IDE 写卡空间' }}
              </h2>
              <p class="leading-relaxed" style="color: var(--fg-muted)">
                就像在本地 IDE 里写卡一样：你只需要在右侧用大白话描述创意或修改需求，AI 会自己读《写卡必读》、新建与修改文件、跑体检并同步到酒馆角色卡库。
              </p>
            </div>
            <div v-if="selectedWorld" class="flex flex-wrap justify-center gap-2 pt-1">
              <button class="px-3 py-1.5 rounded-lg nm-soft border cursor-pointer" @click="runAudit">运行全卡体检</button>
              <button class="px-3 py-1.5 rounded-lg nm-soft border cursor-pointer" @click="syncToStLibrary">同步到酒馆卡库</button>
              <button
                class="px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
                style="background: var(--accent); color: var(--accent-ink)"
                @click="emit('play-world', selectedWorld)"
              >
                立即开玩
              </button>
            </div>
          </div>
        </div>

        <!-- 视图 B：全卡体检 -->
        <div v-else-if="centerView === 'audit'" class="flex-1 overflow-y-auto p-4 space-y-2.5">
          <div v-if="!auditReport" style="color: var(--fg-muted)">选定角色卡后点击顶栏「全卡体检」查看检查结果。</div>
          <template v-else>
            <div class="nm-soft border rounded-xl p-3 flex items-center justify-between gap-2">
              <div>
                <div class="font-semibold" style="color: var(--fg-strong)">
                  硬错误 {{ auditReport.errorCount }} 项 · 提醒 {{ auditReport.warningCount }} 项
                </div>
                <div class="text-[11px] mt-0.5" style="color: var(--fg-muted)">
                  自动检测死条目、变量语法、重复开局块与旧脚本残留
                </div>
              </div>
              <div class="flex gap-1.5">
                <button
                  v-if="auditReport.errorCount > 0"
                  class="px-2.5 py-1 rounded-lg font-semibold cursor-pointer"
                  style="background: var(--accent); color: var(--accent-ink)"
                  @click="sendChat('请根据刚才的全卡体检结果，逐项修复所有硬错误并重新运行体检直到 0 错。')"
                >
                  让 AI 一键修复
                </button>
                <button class="px-2.5 py-1 rounded-lg nm-surface border cursor-pointer" @click="runAudit">重新体检</button>
              </div>
            </div>

            <div
              v-if="auditReport.issues.length === 0"
              class="p-4 rounded-xl border text-center"
              style="border-color: var(--ok); color: var(--ok)"
            >
              全部检查通过，可以同步到酒馆卡库或直接开玩。
            </div>
            <div
              v-for="(iss, idx) in auditReport.issues"
              :key="idx"
              class="nm-soft border rounded-xl p-3 space-y-1 cursor-pointer hover:opacity-90"
              :style="iss.level === 'error' ? 'border-color: var(--danger)' : 'border-color: var(--accent-line)'"
              @click="iss.file && openFile(iss.file, true)"
            >
              <div class="flex items-center justify-between">
                <span class="font-semibold" :style="iss.level === 'error' ? 'color: var(--danger)' : 'color: var(--accent)'">
                  {{ iss.level === 'error' ? '硬错误' : '建议提醒' }} · {{ iss.file }}
                </span>
                <span class="opacity-60 font-mono text-[10px]">{{ iss.code }}</span>
              </div>
              <div class="leading-relaxed">{{ iss.message }}</div>
            </div>
          </template>
        </div>

        <!-- 视图 C：内置插件版写卡必读与分册教程 + 一键导出本地 IDE Skill -->
        <div v-else class="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div class="p-2 border-b flex flex-wrap items-center justify-between gap-1.5 nm-surface shrink-0" style="border-color: var(--border)">
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="g in guides"
                :key="g.id"
                class="px-2.5 py-1 rounded-lg border cursor-pointer"
                :style="activeGuideId === g.id ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)' : 'border-color: var(--border)'"
                @click="activeGuideId = g.id"
              >
                {{ g.id }}
              </button>
            </div>
            <a
              data-testid="btn-export-skill-studio"
              href="/api/plugins/narramem/studio/export-skill"
              download="narramem-card-authoring-SKILL.md"
              class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px]"
              style="border-color: var(--accent-line); color: var(--accent)"
              title="下载 SKILL.md 放入本地 IDE（Antigravity / Claude Code / Cursor / Codex）即可本地写卡"
            >
              <NmIcon name="download" :size="11" />
              <span>导出本地 IDE 写卡 Skill</span>
            </a>
          </div>
          <div class="flex-1 overflow-y-auto p-5">
            <pre class="whitespace-pre-wrap leading-relaxed text-[13px]" style="font-family: var(--font-prose)">{{
              guides.find((g) => g.id === activeGuideId)?.content || ''
            }}</pre>
          </div>
        </div>
      </main>

      <!-- ==================== 右栏：伪 IDE 主对话窗（大白话聊天 + 实时工具轨迹 + 双模式切换） ==================== -->
      <aside
        :class="mobileCol === 'chat' ? 'flex w-full lg:w-[410px] 2xl:w-[460px]' : 'hidden lg:flex lg:w-[410px] 2xl:w-[460px]'"
        class="nm-surface flex-col shrink-0 overflow-hidden"
      >
        <!-- 双模式顶栏：真 Agent 模式 / 按次兼容模式 -->
        <div class="px-3 py-2 border-b space-y-2 shrink-0" style="border-color: var(--border)">
          <div class="flex items-center justify-between gap-2">
            <div class="inline-flex p-0.5 rounded-lg border" style="background: var(--bg-soft); border-color: var(--border)">
              <NmTooltip text="内置专用写卡 Coding Agent：自动读必读、多轮调工具建卡写文件并自修体检">
                <button
                  data-testid="mode-agent"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition"
                  :style="studioMode === 'agent' ? 'background: var(--accent); color: var(--accent-ink); font-weight: 600' : 'color: var(--fg-muted)'"
                  @click="studioMode = 'agent'"
                >
                  <NmIcon name="sparkles" :size="12" />
                  <span>Agent 模式</span>
                </button>
              </NmTooltip>
              <NmTooltip text="按次兼容伪 Agent：无需模型支持工具调用，支持套用你自己的酒馆预设壳">
                <button
                  data-testid="mode-pseudo"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition"
                  :style="studioMode === 'pseudo' ? 'background: var(--accent); color: var(--accent-ink); font-weight: 600' : 'color: var(--fg-muted)'"
                  @click="studioMode = 'pseudo'"
                >
                  <NmIcon name="sliders" :size="12" />
                  <span>按次模式</span>
                </button>
              </NmTooltip>
            </div>

            <div class="flex items-center gap-1">
              <NmPopconfirm title="开启全新写卡对话？" desc="当前对话会归档保留，角色卡文件不受影响。" confirm-text="新对话" @confirm="startFreshChat">
                <button class="px-2 py-1 rounded-md nm-soft border cursor-pointer text-[11px]" style="color: var(--fg-muted)">
                  新对话
                </button>
              </NmPopconfirm>
            </div>
          </div>

          <!-- 按次模式专属：可选套用玩家自己的酒馆预设壳 -->
          <div v-if="studioMode === 'pseudo'" class="flex items-center gap-2 text-[11px]">
            <span class="shrink-0" style="color: var(--fg-muted)">写卡预设壳：</span>
            <select
              data-testid="studio-preset-shell-select"
              v-model="presetShellName"
              class="flex-1 min-w-0 nm-soft border rounded-md px-2 py-1 text-[11px]"
            >
              <option value="default">叙忆 · 标准写卡壳（默认）</option>
              <option v-for="p in presets || []" :key="p.name" :value="p.name">{{ p.name }}</option>
            </select>
          </div>
        </div>

        <!-- 主对话与工具调用轨迹流 -->
        <div ref="chatScrollEl" class="flex-1 overflow-y-auto p-3.5 space-y-3.5">
          <!-- 空对话欢迎引导（纯大白话点击即填） -->
          <div v-if="history.length === 0 && !isRunning" class="space-y-3 py-2">
            <div class="nm-soft border rounded-xl p-3 space-y-1.5 leading-relaxed" style="color: var(--fg-muted)">
              <div class="font-semibold" style="color: var(--fg-strong)">
                {{ studioMode === 'agent' ? '内置 Coding Agent 已就绪' : '按次兼容引擎已就绪' }}
              </div>
              <p>
                直接用大白话告诉我你的脑洞、人设或改卡想法。我会自动阅读《写卡必读》，去左侧建文件、在中栏写入并跑完体检再交付给你。
              </p>
            </div>

            <div class="space-y-1.5">
              <div class="text-[11px] font-medium px-0.5" style="color: var(--fg-muted)">试试这样开口：</div>
              <button
                v-for="(q, idx) in starterPrompts"
                :key="idx"
                class="w-full text-left px-3 py-2 rounded-xl border nm-soft cursor-pointer hover:opacity-90 leading-relaxed transition"
                style="border-color: var(--border); color: var(--fg)"
                @click="chatInput = q"
              >
                {{ q }}
              </button>
            </div>
          </div>

          <!-- 历史对话轮次 -->
          <div v-for="(m, idx) in history" :key="idx" class="space-y-1.5">
            <div v-if="m.role === 'user'" class="flex justify-end">
              <div
                class="max-w-[90%] rounded-2xl rounded-tr-sm px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap"
                style="background: var(--accent-soft); border: 1px solid var(--accent-line); color: var(--fg-strong)"
              >
                {{ m.content }}
              </div>
            </div>

            <div v-else class="space-y-2">
              <!-- 可折叠工具执行轨迹卡片组 -->
              <details
                v-if="m.actions && m.actions.length > 0"
                class="nm-soft border rounded-xl px-3 py-2 text-[11px]"
                style="border-color: var(--border)"
              >
                <summary class="cursor-pointer select-none flex items-center gap-1.5 font-medium" style="color: var(--fg-muted)">
                  <NmIcon name="layers" :size="12" style="color: var(--accent)" />
                  <span>执行了 {{ m.actions.length }} 项操作</span>
                </summary>
                <div class="mt-2 space-y-1.5 pt-1.5 border-t" style="border-color: var(--border)">
                  <div v-for="(a, ai) in m.actions" :key="ai" class="flex items-start gap-1.5">
                    <NmIcon
                      :name="a.ok ? 'check' : 'x'"
                      :size="11"
                      class="mt-0.5 shrink-0"
                      :style="a.ok ? 'color: var(--ok)' : 'color: var(--danger)'"
                    />
                    <div class="min-w-0 flex-1 leading-snug">
                      <span class="font-medium" style="color: var(--fg)">{{ a.cmd }}</span>
                      <button
                        v-if="a.file"
                        class="ml-1.5 px-1.5 py-0.2 rounded underline cursor-pointer"
                        style="color: var(--accent)"
                        @click="openFile(a.file, true)"
                      >
                        {{ a.file }}
                      </button>
                      <span v-else-if="a.target" class="ml-1 opacity-75">{{ a.target }}</span>
                      <span v-if="a.detail" class="block text-[10px] opacity-65 truncate">{{ a.detail }}</span>
                    </div>
                  </div>
                </div>
              </details>

              <!-- AI 回复正文 -->
              <div class="px-1 leading-relaxed whitespace-pre-wrap" style="color: var(--fg)">
                {{ m.content }}
              </div>

              <!-- 本轮改动的可点击文件芯片 -->
              <div v-if="m.changedFiles && m.changedFiles.length > 0" class="flex flex-wrap gap-1 pt-0.5">
                <button
                  v-for="cf in m.changedFiles"
                  :key="cf"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border cursor-pointer text-[11px]"
                  style="border-color: var(--accent-line); background: var(--accent-soft); color: var(--accent)"
                  @click="openFile(cf, true)"
                >
                  <NmIcon name="file" :size="10" />
                  <span>{{ cf }}</span>
                </button>
              </div>
            </div>
          </div>

          <!-- 实时运行中的流式动作轨迹 -->
          <div v-if="isRunning" class="nm-soft border rounded-xl p-3 space-y-2" style="border-color: var(--accent-line)">
            <div class="flex items-center justify-between gap-2">
              <span class="flex items-center gap-1.5 font-medium" style="color: var(--accent)">
                <span class="w-1.5 h-1.5 rounded-full animate-pulse" style="background: var(--accent)"></span>
                <span>{{ phaseText || '正在处理…' }}</span>
              </span>
              <button
                class="px-2 py-0.5 rounded border text-[11px] cursor-pointer"
                style="border-color: var(--danger); color: var(--danger)"
                @click="stopRunning"
              >
                停止
              </button>
            </div>
            <div v-if="liveActions.length > 0" class="space-y-1 text-[11px] pt-1 border-t" style="border-color: var(--border)">
              <div v-for="(a, ai) in liveActions" :key="ai" class="flex items-center gap-1.5">
                <NmIcon :name="a.ok ? 'check' : 'x'" :size="11" :style="a.ok ? 'color: var(--ok)' : 'color: var(--danger)'" />
                <span class="truncate" style="color: var(--fg)">{{ a.cmd }}</span>
                <span class="opacity-65 truncate ml-auto text-[10px]">{{ a.detail }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- 底部大白话输入区（自动携带正在查看的文件 / 选中片段 / 附件 / 写前确认开关） -->
        <div class="p-3 border-t space-y-2 shrink-0" style="border-color: var(--border)">
          <div v-if="activeFilePath || selectedSnippet || attachments.length > 0" class="flex flex-wrap gap-1 text-[11px]">
            <span
              v-if="activeFilePath"
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border"
              style="border-color: var(--accent-line); background: var(--accent-soft); color: var(--accent)"
            >
              <NmIcon name="file" :size="10" />
              <span>正在查看：{{ activeFilePath }}</span>
            </span>
            <span
              v-if="selectedSnippet"
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border"
              style="border-color: var(--border); color: var(--fg)"
            >
              <span>已选中 {{ selectedSnippet.length }} 字</span>
              <button class="cursor-pointer opacity-70 hover:opacity-100" @click="selectedSnippet = ''">×</button>
            </span>
            <span
              v-for="(att, ai) in attachments"
              :key="ai"
              class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md nm-soft border"
            >
              <NmIcon name="paperclip" :size="10" />
              <span>{{ att.name }}</span>
              <button class="cursor-pointer opacity-70 hover:opacity-100" @click="attachments.splice(ai, 1)">×</button>
            </span>
          </div>

          <textarea
            data-testid="studio-chat-input"
            v-model="chatInput"
            rows="3"
            placeholder="直接用大白话告诉我想写什么、改哪里，或把老卡转成叙忆卡…（Ctrl+Enter 发送）"
            class="w-full nm-soft border rounded-xl px-3 py-2 text-xs leading-relaxed resize-none focus:outline-none"
            @keydown.ctrl.enter.prevent="sendChat()"
          ></textarea>

          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2.5">
              <label class="inline-flex items-center gap-1 px-2 py-1 rounded-md nm-soft border cursor-pointer text-[11px]">
                <NmIcon name="paperclip" :size="11" />
                <span>附件</span>
                <input type="file" multiple accept=".txt,.md,.json,.html,.css,.js" class="hidden" @change="onUploadAttachment" />
              </label>

              <NmTooltip text="开启后，AI 写改文件前先暂存为红绿 Diff 草案，等你确认再保存">
                <label class="inline-flex items-center gap-1.5 cursor-pointer text-[11px]" style="color: var(--fg-muted)">
                  <input data-testid="chk-confirm-before-write" v-model="confirmBeforeWrite" type="checkbox" />
                  <span>写前确认</span>
                </label>
              </NmTooltip>
            </div>

            <button
              data-testid="btn-studio-send"
              class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer"
              :style="isRunning ? 'background: var(--danger); color: #fff' : 'background: var(--accent); color: var(--accent-ink)'"
              @click="isRunning ? stopRunning() : sendChat()"
            >
              <NmIcon :name="isRunning ? 'stop' : 'send'" :size="12" />
              <span>{{ isRunning ? '停止' : '发送' }}</span>
            </button>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>
