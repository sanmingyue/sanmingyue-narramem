<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { apiRequest } from '../api/client';
import GenericStatusBar, { type GenericVarSchema } from './GenericStatusBar.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';

const props = defineProps<{
  worldName: string;
  filePath: string;
  content: string;
  proposalOld?: string;
  proposalNew?: string;
}>();

const emit = defineEmits<{
  (e: 'update:content', val: string): void;
  (e: 'save'): void;
  (e: 'delete'): void;
  (e: 'restored'): void;
  (e: 'toast', msg: string): void;
  (e: 'selection-change', text: string): void;
}>();

function onTextSelection(ev: Event) {
  const el = ev.target as HTMLTextAreaElement | null;
  if (!el) return;
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? 0;
  const sel = end > start ? el.value.slice(start, end).trim() : '';
  emit('selection-change', sel.slice(0, 3000));
}

type EditMode = 'visual' | 'source' | 'diff' | 'history';
const mode = ref<EditMode>('visual');

// Markdown Frontmatter 可视化表单字段
const fmType = ref('条目');
const fmAlways = ref(false);
const fmTitle = ref('');
const fmTagsText = ref('');
const mdBody = ref('');

// _卡片信息.json 可视化字段
const metaSummary = ref('');
const metaAuthor = ref('');
const metaTagsText = ref('');

// 变量.md 实时单尾状态栏预览 + 快捷新增变量表单
const parsedVarSchema = ref<GenericVarSchema | null>(null);
const parsedVarValues = ref<Record<string, unknown>>({});
const newVarName = ref('');
const newVarType = ref<'数字' | '文字' | '开关' | '名单'>('数字');
const newVarStyle = ref<'条' | '数字' | '标签'>('条');
const newVarDefault = ref('50');
const newVarUnit = ref('');
const newVarColor = ref('金');

// 历史版本列表
const versions = ref<Array<{ id: string; size: number }>>([]);
const loadingVersions = ref(false);

const isVarFile = computed(() => props.filePath === '变量.md');
const isMetaJson = computed(() => props.filePath === '_卡片信息.json');
const isMdCard = computed(() => props.filePath.endsWith('.md') && !isVarFile.value);
const hasVisualMode = computed(() => isMdCard.value || isVarFile.value || isMetaJson.value);

