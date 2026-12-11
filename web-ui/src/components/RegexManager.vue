<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { apiRequest } from '../api/client';
import type { FrontendRegexScript } from '../utils/regex-runtime';
import NmIcon from './NmIcon.vue';
import NmAlert from './ui/NmAlert.vue';
import NmModal from './ui/NmModal.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';

const props = defineProps<{
  selectedPreset: string;
  activeWorld?: string;
}>();

const emit = defineEmits<{
  (e: 'changed'): void;
  (e: 'toast', payload: { text: string; tone?: 'info' | 'success' | 'warning' }): void;
}>();

const loading = ref(false);
const scripts = ref<FrontendRegexScript[]>([]);
const search = ref('');
const sourceFilter = ref<'all' | 'st-global' | 'st-preset' | 'narramem-user' | 'card-local'>('all');

// 新建 / 编辑正则弹窗
const editorOpen = ref(false);
const editingId = ref('');
const form = ref({
  scriptName: '',
  findRegex: '',
  replaceString: '',
  trimStringsText: '',
  markdownOnly: true,
  promptOnly: false,
  applyUserInput: false,
  applyAiOutput: true,
  minDepth: '',
  maxDepth: '',
});

// 导入 ST JSON 弹窗
const importOpen = ref(false);
const importJsonText = ref('');

// 实时测试盒
const testOpen = ref(false);
const testInput = ref('<thinking>内部思考</thinking>\n<content>夜风微凉，茶炉正沸。</content>');
const testMode = ref<'display' | 'prompt'>('display');
const testOutput = ref('');
const testMatched = ref<string[]>([]);
const testHasHtml = ref(false);

const counts = computed(() => ({
  all: scripts.value.length,
  stGlobal: scripts.value.filter((s) => s.source === 'st-global').length,
  stPreset: scripts.value.filter((s) => s.source === 'st-preset').length,
  custom: scripts.value.filter((s) => s.source === 'narramem-user').length,
  card: scripts.value.filter((s) => s.source === 'card-local').length,
}));

const filteredScripts = computed(() => {
  const q = search.value.trim().toLowerCase();
  return scripts.value.filter((s) => {
    if (sourceFilter.value !== 'all' && s.source !== sourceFilter.value) return false;
    if (!q) return true;
    return (
      s.scriptName.toLowerCase().includes(q) ||
      s.findRegex.toLowerCase().includes(q) ||
      (s.sourceLabel || '').toLowerCase().includes(q)
    );
  });
});

async function loadScripts() {
  loading.value = true;
  try {
    const qs = new URLSearchParams();
    if (props.selectedPreset) qs.set('preset', props.selectedPreset);
    if (props.activeWorld) qs.set('world', props.activeWorld);
    const res = await apiRequest<any>(`/extensions/regex?${qs.toString()}`);
    scripts.value = res.scripts || [];
  } catch (err: any) {
    emit('toast', { text: `加载正则失败：${err?.message || String(err)}`, tone: 'warning' });
  } finally {
    loading.value = false;
  }
}

