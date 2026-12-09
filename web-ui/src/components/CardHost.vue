<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { apiRequest } from '../api/client';
import { audioEngine, type AudioChannel } from '../utils/audio-engine';

export interface PanelShortcutButton {
  panelName: string;
  name: string;
  visible: boolean;
}

const props = defineProps<{
  saveId: string;
  worldBook: string;
  userRole: string;
  panelIndex: number;
  panelName: string;
  spot: string;
  theme: string;
  varsSnapshot: Record<string, unknown>;
}>();

const emit = defineEmits<{
  (e: 'vars-updated', vars: Record<string, unknown>): void;
  (e: 'send-turn', payload: { text: string; narr: string }): void;
  (e: 'exit-fullscreen'): void;
  (e: 'buttons-changed', payload: { panelName: string; buttons: PanelShortcutButton[] }): void;
  (e: 'toast', msg: string): void;
}>();

const iframeRef = ref<HTMLIFrameElement | null>(null);
const docHtml = ref('');
const frameHeight = ref(240);
const collapsedZero = ref(false);
const floatStyle = ref<Record<string, string>>({});
const sandboxErrors = ref<Array<{ title: string; message: string; file: string; line: number }>>([]);
const loadError = ref('');

function postToSandbox(msg: Record<string, unknown>) {
  // 深拷贝脱掉 Vue 3 Reactive Proxy，防止 window.postMessage 抛出 DataCloneError
  const plain = JSON.parse(JSON.stringify({ __narramem: true, ...msg }));
  iframeRef.value?.contentWindow?.postMessage(plain, '*');
}

async function loadDoc() {
  loadError.value = '';
  sandboxErrors.value = [];
  try {
    const res = await apiRequest<{ ok: boolean; html: string }>(
      `/saves/${encodeURIComponent(props.saveId)}/card-doc/${props.panelIndex}`,
    );
    docHtml.value = res.html || '';
  } catch (err: any) {
    loadError.value = err?.message || '面板加载失败';
  }
}

