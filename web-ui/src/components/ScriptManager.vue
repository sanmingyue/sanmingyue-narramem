<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { apiRequest } from '../api/client';
import type { FrontendUserScript } from '../utils/regex-runtime';
import NmIcon from './NmIcon.vue';
import NmAlert from './ui/NmAlert.vue';
import NmModal from './ui/NmModal.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';

const props = defineProps<{
  selectedPreset?: string;
  activeWorld?: string;
}>();

const emit = defineEmits<{
  (e: 'changed'): void;
  (e: 'open-studio', worldName: string): void;
  (e: 'toast', payload: { text: string; tone?: 'info' | 'success' | 'warning' }): void;
}>();

const loading = ref(false);
const scripts = ref<FrontendUserScript[]>([]);
const cardScripts = ref<Array<{ name: string; kind: string; detail: string }>>([]);
const legacyPresetScripts = ref<Array<{ name: string; enabled: boolean }>>([]);
const showApiHelp = ref(false);

const editorOpen = ref(false);
const editingId = ref('');
const form = ref({
  name: '',
  description: '',
  hook: 'outbound-messages' as FrontendUserScript['hook'],
  enabled: true,
  code: '',
});

const importOpen = ref(false);
const importJsonText = ref('');

const HOOK_LABELS: Record<FrontendUserScript['hook'], string> = {
  'outbound-messages': '出站消息打包器（发送 API 前 · 自定义 NoAss / 破限）',
  'render-latest': '最新一楼沙箱增强（DOM / 样式 / 点击交互）',
  'pre-send': '发送前输入预处理（变换用户输入文本）',
  'post-display': '最新一楼文本后处理（纯文本变换）',
};

const TEMPLATES: Array<{ label: string; name: string; description: string; hook: FrontendUserScript['hook']; code: string }> = [
  {
    label: '模板：自定义 NoAss / ChatSquash 打包器',
    name: '自定义 NoAss 出站打包器',
    description: '发送给模型前，把所有历史与角色消息拼成单条 user 文本，彻底消除 assistant 轮次（适合不支持预填充或需要自定义 NoAss 的预设）。',
    hook: 'outbound-messages',
    code: `// 在服务端安全沙箱中运行，发给 API 与「提示词预览」均会同步生效
// ctx = { messages, model, presetName, user, char, tier, vars, sampling }
function transform(ctx) {
  const sysParts = [];
  const bodyParts = [];
  for (const m of ctx.messages) {
    if (!m.content || !m.content.trim()) continue;
    if (m.role === 'system' && bodyParts.length === 0) {
      sysParts.push(m.content.trim());
    } else if (m.role === 'assistant') {
      bodyParts.push('[' + ctx.char + ']\\n' + m.content.trim());
    } else if (m.role === 'user') {
      bodyParts.push('[' + ctx.user + ']\\n' + m.content.trim());
    } else {
      bodyParts.push(m.content.trim());
    }
  }
  const out = [];
  if (sysParts.length) out.push({ role: 'system', content: sysParts.join('\\n\\n') });
  out.push({ role: 'user', content: bodyParts.join('\\n\\n---\\n\\n') });
  return out;
}`,
  },
  {
    label: '模板：自定义尾部破限 / 标签包装器',
    name: '自定义尾部规则包装',
    description: '在最终发出的消息尾部按需追加自定义引导段或 stop 停止词，不污染叙忆后台记忆。',
    hook: 'outbound-messages',
    code: `function transform(ctx) {
  const next = ctx.messages.map((m) => ({ role: m.role, content: m.content }));
  // 示例：仅在特定预设生效时，追加尾部确认或设置停止词
  next.push({
    role: 'user',
    content: '[输出要求：请保持沉浸叙事风格，使用 <content>...</content> 包裹正文。]',
  });
  return {
    messages: next,
    // stop: ['</content>'],
  };
}`,
  },
  {
    label: '模板：快捷剧情选项按钮',
    name: '快捷剧情选项点击发送',
    description: '把最新一楼里的 [选项] 列表渲染成可点击按钮，点一下直接发送。',
    hook: 'render-latest',
    code: `// 在最新一楼渲染沙箱内执行，可安全调用 window.Narramem
const root = document.getElementById('nm-rx-root');
if (!root) return;
const raw = window.Narramem.rawText || '';
const matches = [...raw.matchAll(/^\\s*[-*]\\s*\\[选项\\]\\s*(.+)$/gm)];
if (!matches.length) return;
const wrap = document.createElement('div');
wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;padding-top:10px;border-top:1px solid var(--nm-border)';
for (const m of matches) {
  const txt = m[1].trim();
  const btn = document.createElement('button');
  btn.textContent = txt;
  btn.style.cssText = 'padding:6px 12px;border-radius:8px;border:1px solid var(--nm-border);background:var(--nm-soft);color:var(--nm-accent);cursor:pointer;font-size:13px';
  btn.onclick = () => window.Narramem.send(txt);
  wrap.appendChild(btn);
}
root.appendChild(wrap);`,
  },
  {
    label: '模板：发送前快捷指令展开',
    name: '发送前场外指令缩写',
    description: '把开头的 "/ooc " 自动展开成标准中文场外括号指示。',
    hook: 'pre-send',
    code: `function transform(text, ctx) {
  return text.replace(/^\\/ooc\\s+/i, '（场外指示：') + (/^\\/ooc\\s+/i.test(text) ? '）' : '');
}`,
  },
];