async function toggleScript(s: FrontendRegexScript) {
  const nextVal = !s.effectiveEnabled;
  try {
    if (s.source === 'narramem-user') {
      await apiRequest(`/extensions/regex/custom/${encodeURIComponent(s.id)}`, {
        method: 'PUT',
        body: { disabled: !nextVal },
      });
    } else {
      await apiRequest('/extensions/regex/override', {
        method: 'PUT',
        body: { source: s.source, id: s.id, enabled: nextVal },
      });
    }
    s.effectiveEnabled = nextVal;
    s.isOverridden = s.source !== 'narramem-user';
    emit('changed');
    emit('toast', {
      text: `${nextVal ? '已启用' : '已停用'}正则「${s.scriptName}」`,
      tone: 'success',
    });
  } catch (err: any) {
    emit('toast', { text: `切换失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

function openCreate() {
  editingId.value = '';
  form.value = {
    scriptName: '',
    findRegex: '',
    replaceString: '',
    trimStringsText: '',
    markdownOnly: true,
    promptOnly: false,
    applyUserInput: false,
    applyAiOutput: true,
    minDepth: '',
    maxDepth: '',
  };
  editorOpen.value = true;
}

function openEdit(s: FrontendRegexScript) {
  editingId.value = s.id;
  const pl = s.placement || [2];
  form.value = {
    scriptName: s.scriptName,
    findRegex: s.findRegex,
    replaceString: s.replaceString,
    trimStringsText: (s.trimStrings || []).join('\n'),
    markdownOnly: Boolean(s.markdownOnly),
    promptOnly: Boolean(s.promptOnly),
    applyUserInput: pl.includes(1),
    applyAiOutput: pl.includes(2),
    minDepth: s.minDepth === null || s.minDepth === undefined ? '' : String(s.minDepth),
    maxDepth: s.maxDepth === null || s.maxDepth === undefined ? '' : String(s.maxDepth),
  };
  editorOpen.value = true;
}

async function saveForm() {
  if (!form.value.findRegex.trim()) {
    emit('toast', { text: '请填写查找正则（如 /<tag>([\\s\\S]*?)<\\/tag>/g）', tone: 'warning' });
    return;
  }
  const placement: number[] = [];
  if (form.value.applyUserInput) placement.push(1);
  if (form.value.applyAiOutput) placement.push(2);
  if (placement.length === 0) placement.push(2);

  const payload = {
    scriptName: form.value.scriptName.trim() || '自定义正则',
    findRegex: form.value.findRegex,
    replaceString: form.value.replaceString,
    trimStrings: form.value.trimStringsText
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean),
    placement,
    markdownOnly: form.value.markdownOnly,
    promptOnly: form.value.promptOnly,
    minDepth: form.value.minDepth.trim() === '' ? null : Number(form.value.minDepth),
    maxDepth: form.value.maxDepth.trim() === '' ? null : Number(form.value.maxDepth),
  };

  try {
    if (editingId.value) {
      await apiRequest(`/extensions/regex/custom/${encodeURIComponent(editingId.value)}`, {
        method: 'PUT',
        body: payload,
      });
      emit('toast', { text: '正则已更新', tone: 'success' });
    } else {
      await apiRequest('/extensions/regex/custom', {
        method: 'POST',
        body: payload,
      });
      emit('toast', { text: '已新增正则', tone: 'success' });
    }
    editorOpen.value = false;
    await loadScripts();
    emit('changed');
  } catch (err: any) {
    emit('toast', { text: `保存失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function removeCustom(s: FrontendRegexScript) {
  try {
    await apiRequest(`/extensions/regex/custom/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
    emit('toast', { text: `已删除正则「${s.scriptName}」`, tone: 'success' });
    await loadScripts();
    emit('changed');
  } catch (err: any) {
    emit('toast', { text: `删除失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function importJson() {
  try {
    const parsed = JSON.parse(importJsonText.value);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.regex_scripts)
        ? parsed.regex_scripts
        : Array.isArray(parsed?.extensions?.regex_scripts)
          ? parsed.extensions.regex_scripts
          : Array.isArray(parsed?.extension_settings?.regex)
            ? parsed.extension_settings.regex
            : [parsed];
    const res = await apiRequest<any>('/extensions/regex/custom', {
      method: 'POST',
      body: { scripts: list },
    });
    importOpen.value = false;
    importJsonText.value = '';
    emit('toast', { text: `已导入 ${res.added?.length || 0} 条正则`, tone: 'success' });
    await loadScripts();
    emit('changed');
  } catch (err: any) {
    emit('toast', { text: `JSON 解析或导入失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

function onUploadJsonFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    importJsonText.value = String(reader.result || '');
  };
  reader.readAsText(f, 'utf-8');
  input.value = '';
}

function exportCustomJson() {
  const custom = scripts.value.filter((s) => s.source === 'narramem-user');
  if (custom.length === 0) {
    emit('toast', { text: '暂无叙忆自建正则可导出', tone: 'info' });
    return;
  }
  const blob = new Blob([JSON.stringify(custom, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'narramem-regex-scripts.json';
  a.click();
  URL.revokeObjectURL(url);
}

async function runTestBox() {
  try {
    const res = await apiRequest<any>('/extensions/regex/test', {
      method: 'POST',
      body: {
        preset: props.selectedPreset,
        world: props.activeWorld || '',
        text: testInput.value,
        mode: testMode.value,
      },
    });
    testOutput.value = res.output || '';
    testMatched.value = res.matchedScripts || [];
    testHasHtml.value = Boolean(res.hasRichHtml);
  } catch (err: any) {
    emit('toast', { text: `测试失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

watch(() => [props.selectedPreset, props.activeWorld], () => loadScripts());
onMounted(() => loadScripts());
</script>

<template>
  <div class="space-y-4">
    <NmAlert tone="info">
      自动继承你在原版 SillyTavern 的全局正则与当前预设自带正则（开关无损覆盖，绝不改坏原文件），并开放新建/导入 ST 正则 JSON。
      <b>含 HTML / CSS / 脚本的美化正则严格仅渲染在最新一楼隔离沙箱中</b>，历史楼层自动保持纯净阅读且零卡顿，叙忆后台记忆只吃清洗后的纯正文。
    </NmAlert>

    <!-- 顶部操作栏 -->
    <div class="nm-surface border rounded-2xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            v-for="tab in ([
              { id: 'all', label: `全部 (${counts.all})` },
              { id: 'st-global', label: `酒馆全局 (${counts.stGlobal})` },
              { id: 'st-preset', label: `当前预设 (${counts.stPreset})` },
              { id: 'narramem-user', label: `叙忆自建 (${counts.custom})` },
              ...(counts.card > 0 ? [{ id: 'card-local', label: `当前卡 (${counts.card})` }] : []),
            ] as const)"
            :key="tab.id"
            class="px-2.5 py-1 rounded-lg border cursor-pointer"
            :style="
              sourceFilter === tab.id
                ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent); font-weight: 600'
                : 'border-color: var(--border); color: var(--fg-muted)'
            "
            @click="sourceFilter = tab.id as any"
          >
            {{ tab.label }}
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            data-testid="btn-regex-create"
            class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
            style="background: var(--accent); color: var(--accent-ink)"
            @click="openCreate"
          >
            <NmIcon name="plus" :size="12" />
            <span>新建正则</span>
          </button>
          <button
            data-testid="btn-regex-import"
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
            style="border-color: var(--border)"
            @click="importOpen = true"
          >
            <NmIcon name="upload" :size="12" />
            <span>导入 ST JSON</span>
          </button>
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
            style="border-color: var(--border)"
            @click="exportCustomJson"
          >
            <NmIcon name="download" :size="12" />
            <span>导出自建</span>
          </button>
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
            style="border-color: var(--border)"
            @click="testOpen = !testOpen"
          >
            <NmIcon name="code" :size="12" />
            <span>{{ testOpen ? '收起演练盒' : '正则测试盒' }}</span>
          </button>
        </div>
      </div>

      <div class="relative">
        <span class="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style="color: var(--fg-muted)">
          <NmIcon name="search" :size="13" />
        </span>
        <input
          v-model="search"
          placeholder="搜索正则名称、表达式或来源…"
          class="w-full nm-soft border rounded-lg pl-8 pr-3 py-1.5 text-xs focus:outline-none"
        />
      </div>

      <!-- 实时演练测试盒 -->
      <div v-if="testOpen" class="nm-soft border rounded-xl p-3 space-y-2.5 text-xs" style="border-color: var(--border)">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold" style="color: var(--fg-strong)">正则实时演练（按当前已启用正则链执行）</span>
          <div class="flex items-center gap-2">
            <select v-model="testMode" class="nm-surface border rounded-lg px-2 py-1 text-xs">
              <option value="display">仅显示美化（最新一楼）</option>
              <option value="prompt">仅发给 AI / 叙忆清洗</option>
            </select>
            <button
              class="px-3 py-1 rounded-lg font-semibold cursor-pointer"
              style="background: var(--accent); color: var(--accent-ink)"
              @click="runTestBox"
            >
              运行测试
            </button>
          </div>
        </div>
        <textarea
          v-model="testInput"
          rows="3"
          class="w-full nm-surface border rounded-lg p-2 font-mono text-[11.5px] focus:outline-none"
          placeholder="粘贴测试文本…"
        ></textarea>
        <div v-if="testOutput || testMatched.length > 0" class="space-y-1.5">
          <div class="flex flex-wrap items-center gap-1.5 text-[11px]" style="color: var(--fg-muted)">
            <span>命中 {{ testMatched.length }} 条：</span>
            <span v-for="m in testMatched" :key="m" class="px-1.5 py-0.5 rounded nm-surface border">{{ m }}</span>
            <span v-if="testHasHtml" class="px-1.5 py-0.5 rounded" style="background: var(--accent-soft); color: var(--accent)">
              检测到 HTML/CSS，最新一楼将启用隔离沙箱渲染
            </span>
          </div>
          <pre class="nm-surface border rounded-lg p-2.5 text-[11px] max-h-48 overflow-auto whitespace-pre-wrap">{{ testOutput }}</pre>
        </div>
      </div>
    </div>

    <!-- 正则列表 -->
    <div v-if="loading" class="text-center py-8 text-xs" style="color: var(--fg-muted)">正在加载正则列表…</div>
    <div v-else-if="filteredScripts.length === 0" class="nm-surface border rounded-2xl p-8 text-center text-xs" style="color: var(--fg-muted)">
      暂无匹配的正则脚本。可点上方「新建正则」或「导入 ST JSON」添加。
    </div>
    <div v-else class="space-y-2">
      <div
        v-for="s in filteredScripts"
        :key="`${s.source}::${s.id}`"
        class="nm-surface border rounded-xl px-4 py-3 flex items-start justify-between gap-3 text-xs"
        style="border-color: var(--border)"
      >
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold truncate" :style="{ color: s.effectiveEnabled ? 'var(--fg-strong)' : 'var(--fg-muted)' }">
              {{ s.scriptName }}
            </span>
            <span class="px-1.5 py-0.5 rounded text-[10px] border nm-soft" style="color: var(--fg-muted)">
              {{ s.sourceLabel }}
            </span>
            <span
              v-if="s.markdownOnly"
              class="px-1.5 py-0.5 rounded text-[10px]"
              style="background: var(--accent-soft); color: var(--accent)"
            >
              仅显示美化
            </span>
            <span
              v-if="s.promptOnly"
              class="px-1.5 py-0.5 rounded text-[10px]"
              style="background: var(--bg-soft); color: var(--fg-muted)"
            >
              仅提示词
            </span>
            <span
              v-if="s.minDepth !== null || s.maxDepth !== null"
              class="px-1.5 py-0.5 rounded text-[10px] font-mono nm-soft"
              style="color: var(--fg-muted)"
            >
              深度 {{ s.minDepth ?? 0 }}~{{ s.maxDepth ?? '∞' }}
            </span>
          </div>
          <div class="font-mono text-[11px] truncate opacity-75" style="color: var(--fg-muted)">
            {{ s.findRegex }}
          </div>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            v-if="s.source === 'narramem-user'"
            class="px-2 py-1 rounded-lg border cursor-pointer"
            style="border-color: var(--border)"
            @click="openEdit(s)"
          >
            编辑
          </button>
          <NmPopconfirm
            v-if="s.source === 'narramem-user'"
            title="删除这条自建正则？"
            confirm-text="删除"
            danger
            @confirm="removeCustom(s)"
          >
            <button class="p-1.5 rounded-lg border cursor-pointer" style="border-color: var(--border); color: var(--danger)">
              <NmIcon name="trash" :size="12" />
            </button>
          </NmPopconfirm>
          <button
            class="px-3 py-1 rounded-lg border font-medium cursor-pointer"
            :style="
              s.effectiveEnabled
                ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)'
                : 'border-color: var(--border); color: var(--fg-muted)'
            "
            @click="toggleScript(s)"
          >
            {{ s.effectiveEnabled ? '已启用' : '已停用' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 新建 / 编辑弹窗 -->
    <NmModal
      :open="editorOpen"
      :title="editingId ? '编辑自建正则' : '新建叙忆正则'"
      subtitle="完整兼容 SillyTavern 正则表达式语法（/pattern/flags、{{match}}、$1、HTML/CSS/Script）"
      max-width="lg"
      @close="editorOpen = false"
    >
      <div class="space-y-3 text-xs">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">正则名称</span>
            <input v-model="form.scriptName" placeholder="例如：思维链折叠美化" class="w-full nm-soft border rounded-lg px-3 py-2" />
          </label>
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">查找正则（推荐 /pattern/flags）</span>
            <input v-model="form.findRegex" placeholder="/<thinking>([\s\S]*?)<\/thinking>/g" class="w-full nm-soft border rounded-lg px-3 py-2 font-mono" />
          </label>
        </div>
        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">替换为（支持 HTML / &lt;style&gt; / &lt;script&gt; / $1 / {{ '{' }}{{ '{' }}match{{ '}' }}{{ '}' }}）</span>
          <textarea
            v-model="form.replaceString"
            rows="6"
            class="w-full nm-soft border rounded-lg p-2.5 font-mono text-[11.5px]"
            placeholder="<details><summary>思考过程</summary><div>$1</div></details>"
          ></textarea>
        </label>
        <div class="flex flex-wrap items-center gap-4">
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <input v-model="form.applyAiOutput" type="checkbox" />
            <span>作用于 AI 回复</span>
          </label>
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <input v-model="form.applyUserInput" type="checkbox" />
            <span>作用于用户输入</span>
          </label>
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <input v-model="form.markdownOnly" type="checkbox" />
            <span>仅显示渲染（markdownOnly）</span>
          </label>
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <input v-model="form.promptOnly" type="checkbox" />
            <span>仅发给 AI / 叙忆清洗（promptOnly）</span>
          </label>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">最小深度（选填）</span>
            <input v-model="form.minDepth" placeholder="留空不限" class="w-full nm-soft border rounded-lg px-2.5 py-1.5" />
          </label>
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">最大深度（选填）</span>
            <input v-model="form.maxDepth" placeholder="留空不限" class="w-full nm-soft border rounded-lg px-2.5 py-1.5" />
          </label>
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">修剪字符串（每行一个，选填）</span>
            <input v-model="form.trimStringsText" placeholder="匹配后剥除的子串" class="w-full nm-soft border rounded-lg px-2.5 py-1.5" />
          </label>
        </div>
      </div>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="editorOpen = false">取消</button>
        <button class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="saveForm">
          保存正则
        </button>
      </template>
    </NmModal>

    <!-- 导入 ST 正则 JSON 弹窗 -->
    <NmModal
      :open="importOpen"
      title="导入 SillyTavern 正则 JSON"
      subtitle="支持直接粘贴单条正则 JSON、正则数组，或上传从酒馆导出的 .json 文件"
      max-width="md"
      @close="importOpen = false"
    >
      <div class="space-y-3 text-xs">
        <label class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer nm-soft" style="border-color: var(--border)">
          <NmIcon name="upload" :size="12" />
          <span>从本地选择 .json 文件</span>
          <input type="file" accept=".json,application/json" class="hidden" @change="onUploadJsonFile" />
        </label>
        <textarea
          v-model="importJsonText"
          rows="8"
          class="w-full nm-soft border rounded-lg p-2.5 font-mono text-[11.5px]"
          placeholder='{"scriptName": "示例美化", "findRegex": "/.../g", "replaceString": "...", "placement": [2], "markdownOnly": true}'
        ></textarea>
      </div>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="importOpen = false">取消</button>
        <button class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="importJson">
          确认导入
        </button>
      </template>
    </NmModal>
  </div>
</template>