async function handleBridgeRequest(id: string, action: string, data: Record<string, any>) {
  const sid = encodeURIComponent(props.saveId);
  try {
    let result: unknown = null;

    if (action === 'vars:read') {
      const state = await apiRequest<{ vars: Record<string, unknown> }>(`/saves/${sid}/state`);
      const all = state.vars || {};
      if (data.path) {
        const segs = String(data.path).split('.');
        let cur: any = all;
        for (const s of segs) cur = cur?.[s];
        result = cur;
      } else {
        result = all;
      }
    } else if (action === 'vars:op') {
      const res = await apiRequest<{ vars: Record<string, unknown> }>(`/saves/${sid}/card-vars`, {
        method: 'POST',
        body: data,
      });
      result = res.vars;
      emit('vars-updated', res.vars);
    } else if (action === 'vars:batch') {
      const res = await apiRequest<{ vars: Record<string, unknown> }>(`/saves/${sid}/card-vars`, {
        method: 'POST',
        body: { ops: data.ops },
      });
      result = res.vars;
      emit('vars-updated', res.vars);
    } else if (action === 'store:read') {
      // 宿主按绑定到当前 iframe 实例的 panelName 强隔离读写，绝不信任沙箱自报面板名
      const res = await apiRequest<{ data: Record<string, unknown> }>(
        `/saves/${sid}/card-store?panel=${encodeURIComponent(props.panelName)}`,
      );
      result = res.data || {};
    } else if (action === 'store:write') {
      const res = await apiRequest<{ data: Record<string, unknown> }>(`/saves/${sid}/card-store`, {
        method: 'POST',
        body: { panel: props.panelName, data: data.data || {} },
      });
      result = res.data || {};
    } else if (action === 'turn:send') {
      emit('send-turn', { text: String(data.text || ''), narr: String(data.narr || '') });
      result = { ok: true };
    } else if (action === 'narr:append') {
      result = await apiRequest(`/saves/${sid}/card-narr`, {
        method: 'POST',
        body: { text: String(data.text || '') },
      });
    } else if (action === 'body:read') {
      const res = await apiRequest<{ items: unknown[] }>(`/saves/${sid}/card-body?count=${Number(data.count || 1)}`);
      result = res.items || [];
    } else if (action === 'context:scene') {
      const res = await apiRequest<{ scene: string }>(`/saves/${sid}/card-context?kind=scene`);
      result = res.scene || '';
    } else if (action === 'context:chars') {
      const q = data.name ? `&name=${encodeURIComponent(String(data.name))}` : '';
      result = await apiRequest(`/saves/${sid}/card-context?kind=chars${q}`);
    } else if (action === 'context:timeline') {
      const res = await apiRequest<{ items: unknown[] }>(
        `/saves/${sid}/card-context?kind=timeline&count=${Number(data.count || 10)}`,
      );
      result = res.items || [];
    } else if (action === 'audio:play') {
      const ch: AudioChannel = data.channel === 'ambient' ? 'ambient' : 'bgm';
      const rawAudio = data.audio;
      const resolveUrl = (u: string) =>
        u.startsWith('素材/')
          ? `/api/plugins/narramem/worlds/${encodeURIComponent(props.worldBook)}/asset/${encodeURI(u.slice(3))}`
          : u;
      if (typeof rawAudio === 'string') {
        audioEngine.play(ch, { url: resolveUrl(rawAudio) });
      } else if (rawAudio && typeof rawAudio === 'object') {
        const u = String(rawAudio.url || rawAudio['地址'] || '');
        audioEngine.play(ch, { url: resolveUrl(u), title: rawAudio.title || rawAudio['标题'] });
      }
      result = { ok: true };
    } else if (action === 'audio:pause') {
      audioEngine.pause(data.channel === 'ambient' ? 'ambient' : 'bgm');
      result = { ok: true };
    } else if (action === 'audio:list') {
      const ch: AudioChannel = data.channel === 'ambient' ? 'ambient' : 'bgm';
      const list = Array.isArray(data.list)
        ? data.list.map((x: any) => ({
            url: String(x?.url || x?.['地址'] || ''),
            title: x?.title || x?.['标题'],
          }))
        : [];
      audioEngine.setList(ch, list);
      result = { ok: true };
    } else if (action === 'audio:settings') {
      const ch: AudioChannel = data.channel === 'ambient' ? 'ambient' : 'bgm';
      const s = data.settings || {};
      audioEngine.updateSettings(ch, {
        ...(s.volume !== undefined || s['音量'] !== undefined ? { volume: Number(s.volume ?? s['音量']) } : {}),
        ...(s.muted !== undefined || s['静音'] !== undefined ? { muted: Boolean(s.muted ?? s['静音']) } : {}),
        ...(s.mode || s['模式'] ? { mode: s.mode || s['模式'] } : {}),
      });
      result = { ok: true };
    } else if (action === 'buttons:set') {
      const rawList = Array.isArray(data.buttons) ? data.buttons : [];
      const buttons: PanelShortcutButton[] = rawList
        .map((b: any) => ({
          panelName: props.panelName,
          name: String(b?.name || b?.['名'] || '').trim(),
          visible: b?.visible !== false && b?.['显'] !== false,
        }))
        .filter((b: PanelShortcutButton) => Boolean(b.name));
      emit('buttons-changed', { panelName: props.panelName, buttons });
      result = { ok: true };
    } else if (action === 'buttons:remove') {
      emit('buttons-changed', { panelName: props.panelName, buttons: [] });
      result = { ok: true };
    } else if (action === 'ui:toast') {
      emit('toast', String(data.text || ''));
      result = { ok: true };
    } else if (action === 'ai:ask' || action === 'ai:bg') {
      const res = await apiRequest<{ text: string }>(`/saves/${sid}/card-ai`, {
        method: 'POST',
        body: { ...data, mode: action === 'ai:bg' ? 'bg' : 'ask' },
      });
      result = res.text;
    } else if (action === 'asset:fetch') {
      const url = `/api/plugins/narramem/worlds/${encodeURIComponent(props.worldBook)}/asset/${encodeURI(String(data.name || ''))}`;
      const resp = await fetch(url, { credentials: 'same-origin' });
      if (!resp.ok) throw new Error(`素材加载失败 HTTP ${resp.status}`);
      const buffer = await resp.arrayBuffer();
      const mime = resp.headers.get('Content-Type') || 'application/octet-stream';
      iframeRef.value?.contentWindow?.postMessage(
        { __narramem: true, kind: 'res', id, ok: true, data: { buffer, mime } },
        '*',
        [buffer],
      );
      return;
    } else if (action === 'visual:card-draw') {
      const csrfRes = await fetch('/csrf-token', { credentials: 'same-origin' });
      const csrfJson = (await csrfRes.json().catch(() => ({}))) as { token?: string };
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (csrfJson.token && csrfJson.token !== 'disabled') headers['X-CSRF-TOKEN'] = csrfJson.token;
      const resp = await fetch('/api/plugins/narramem/visual/card-draw', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify(data),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const blob = await resp.blob();
      result = {
        seed: Number(resp.headers.get('X-Seed') || 0),
        dataUrl: await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.readAsDataURL(blob);
        }),
      };
    } else {
      throw new Error(`未知宿主能力调用：${action}`);
    }

    postToSandbox({ kind: 'res', id, ok: true, data: result });
  } catch (err: any) {
    postToSandbox({ kind: 'res', id, ok: false, error: err?.message || String(err) });
  }
}