async function loadScripts() {
  loading.value = true;
  try {
    const params = new URLSearchParams();
    if (props.activeWorld) params.set('world', props.activeWorld);
    if (props.selectedPreset) params.set('preset', props.selectedPreset);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await apiRequest<any>(`/extensions/scripts${qs}`);
    scripts.value = res.scripts || [];
    cardScripts.value = res.cardScripts || [];
    legacyPresetScripts.value = res.legacyPresetScripts || [];
  } catch (err: any) {
    emit('toast', { text: `加载脚本失败：${err?.message || String(err)}`, tone: 'warning' });
  } finally {
    loading.value = false;
  }
}

function openCreate(tpl?: (typeof TEMPLATES)[number]) {
  editingId.value = '';
  form.value = {
    name: tpl?.name || '',
    description: tpl?.description || '',
    hook: tpl?.hook || 'render-latest',
    enabled: true,
    code: tpl?.code || '',
  };
  editorOpen.value = true;
}

function openEdit(sc: FrontendUserScript) {
  editingId.value = sc.id;
  form.value = {
    name: sc.name,
    description: sc.description,
    hook: sc.hook,
    enabled: sc.enabled,
    code: sc.code,
  };
  editorOpen.value = true;
}

async function saveForm() {
  if (!form.value.name.trim() && !form.value.code.trim()) {
    emit('toast', { text: '请填写脚本名称和代码', tone: 'warning' });
    return;
  }
  try {
    if (editingId.value) {
      await apiRequest(`/extensions/scripts/${encodeURIComponent(editingId.value)}`, {
        method: 'PUT',
        body: form.value,
      });
      emit('toast', { text: '脚本已保存', tone: 'success' });
    } else {
      await apiRequest('/extensions/scripts', {
        method: 'POST',
        body: form.value,
      });
      emit('toast', { text: '已创建脚本', tone: 'success' });
    }
    editorOpen.value = false;
    await loadScripts();
    emit('changed');
  } catch (err: any) {
    emit('toast', { text: `保存失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function toggleScript(sc: FrontendUserScript) {
  const next = !sc.enabled;
  try {
    await apiRequest(`/extensions/scripts/${encodeURIComponent(sc.id)}`, {
      method: 'PUT',
      body: { enabled: next },
    });
    sc.enabled = next;
    emit('changed');
    emit('toast', { text: `${next ? '已启用' : '已停用'}脚本「${sc.name}」`, tone: 'success' });
  } catch (err: any) {
    emit('toast', { text: `切换失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function deleteScript(sc: FrontendUserScript) {
  try {
    await apiRequest(`/extensions/scripts/${encodeURIComponent(sc.id)}`, { method: 'DELETE' });
    emit('toast', { text: `已删除脚本「${sc.name}」`, tone: 'success' });
    await loadScripts();
    emit('changed');
  } catch (err: any) {
    emit('toast', { text: `删除失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function importScripts() {
  try {
    const parsed = JSON.parse(importJsonText.value);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const res = await apiRequest<any>('/extensions/scripts', {
      method: 'POST',
      body: { scripts: list },
    });
    importOpen.value = false;
    importJsonText.value = '';
    emit('toast', { text: `已导入 ${res.added?.length || 0} 个脚本`, tone: 'success' });
    await loadScripts();
    emit('changed');
  } catch (err: any) {
    emit('toast', { text: `导入失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

function exportScripts() {
  if (scripts.value.length === 0) {
    emit('toast', { text: '暂无用户脚本可导出', tone: 'info' });
    return;
  }
  const blob = new Blob([JSON.stringify(scripts.value, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'narramem-user-scripts.json';
  a.click();
  URL.revokeObjectURL(url);
}

watch(() => [props.activeWorld, props.selectedPreset], () => loadScripts());
onMounted(() => loadScripts());
</script>

<template>
  <div class="space-y-4">
    <NmAlert tone="info">
      这里是叙忆专属的脚本扩展位（独立 1+1 架构）：支持管理出站消息打包器（自定义 NoAss / ChatSquash / 尾部破限）、最新一楼沙箱增强、发送前预处理与正文后处理。所有脚本运行在严格隔离的沙箱内，绝不寄生主界面 DOM 或污染后台记忆。
    </NmAlert>

    <!-- 检测到原版 ST 预设内含旧酒馆助手脚本时的透明提示（绝不直接执行原版 DOM 寄生脚本） -->
    <NmAlert
      v-if="legacyPresetScripts.length > 0"
      tone="warning"
      :title="`检测到当前原版预设内含 ${legacyPresetScripts.length} 个旧酒馆助手（TavernHelper）脚本`"
    >
      <div class="space-y-1.5">
        <div>
          叙忆不直接运行依赖原版酒馆 DOM 的旧脚本，以免互相踩踏或破坏稳定前缀。若该脚本用于 NoAss / 消息合并 / 破限包装，可直接在「预设条目 → 出站消息打包」切换为 <strong>NoAss</strong>，或使用下方「模板：自定义 NoAss / ChatSquash 打包器（<code>outbound-messages</code>）」迁移到叙忆标准钩子。
        </div>
        <div class="flex flex-wrap gap-1.5 pt-0.5">
          <span
            v-for="ls in legacyPresetScripts"
            :key="ls.name"
            class="px-2 py-0.5 rounded border text-[11px]"
            style="border-color: var(--border); background: var(--bg-soft)"
          >
            {{ ls.name }}{{ ls.enabled ? '' : '（原停用）' }}
          </span>
        </div>
      </div>
    </NmAlert>

    <!-- 全局用户脚本操作区 -->
    <div class="nm-surface border rounded-2xl p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-bold" style="color: var(--fg-strong)">叙忆全局脚本（{{ scripts.length }}）</h3>
          <p class="text-[11px]" style="color: var(--fg-muted)">保存在本地 <code>user-scripts.json</code>，支持随时启停与 JSON 导入导出</p>
        </div>
        <div class="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            data-testid="btn-script-create"
            class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
            style="background: var(--accent); color: var(--accent-ink)"
            @click="openCreate()"
          >
            <NmIcon name="plus" :size="12" />
            <span>新建脚本</span>
          </button>
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
            style="border-color: var(--border)"
            @click="importOpen = true"
          >
            <NmIcon name="upload" :size="12" />
            <span>导入 JSON</span>
          </button>
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
            style="border-color: var(--border)"
            @click="exportScripts"
          >
            <NmIcon name="download" :size="12" />
            <span>导出</span>
          </button>
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
            style="border-color: var(--border)"
            @click="showApiHelp = !showApiHelp"
          >
            <NmIcon name="book" :size="12" />
            <span>{{ showApiHelp ? '收起 API 速查' : 'API 速查' }}</span>
          </button>
        </div>
      </div>

      <!-- 一键模板 -->
      <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span style="color: var(--fg-muted)">快速新建模板：</span>
        <button
          v-for="tpl in TEMPLATES"
          :key="tpl.name"
          class="px-2.5 py-1 rounded-lg border nm-soft cursor-pointer hover:opacity-85"
          style="border-color: var(--border); color: var(--accent)"
          @click="openCreate(tpl)"
        >
          {{ tpl.label }}
        </button>
      </div>

      <!-- API 速查 -->
      <div v-if="showApiHelp" class="nm-soft border rounded-xl p-3 text-[11.5px] space-y-1.5 font-mono" style="border-color: var(--border)">
        <div class="font-sans font-semibold text-xs" style="color: var(--fg-strong)">出站消息打包器（outbound-messages 钩子 · 服务端安全沙箱）</div>
        <div>定义 <code>function transform(ctx) &#123; return nextMessages; &#125;</code> 或 <code>return &#123; messages, stop &#125;</code></div>
        <div><code>ctx.messages</code> — 即将发往 API 的 <code>&#123; role, content &#125;[]</code> 消息数组（已在提示词预览镜同步生效）</div>
        <div><code>ctx.model / presetName / user / char / tier / vars / sampling</code> — 只读上下文信息</div>
        <div class="font-sans font-semibold text-xs pt-1" style="color: var(--fg-strong)">沙箱桥可用接口（render-latest 钩子）</div>
        <div><code>window.Narramem.send(text)</code> — 发送一条新消息并驱动下一轮</div>
        <div><code>window.Narramem.setInput(text)</code> — 把文本填入底部输入框（不直接发送）</div>
        <div><code>window.Narramem.toast(msg)</code> — 弹出轻量提示</div>
        <div><code>window.Narramem.rawText / turn / user / char</code> — 读取当前楼原稿、轮号与角色名</div>
        <div><code>window.triggerSlash('/send ...' | '/setinput ...')</code> / <code>getCurrentMessageId()</code> / <code>getChatMessages()</code> — 兼容常见 ST 美化选项脚本</div>
        <div class="font-sans font-semibold text-xs pt-1" style="color: var(--fg-strong)">文本钩子（pre-send / post-display）</div>
        <div>定义 <code>function transform(text, ctx) &#123; return nextText; &#125;</code> 返回处理后的字符串</div>
      </div>
    </div>

    <!-- 全局脚本列表 -->
    <div v-if="loading" class="text-center py-6 text-xs" style="color: var(--fg-muted)">正在加载脚本…</div>
    <div v-else-if="scripts.length === 0" class="nm-surface border rounded-2xl p-7 text-center text-xs" style="color: var(--fg-muted)">
      还没有添加全局脚本。可以点上方「新建脚本」或直接套用快捷模板。
    </div>
    <div v-else class="space-y-2">
      <div
        v-for="sc in scripts"
        :key="sc.id"
        class="nm-surface border rounded-xl px-4 py-3 flex items-start justify-between gap-3 text-xs"
        style="border-color: var(--border)"
      >
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold" :style="{ color: sc.enabled ? 'var(--fg-strong)' : 'var(--fg-muted)' }">{{ sc.name }}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px]" style="background: var(--accent-soft); color: var(--accent)">
              {{ HOOK_LABELS[sc.hook] }}
            </span>
          </div>
          <div v-if="sc.description" class="text-[11.5px]" style="color: var(--fg-muted)">{{ sc.description }}</div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button class="px-2.5 py-1 rounded-lg border cursor-pointer" style="border-color: var(--border)" @click="openEdit(sc)">编辑</button>
          <NmPopconfirm title="删除这个脚本？" confirm-text="删除" danger @confirm="deleteScript(sc)">
            <button class="p-1.5 rounded-lg border cursor-pointer" style="border-color: var(--border); color: var(--danger)">
              <NmIcon name="trash" :size="12" />
            </button>
          </NmPopconfirm>
          <button
            class="px-3 py-1 rounded-lg border font-medium cursor-pointer"
            :style="
              sc.enabled
                ? 'background: var(--accent); color: var(--accent-ink); border-color: var(--accent)'
                : 'border-color: var(--border); color: var(--fg-muted)'
            "
            @click="toggleScript(sc)"
          >
            {{ sc.enabled ? '已启用' : '已停用' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 当前角色卡自带面板与脚本透视 -->
    <div v-if="activeWorld" class="nm-surface border rounded-2xl p-4 space-y-2.5 text-xs">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-bold" style="color: var(--fg-strong)">当前角色卡自带面板与脚本（{{ activeWorld }}）</h3>
          <p class="text-[11px]" style="color: var(--fg-muted)">卡内的 <code>状态栏.html/css/js</code> 与 <code>_卡片信息.json</code> 行规则可直接在角色卡工坊中编辑预览</p>
        </div>
        <button
          class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border cursor-pointer"
          style="border-color: var(--accent-line); color: var(--accent)"
          @click="emit('open-studio', activeWorld)"
        >
          <NmIcon name="feather" :size="12" />
          <span>去工坊编辑</span>
        </button>
      </div>
      <div v-if="cardScripts.length === 0" class="text-[11.5px] py-2" style="color: var(--fg-muted)">
        当前角色卡暂未声明自定义 HTML/JS 面板或正文样式规则（默认使用叙忆通用单尾状态栏）。
      </div>
      <div v-else class="space-y-1.5">
        <div
          v-for="cs in cardScripts"
          :key="cs.name"
          class="nm-soft border rounded-xl px-3 py-2 flex items-center justify-between gap-2"
          style="border-color: var(--border)"
        >
          <span class="font-medium" style="color: var(--fg-strong)">{{ cs.name }}</span>
          <span class="text-[11px]" style="color: var(--fg-muted)">{{ cs.kind }} · {{ cs.detail }}</span>
        </div>
      </div>
    </div>

    <!-- 新建/编辑弹窗 -->
    <NmModal
      :open="editorOpen"
      :title="editingId ? '编辑叙忆脚本' : '新建叙忆脚本'"
      subtitle="运行在隔离沙箱或受控文本钩子中，报错自动兜底不影响主界面"
      max-width="lg"
      @close="editorOpen = false"
    >
      <div class="space-y-3 text-xs">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">脚本名称</span>
            <input v-model="form.name" placeholder="例如：快捷剧情选项按钮" class="w-full nm-soft border rounded-lg px-3 py-2" />
          </label>
          <label class="space-y-1">
            <span style="color: var(--fg-muted)">挂载时机</span>
            <select v-model="form.hook" class="w-full nm-soft border rounded-lg px-3 py-2">
              <option value="outbound-messages">出站消息打包器（发送 API 前 · 自定义 NoAss / 破限）</option>
              <option value="render-latest">最新一楼沙箱增强（DOM / 样式 / 交互）</option>
              <option value="pre-send">发送前输入预处理（transform）</option>
              <option value="post-display">最新一楼文本后处理（transform）</option>
            </select>
          </label>
        </div>
        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">脚本说明（选填）</span>
          <input v-model="form.description" placeholder="一句话说明这个脚本做什么" class="w-full nm-soft border rounded-lg px-3 py-2" />
        </label>
        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">JavaScript 代码</span>
          <textarea
            v-model="form.code"
            rows="10"
            class="w-full nm-soft border rounded-lg p-2.5 font-mono text-[11.5px]"
            placeholder="// 在这里编写脚本代码"
          ></textarea>
        </label>
      </div>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="editorOpen = false">取消</button>
        <button class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="saveForm">
          保存脚本
        </button>
      </template>
    </NmModal>

    <!-- 导入 JSON 弹窗 -->
    <NmModal
      :open="importOpen"
      title="导入叙忆脚本 JSON"
      subtitle="粘贴导出的单个脚本对象或脚本数组 JSON"
      max-width="md"
      @close="importOpen = false"
    >
      <textarea
        v-model="importJsonText"
        rows="8"
        class="w-full nm-soft border rounded-lg p-2.5 font-mono text-[11.5px]"
        placeholder='[{"name": "示例脚本", "hook": "render-latest", "code": "..."}]'
      ></textarea>
      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="importOpen = false">取消</button>
        <button class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer" style="background: var(--accent); color: var(--accent-ink)" @click="importScripts">
          确认导入
        </button>
      </template>
    </NmModal>
  </div>
</template>