function parseFrontmatterToForm(raw: string) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw || '');
  if (!m) {
    fmType.value = props.filePath.includes('人物') || props.filePath.includes('角色')
      ? '角色'
      : props.filePath.includes('开场白')
        ? '开场白'
        : props.filePath.includes('世界')
          ? '世界'
          : '条目';
    fmAlways.value = props.filePath.includes('世界');
    fmTitle.value = '';
    fmTagsText.value = '';
    mdBody.value = raw || '';
    return;
  }
  const head = m[1] || '';
  mdBody.value = m[2] || '';

  const typeM = /^type:\s*(.+)$/m.exec(head);
  fmType.value = typeM ? typeM[1]!.trim().replace(/^["']|["']$/g, '') : '词条';

  const alwaysM = /^always:\s*(true|false)/mi.exec(head);
  fmAlways.value = alwaysM ? alwaysM[1]!.toLowerCase() === 'true' : false;

  const titleM = /^title:\s*(.+)$/m.exec(head);
  fmTitle.value = titleM ? titleM[1]!.trim().replace(/^["']|["']$/g, '') : '';

  const inlineTags = /^tags:\s*\[([^\]]*)\]/m.exec(head);
  if (inlineTags) {
    fmTagsText.value = inlineTags[1]!
      .split(',')
      .map((x) => x.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean)
      .join(', ');
  } else {
    const listTags: string[] = [];
    const lines = head.split(/\r?\n/);
    let inTags = false;
    for (const line of lines) {
      if (/^tags:\s*$/.test(line.trim())) {
        inTags = true;
        continue;
      }
      if (inTags) {
        const item = /^\s*-\s*(.+)$/.exec(line);
        if (item) listTags.push(item[1]!.trim().replace(/^["']|["']$/g, ''));
        else if (line.trim()) inTags = false;
      }
    }
    fmTagsText.value = listTags.join(', ');
  }
}

function syncMdFormToContent() {
  const lines = ['---', `type: ${fmType.value || '词条'}`];
  if (fmType.value === '开场白' && fmTitle.value.trim()) {
    lines.push(`title: ${fmTitle.value.trim()}`);
  }
  if (fmAlways.value) {
    lines.push('always: true');
  }
  const tags = fmTagsText.value
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (tags.length > 0) {
    lines.push(`tags: [${tags.join(', ')}]`);
  }
  lines.push('---');
  emit('update:content', `${lines.join('\n')}\n${mdBody.value}`);
}

function parseMetaJsonToForm(raw: string) {
  try {
    const obj = JSON.parse(raw || '{}');
    metaSummary.value = String(obj['简介'] || '');
    metaAuthor.value = String(obj['作者'] || '');
    metaTagsText.value = Array.isArray(obj['标签']) ? obj['标签'].join(', ') : '';
  } catch {
    metaSummary.value = '';
    metaAuthor.value = '';
    metaTagsText.value = '';
  }
}

function syncMetaJsonToContent() {
  let obj: Record<string, unknown> = {};
  try {
    obj = JSON.parse(props.content || '{}');
  } catch {
    obj = {};
  }
  obj['简介'] = metaSummary.value.trim();
  if (metaAuthor.value.trim()) obj['作者'] = metaAuthor.value.trim();
  obj['标签'] = metaTagsText.value
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);
  obj['更新'] = new Date().toISOString().slice(0, 10);
  emit('update:content', `${JSON.stringify(obj, null, 2)}\n`);
}

let varParseTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleParseVars() {
  if (!isVarFile.value) return;
  if (varParseTimer) clearTimeout(varParseTimer);
  varParseTimer = setTimeout(async () => {
    try {
      const res = await apiRequest<{ schema: GenericVarSchema; values: Record<string, unknown> }>('/studio/parse-vars', {
        method: 'POST',
        body: { content: props.content },
      });
      parsedVarSchema.value = res.schema;
      parsedVarValues.value = res.values || {};
    } catch {
      parsedVarSchema.value = null;
    }
  }, 180);
}

function appendQuickVar() {
  const name = newVarName.value.trim();
  if (!name) return;
  let decl = `${name}: ${newVarType.value}`;
  if (newVarType.value === '数字') {
    const num = Number(newVarDefault.value || 0);
    if (newVarStyle.value === '条') decl += ` 0~100`;
    decl += ` 默认 ${Number.isNaN(num) ? 0 : num}`;
    if (newVarStyle.value === '条') decl += ` 样式 条`;
    if (newVarUnit.value.trim()) decl += ` 单位 ${newVarUnit.value.trim()}`;
    if (newVarColor.value) decl += ` 颜色 ${newVarColor.value}`;
  } else if (newVarType.value === '文字') {
    decl += ` 默认 ${newVarDefault.value.trim() || '正常'}`;
  } else if (newVarType.value === '开关') {
    decl += ` 默认 关 颜色 ${newVarColor.value}`;
  } else if (newVarType.value === '名单') {
    const items = newVarDefault.value.trim().replace(/^\[|\]$/g, '');
    decl += items ? ` 默认 ${items}` : '';
  }

  // 智能插入到第一个标量分组末尾（第二个 `## ` 标题之前），避免误插进嵌套 `册` 里面！
  const lines = props.content.split(/\r?\n/);
  const headingIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim().startsWith('## ')) headingIndices.push(i);
  }
  let nextText: string;
  if (headingIndices.length >= 2) {
    let insertAt = headingIndices[1]!;
    while (insertAt > headingIndices[0]! + 1 && !lines[insertAt - 1]!.trim()) insertAt--;
    lines.splice(insertAt, 0, decl);
    nextText = `${lines.join('\n').trimEnd()}\n`;
  } else {
    nextText = `${props.content.trimEnd()}\n${decl}\n`;
  }
  emit('update:content', nextText);
  newVarName.value = '';
  emit('toast', `已追加变量「${name}」到首分组，状态栏已实时预览`);
}

async function loadVersions() {
  if (!props.worldName || !props.filePath) return;
  loadingVersions.value = true;
  try {
    const res = await apiRequest<{ versions: Array<{ id: string; size: number }> }>(
      `/studio/worlds/${encodeURIComponent(props.worldName)}/versions?path=${encodeURIComponent(props.filePath)}`,
    );
    versions.value = res.versions || [];
  } catch {
    versions.value = [];
  } finally {
    loadingVersions.value = false;
  }
}

async function restoreVersion(verId: string) {
  await apiRequest(`/studio/worlds/${encodeURIComponent(props.worldName)}/versions/restore`, {
    method: 'POST',
    body: { path: props.filePath, versionId: verId },
  });
  emit('toast', `已恢复历史版本 ${verId}`);
  emit('restored');
}

// 简易行级红绿 Diff
const diffLines = computed(() => {
  const oldLines = (props.proposalOld ?? '').split('\n');
  const newLines = (props.proposalNew ?? props.content).split('\n');
  const out: Array<{ kind: 'same' | 'add' | 'del'; text: string }> = [];
  const max = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < max; i++) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b) {
      if (a !== undefined) out.push({ kind: 'same', text: a });
    } else {
      if (a !== undefined) out.push({ kind: 'del', text: a });
      if (b !== undefined) out.push({ kind: 'add', text: b });
    }
  }
  return out;
});