function onWindowMessage(ev: MessageEvent) {
  // 严格按 e.source 鉴权，绝不处理非本 iframe 的消息
  if (!iframeRef.value || ev.source !== iframeRef.value.contentWindow) return;
  const msg = ev.data;
  if (!msg || !msg.__narramem) return;

  if (msg.kind === 'ready') {
    postToSandbox({
      kind: 'event',
      event: 'init',
      payload: {
        vars: props.varsSnapshot,
        meta: { saveId: props.saveId, userRole: props.userRole, theme: props.theme },
      },
    });
  } else if (msg.kind === 'height') {
    const rawH = Math.ceil(Number(msg.height) || 0);
    if (rawH <= 0) {
      collapsedZero.value = true;
      frameHeight.value = 0;
    } else {
      collapsedZero.value = false;
      frameHeight.value = Math.min(2000, Math.max(24, rawH));
    }
  } else if (msg.kind === 'error') {
    sandboxErrors.value.push({
      title: String(msg.title || '错误'),
      message: String(msg.message || ''),
      file: String(msg.file || 'inline'),
      line: Number(msg.line || 1),
    });
    if (sandboxErrors.value.length > 5) {
      sandboxErrors.value = sandboxErrors.value.slice(-5);
    }
  } else if (msg.kind === 'float') {
    if (msg.spec === '满') {
      floatStyle.value = { left: '0', top: '0', width: '100vw', height: '100vh' };
    } else if (msg.spec && typeof msg.spec === 'object') {
      floatStyle.value = {
        left: `${Number(msg.spec['左'] ?? 16)}px`,
        top: `${Number(msg.spec['上'] ?? 72)}px`,
        width: `${Number(msg.spec['宽'] ?? 320)}px`,
        height: `${Number(msg.spec['高'] ?? 360)}px`,
      };
    }
  } else if (msg.kind === 'exit-fullscreen') {
    emit('exit-fullscreen');
  } else if (msg.kind === 'req' && msg.id) {
    void handleBridgeRequest(String(msg.id), String(msg.action || ''), msg.data || {});
  }
}

watch(
  () => [props.saveId, props.panelIndex],
  () => void loadDoc(),
  { immediate: true },
);

watch(
  () => props.varsSnapshot,
  (val) => postToSandbox({ kind: 'event', event: '变量变了', payload: val }),
  { deep: true },
);

watch(
  () => props.theme,
  (t) => postToSandbox({ kind: 'event', event: '主题变了', payload: t }),
);

function notifyButtonClick(buttonName: string) {
  postToSandbox({ kind: 'event', event: `按钮:${buttonName}`, payload: { name: buttonName } });
}

defineExpose({ notifyButtonClick });

onMounted(() => {
  window.addEventListener('message', onWindowMessage);
  if (props.spot === '整屏') document.body.classList.add('nm-fullscreen-lock');
});
onBeforeUnmount(() => {
  window.removeEventListener('message', onWindowMessage);
  if (props.spot === '整屏') document.body.classList.remove('nm-fullscreen-lock');
  emit('buttons-changed', { panelName: props.panelName, buttons: [] });
});
</script>

<template>
  <div
    :class="
      spot === '整屏'
        ? 'fixed inset-0 z-50 flex flex-col nm-surface'
        : spot === '悬浮'
          ? 'fixed z-40 rounded-xl shadow-xl border overflow-hidden nm-surface'
          : collapsedZero
            ? 'w-full overflow-hidden'
            : 'w-full rounded-xl border overflow-hidden nm-surface'
    "
    :style="spot === '悬浮' ? floatStyle : {}"
  >
    <div
      v-if="spot === '整屏'"
      class="h-10 px-4 border-b flex items-center justify-between text-xs shrink-0"
      style="border-color: var(--border)"
    >
      <span class="font-medium">{{ panelName }}（沙箱整屏）</span>
      <button
        class="px-2.5 py-1 rounded border cursor-pointer"
        style="border-color: var(--border)"
        @click="emit('exit-fullscreen')"
      >
        退出整屏
      </button>
    </div>

    <div v-if="loadError" class="p-3 text-xs text-red-400">{{ loadError }}</div>

    <!-- 严格 sandbox="allow-scripts"（绝不授予 allow-same-origin） -->
    <iframe
      v-if="docHtml"
      ref="iframeRef"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      :srcdoc="docHtml"
      class="w-full border-0 block"
      :style="spot === '整屏' ? { flex: '1', height: '100%', colorScheme: 'normal' } : { height: `${frameHeight}px`, colorScheme: 'normal' }"
    />

    <!-- 源码级沙箱报错红框（精准显示原文件名与行号，最多 5 条可一键关闭） -->
    <div
      v-if="sandboxErrors.length > 0"
      class="p-2.5 bg-red-950/60 border-t border-red-800/70 text-[11px] text-red-200 space-y-1"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold">沙箱面板报错诊断（{{ panelName }}）：</span>
        <button class="px-1.5 py-0.5 rounded bg-red-900/60 cursor-pointer" @click="sandboxErrors = []">×</button>
      </div>
      <div v-for="(err, idx) in sandboxErrors" :key="idx" class="font-mono">
        [{{ err.file }}:{{ err.line }}] {{ err.title }} — {{ err.message }}
      </div>
    </div>
  </div>
</template>