watch(
  () => [props.filePath, props.content],
  () => {
    if (isMdCard.value) parseFrontmatterToForm(props.content);
    else if (isMetaJson.value) parseMetaJsonToForm(props.content);
    else if (isVarFile.value) scheduleParseVars();
    if (!hasVisualMode.value && mode.value === 'visual') {
      mode.value = 'source';
    }
  },
  { immediate: true },
);

watch(
  () => props.proposalNew,
  (val) => {
    if (val !== undefined) mode.value = 'diff';
  },
);
</script>

<template>
  <div class="flex-1 flex flex-col min-h-0 overflow-hidden">
    <!-- 顶部文件编辑工具栏 -->
    <div class="px-3 py-2 border-b nm-surface flex flex-wrap items-center justify-between gap-2 shrink-0">
      <div class="flex items-center gap-2 min-w-0">
        <span class="font-mono font-semibold truncate text-xs" style="color: var(--accent)">{{ filePath }}</span>
        <div class="flex rounded-lg overflow-hidden border text-[11px] shrink-0" style="border-color: var(--border)">
          <button
            v-if="hasVisualMode"
            data-testid="tab-visual-editor"
            class="px-2 py-1 cursor-pointer"
            :style="mode === 'visual' ? 'background: var(--accent); color: var(--accent-ink); font-weight: 600' : ''"
            @click="mode = 'visual'"
          >
            可视化表单
          </button>
          <button
            data-testid="tab-source-editor"
            class="px-2 py-1 cursor-pointer"
            :style="mode === 'source' ? 'background: var(--accent); color: var(--accent-ink); font-weight: 600' : ''"
            @click="mode = 'source'"
          >
            源码
          </button>
          <button
            v-if="proposalNew !== undefined"
            class="px-2 py-1 cursor-pointer"
            :style="mode === 'diff' ? 'background: var(--accent); color: var(--accent-ink); font-weight: 600' : ''"
            @click="mode = 'diff'"
          >
            改动对比
          </button>
          <button
            class="px-2 py-1 cursor-pointer"
            :style="mode === 'history' ? 'background: var(--accent); color: var(--accent-ink); font-weight: 600' : ''"
            @click="mode = 'history'; loadVersions()"
          >
            历史
          </button>
        </div>
      </div>

      <div class="flex items-center gap-1.5 text-xs shrink-0">
        <NmPopconfirm
          v-if="!filePath.startsWith('_')"
          :title="`删除文件「${filePath}」？`"
          desc="删除前会自动归档备份，必要时可从历史恢复。"
          confirm-text="确认删除"
          @confirm="emit('delete')"
        >
          <button
            class="px-2 py-1 rounded-lg border cursor-pointer"
            style="border-color: var(--border); color: var(--danger)"
          >
            删除
          </button>
        </NmPopconfirm>
        <button
          data-testid="btn-save-file"
          class="px-3 py-1 rounded-lg cursor-pointer font-semibold"
          style="background: var(--accent); color: var(--accent-ink)"
          @click="emit('save')"
        >
          保存修改
        </button>
      </div>
    </div>

    <!-- 模式 1A：Markdown 世界书 / 人物 / 开场白 可视化表单 -->
    <div v-if="mode === 'visual' && isMdCard" class="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 nm-soft border rounded-xl p-3">
        <label class="space-y-1">
          <span style="color: var(--fg-muted)">条目类型</span>
          <select v-model="fmType" class="w-full nm-surface border rounded-lg px-2 py-1.5" @change="syncMdFormToContent">
            <option value="世界">世界（总纲/背景）</option>
            <option value="角色">角色（人物档案）</option>
            <option value="条目">条目（地点/势力/规则）</option>
            <option value="开场白">开场白</option>
            <option value="设定">设定</option>
          </select>
        </label>

        <label v-if="fmType === '开场白'" class="space-y-1 sm:col-span-2">
          <span style="color: var(--fg-muted)">开场白标题</span>
          <input v-model="fmTitle" placeholder="例如：雨夜推门" class="w-full nm-surface border rounded-lg px-2.5 py-1.5" @input="syncMdFormToContent" />
        </label>

        <template v-else>
          <label class="flex items-center gap-2 pt-4 cursor-pointer">
            <input v-model="fmAlways" type="checkbox" @change="syncMdFormToContent" />
            <span>
              <b>常驻生效</b>
              <span class="block text-[10px]" style="color: var(--fg-muted)">always: true（每轮固定进静态前缀）</span>
            </span>
          </label>
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">关键词触发 tags（逗号分隔）</span>
            <input
              v-model="fmTagsText"
              placeholder="例如：阿青, 茶寮, 暗卫"
              class="w-full nm-surface border rounded-lg px-2.5 py-1.5"
              @input="syncMdFormToContent"
            />
          </label>
        </template>
      </div>

      <div class="space-y-1 flex-1 flex flex-col">
        <label style="color: var(--fg-muted)">条目正文（可用 &#123;&#123;user&#125;&#125; 指代玩家；开场白首行用反引号写时空栏）</label>
        <textarea
          v-model="mdBody"
          rows="16"
          class="w-full nm-soft border rounded-xl p-3 text-sm leading-relaxed focus:outline-none"
          style="font-family: var(--font-prose)"
          @input="syncMdFormToContent"
          @select="onTextSelection"
          @mouseup="onTextSelection"
        ></textarea>
      </div>
    </div>

    <!-- 模式 1B：变量.md 可视化变量编辑器 + 实时单尾状态栏预览 -->
    <div v-else-if="mode === 'visual' && isVarFile" class="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
      <!-- 实时单尾状态栏预览 -->
      <div class="space-y-1.5">
        <div class="font-semibold flex items-center justify-between" style="color: var(--accent)">
          <span>单尾状态栏实时预览（自动挂在最后一楼末尾）</span>
          <span class="text-[11px]" style="color: var(--fg-muted)">本地即时渲染</span>
        </div>
        <GenericStatusBar v-if="parsedVarSchema" :schema="parsedVarSchema" :values="parsedVarValues" />
        <div v-else class="nm-soft border rounded-xl p-3" style="color: var(--fg-muted)">
          在下方添加变量后即可实时预览效果。
        </div>
      </div>

      <!-- 快捷追加一条变量 -->
      <div class="nm-soft border rounded-xl p-3 space-y-2">
        <div class="font-semibold">＋ 快捷新增一条变量</div>
        <div class="grid grid-cols-2 sm:grid-cols-6 gap-2">
          <input v-model="newVarName" placeholder="变量名（如 体力）" class="nm-surface border rounded-lg px-2 py-1.5 sm:col-span-2" />
          <select v-model="newVarType" class="nm-surface border rounded-lg px-2 py-1.5">
            <option value="数字">数字</option>
            <option value="文字">文字</option>
            <option value="开关">开关</option>
            <option value="名单">名单</option>
          </select>
          <select v-if="newVarType === '数字'" v-model="newVarStyle" class="nm-surface border rounded-lg px-2 py-1.5">
            <option value="条">进度条</option>
            <option value="数字">纯数字</option>
          </select>
          <input v-model="newVarDefault" placeholder="初值" class="nm-surface border rounded-lg px-2 py-1.5" />
          <select v-model="newVarColor" class="nm-surface border rounded-lg px-2 py-1.5">
            <option v-for="c in ['金', '绿', '蓝', '粉', '红', '紫', '青', '橙', '灰']" :key="c" :value="c">{{ c }}色</option>
          </select>
        </div>
        <div class="flex items-center justify-between gap-2">
          <input v-model="newVarUnit" placeholder="单位（可选，如 两 / 点 / %）" class="nm-surface border rounded-lg px-2 py-1 w-48" />
          <button
            data-testid="btn-quick-add-var"
            class="px-3 py-1 rounded-lg font-semibold cursor-pointer"
            style="background: var(--accent); color: var(--accent-ink)"
            @click="appendQuickVar"
          >
            加入变量表
          </button>
        </div>
      </div>

      <!-- 同步源码直改 -->
      <div class="space-y-1">
        <div style="color: var(--fg-muted)">变量声明正文（支持分组 ## 组名、范围 0..100、册/列表嵌套树）：</div>
        <textarea
          :value="content"
          rows="12"
          class="w-full nm-soft border rounded-xl p-3 font-mono text-xs leading-relaxed focus:outline-none"
          @input="emit('update:content', ($event.target as HTMLTextAreaElement).value)"
        ></textarea>
      </div>
    </div>

    <!-- 模式 1C：_卡片信息.json 可视化表单 -->
    <div v-else-if="mode === 'visual' && isMetaJson" class="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
      <label class="block space-y-1">
        <span style="color: var(--fg-muted)">卡片简介</span>
        <textarea v-model="metaSummary" rows="4" class="w-full nm-soft border rounded-xl p-3" @input="syncMetaJsonToContent"></textarea>
      </label>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">作者署名</span>
          <input v-model="metaAuthor" class="w-full nm-soft border rounded-lg px-3 py-2" @input="syncMetaJsonToContent" />
        </label>
        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">标签（逗号分隔）</span>
          <input v-model="metaTagsText" placeholder="武侠, 悬疑, 变量" class="w-full nm-soft border rounded-lg px-3 py-2" @input="syncMetaJsonToContent" />
        </label>
      </div>
    </div>

    <!-- 模式 2：纯源码编辑器 -->
    <textarea
      v-else-if="mode === 'source'"
      :value="content"
      spellcheck="false"
      class="flex-1 w-full p-4 font-mono text-xs leading-relaxed bg-transparent resize-none focus:outline-none"
      @input="emit('update:content', ($event.target as HTMLTextAreaElement).value)"
    ></textarea>

    <!-- 模式 3：红绿行级 Diff 对比 -->
    <div v-else-if="mode === 'diff'" class="flex-1 overflow-y-auto p-3 font-mono text-xs space-y-0.5">
      <div
        v-for="(line, idx) in diffLines"
        :key="idx"
        class="px-2 py-0.5 whitespace-pre-wrap break-all rounded"
        :style="
          line.kind === 'add'
            ? 'background: rgba(101, 194, 138, 0.16); color: #a7f3d0'
            : line.kind === 'del'
              ? 'background: rgba(232, 122, 116, 0.16); color: #fecaca'
              : 'opacity: 0.7'
        "
      >
        {{ line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  ' }}{{ line.text }}
      </div>
    </div>

    <!-- 模式 4：30 份历史版本一键恢复 -->
    <div v-else class="flex-1 overflow-y-auto p-4 space-y-2 text-xs">
      <div class="font-semibold" style="color: var(--accent)">文件历史快照（最多保留最近 30 份）</div>
      <div v-if="loadingVersions" style="color: var(--fg-muted)">加载中…</div>
      <div v-else-if="versions.length === 0" style="color: var(--fg-muted)">暂无历史版本（保存或修改后自动归档）。</div>
      <div
        v-for="v in versions"
        :key="v.id"
        class="nm-soft border rounded-lg px-3 py-2 flex items-center justify-between gap-2"
      >
        <span class="font-mono">{{ v.id }}（{{ Math.max(1, Math.round(v.size / 1024)) }}KB）</span>
        <button class="px-2.5 py-1 rounded border cursor-pointer" style="border-color: var(--accent-line); color: var(--accent)" @click="restoreVersion(v.id)">
          恢复此版
        </button>
      </div>
    </div>
  </div>
</template>
