<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { unwrapFencedHtmlBlocks, type FrontendUserScript } from '../utils/regex-runtime';

const props = defineProps<{
  turn: number;
  htmlContent: string;
  rawText: string;
  userRole: string;
  charName: string;
  theme: 'ink' | 'warm' | 'paper' | 'auto';
  fontSize: number;
  lineHeight: number;
  renderScripts?: FrontendUserScript[];
}>();

const emit = defineEmits<{
  (e: 'send-text', text: string): void;
  (e: 'set-input', text: string): void;
  (e: 'toast', msg: string): void;
}>();

const frameId = `nm_rx_${Math.random().toString(36).slice(2, 10)}`;
const frameHeight = ref(160);

const themeVars = computed(() => {
  const sysLight =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: light)').matches;
  const eff = props.theme === 'auto' ? (sysLight ? 'paper' : 'ink') : props.theme;
  if (eff === 'paper') {
    return {
      isLight: true,
      bg: 'transparent',
      fg: '#2a241d',
      fgStrong: '#16120d',
      fgMuted: '#6f6559',
      accent: '#9c6b30',
      border: 'rgba(42,36,29,0.14)',
      soft: 'rgba(42,36,29,0.05)',
      quote: '#6b4719',
    };
  }
  if (eff === 'warm') {
    return {
      isLight: false,
      bg: 'transparent',
      fg: '#e4d8c8',
      fgStrong: '#f6ede0',
      fgMuted: '#a69682',
      accent: '#d8a667',
      border: 'rgba(230,210,185,0.14)',
      soft: 'rgba(255,244,230,0.04)',
      quote: '#f2d3a8',
    };
  }
  return {
    isLight: false,
    bg: 'transparent',
    fg: '#d8dde8',
    fgStrong: '#f3f5fa',
    fgMuted: '#8f98aa',
    accent: '#d6a461',
    border: 'rgba(216,221,232,0.12)',
    soft: 'rgba(255,255,255,0.04)',
    quote: '#eed0a5',
  };
});

function escapeHtmlText(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 将纯文本段落与 HTML/CSS/Script 混合体安全整理成完整 HTML 片段：
 * - 自动拆开 ```html / ```svg / 含 HTML 标签的代码围栏，让美化效果在沙箱里直接渲染；
 * - 其余非 HTML 代码块（如 json/js/py）整理为干净的 <pre class="nm-rx-code">；
 * - 夹在 HTML 块之间的裸纯文本段落包成 `<p class="nm-rx-p">` 保持呼吸感。
 */
function formatMixedHtml(raw: string): string {
  const unwrapped = unwrapFencedHtmlBlocks(String(raw || '').trim()).text.trim();
  if (!unwrapped) return '';

  // 非 HTML 的普通代码块转为 <pre class="nm-rx-code"><code>...</code></pre>
  const s = unwrapped.replace(/```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g, (_m, _lang: string, code: string) => {
    return `<pre class="nm-rx-code"><code>${escapeHtmlText(String(code || '').replace(/\n$/, ''))}</code></pre>`;
  });

  // 如果整体已经是完整的 HTML 文档（如含 <!DOCTYPE 或 <html），直接剥掉外层 html/body 取主体
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(s);
  const headStyles = [...s.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)].map((m) => m[0]).join('\n');
  if (bodyMatch && bodyMatch[1]) {
    return `${headStyles}\n${bodyMatch[1]}`;
  }

  // 把不含 HTML 标签的连续纯文本段落包上 <p class="nm-rx-p">，保留 HTML/style/script 原样
  const lines = s.split(/\r?\n/);
  const out: string[] = [];
  let inTagBlock = 0;
  const tagDepthOpen = /<(style|script|div|section|article|table|details|blockquote|pre|svg|ul|ol|header|footer|nav)\b[^>]*>/gi;
  const tagDepthClose = /<\/(style|script|div|section|article|table|details|blockquote|pre|svg|ul|ol|header|footer|nav)>/gi;

  for (const ln of lines) {
    const trimmed = ln.trim();
    const opens = (ln.match(tagDepthOpen) || []).length;
    const closes = (ln.match(tagDepthClose) || []).length;
    if (inTagBlock > 0 || opens > 0 || trimmed.startsWith('<')) {
      out.push(ln);
    } else if (!trimmed) {
      out.push('');
    } else {
      const htmlLine = trimmed
        .replace(/([“「][^”」]+[”」])/g, '<span class="nm-rx-quote">$1</span>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>');
      out.push(`<p class="nm-rx-p">${htmlLine}</p>`);
    }
    inTagBlock = Math.max(0, inTagBlock + opens - closes);
  }
  return out.join('\n');
}

const srcdoc = computed(() => {
  const tv = themeVars.value;
  const bodyHtml = formatMixedHtml(props.htmlContent);
  const safeRawJson = JSON.stringify(props.rawText || '').replace(/<\/script/gi, '<\\/script');
  const safeUserJson = JSON.stringify(props.userRole || '玩家').replace(/<\/script/gi, '<\\/script');
  const safeCharJson = JSON.stringify(props.charName || '角色').replace(/<\/script/gi, '<\\/script');
  const userScriptsCode = (props.renderScripts || [])
    .filter((s) => s.enabled && s.hook === 'render-latest' && s.code.trim())
    .map(
      (s) =>
        `\ntry {\n/* Narramem User Script: ${s.name.replace(/\*\//g, '')} */\n${s.code}\n} catch (e) { console.warn('[Narramem Script Error]', ${JSON.stringify(s.name)}, e); }\n`,
    )
    .join('\n');

  const closeScript = '<' + '/script>';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="${tv.isLight ? 'light' : 'dark'}" />
<style>
  :root {
    --nm-fg: ${tv.fg};
    --nm-fg-strong: ${tv.fgStrong};
    --nm-fg-muted: ${tv.fgMuted};
    --nm-accent: ${tv.accent};
    --nm-border: ${tv.border};
    --nm-soft: ${tv.soft};
    --nm-quote: ${tv.quote};
    --SmartThemeBodyColor: ${tv.fg};
    --SmartThemeEmColor: ${tv.fgMuted};
    --SmartThemeQuoteColor: ${tv.quote};
    --SmartThemeBorderColor: ${tv.border};
    --SmartThemeBlurTintColor: ${tv.soft};
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--nm-fg);
    font-family: "Noto Serif SC", "Source Han Serif SC", "PingFang SC", "Microsoft YaHei", serif;
    font-size: ${props.fontSize}px;
    line-height: ${props.lineHeight};
    overflow-x: hidden;
    word-break: break-word;
  }
  .nm-rx-root { padding: 2px 0 8px; }
  .nm-rx-p { margin: 0 0 1em; }
  .nm-rx-p:last-child { margin-bottom: 0; }
  .nm-rx-quote { color: var(--nm-quote); }
  details {
    border: 1px solid var(--nm-border);
    border-radius: 10px;
    padding: 8px 12px;
    margin: 10px 0;
    background: var(--nm-soft);
  }
  details > summary {
    cursor: pointer;
    color: var(--nm-accent);
    font-size: 0.88em;
    font-weight: 600;
    user-select: none;
  }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 0.9em; }
  th, td { border: 1px solid var(--nm-border); padding: 6px 10px; text-align: left; }
  .nm-rx-code {
    margin: 10px 0;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--nm-border);
    background: var(--nm-soft);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px;
    line-height: 1.55;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
<script>
(function () {
  var FRAME_ID = ${JSON.stringify(frameId)};
  var RAW_TEXT = ${safeRawJson};
  var USER_NAME = ${safeUserJson};
  var CHAR_NAME = ${safeCharJson};
  var TURN_ID = ${Number(props.turn) || 0};

  function post(type, payload) {
    try { parent.postMessage(Object.assign({ __nmRx: 1, frameId: FRAME_ID, type: type }, payload || {}), '*'); } catch (e) {}
  }

  // 兼容常见 ST 美化正则与剧情选项脚本的最小安全桥（只读当前楼 + 发送/填入输入框，绝不暴露主站 DOM）
  window.getCurrentMessageId = function () { return TURN_ID; };
  window.getChatMessages = function () {
    return [{ message_id: TURN_ID, message: RAW_TEXT, is_user: false, name: CHAR_NAME }];
  };
  window.triggerSlash = function (cmd) {
    var s = String(cmd || '').trim();
    if (!s) return Promise.resolve('');
    var mSend = /^\\/(?:send|sendas|trigger)\\s+([\\s\\S]+)$/i.exec(s);
    if (mSend) {
      var clean = mSend[1].replace(/^name="[^"]*"\\s*/i, '').trim();
      if (clean) post('send-text', { text: clean });
      return Promise.resolve(clean);
    }
    var mSet = /^\\/(?:setinput|input)\\s+([\\s\\S]+)$/i.exec(s);
    if (mSet) {
      post('set-input', { text: mSet[1].trim() });
      return Promise.resolve(mSet[1].trim());
    }
    var mEcho = /^\\/echo\\s+([\\s\\S]+)$/i.exec(s);
    if (mEcho) {
      post('toast', { text: mEcho[1].trim() });
      return Promise.resolve('');
    }
    post('send-text', { text: s });
    return Promise.resolve(s);
  };

  var api = {
    turn: TURN_ID,
    rawText: RAW_TEXT,
    user: USER_NAME,
    char: CHAR_NAME,
    send: function (text) { if (String(text || '').trim()) post('send-text', { text: String(text) }); },
    setInput: function (text) { post('set-input', { text: String(text || '') }); },
    toast: function (text) { post('toast', { text: String(text || '') }); },
    triggerSlash: window.triggerSlash,
  };
  window.Narramem = api;
  window.酒馆 = api;

  var lastH = 0;
  function reportHeight() {
    var root = document.getElementById('nm-rx-root') || document.body;
    var h = Math.ceil(Math.max(root.scrollHeight, document.body.scrollHeight, 48));
    if (h > 0 && Math.abs(h - lastH) > 2) {
      lastH = h;
      post('resize', { height: h + 8 });
    }
  }
  window.addEventListener('load', function () {
    reportHeight();
    setTimeout(reportHeight, 120);
    setTimeout(reportHeight, 450);
  });
  document.addEventListener('toggle', function () { setTimeout(reportHeight, 30); }, true);
  document.addEventListener('click', function () { setTimeout(reportHeight, 60); }, true);
  if (typeof ResizeObserver !== 'undefined') {
    window.addEventListener('DOMContentLoaded', function () {
      var ro = new ResizeObserver(reportHeight);
      ro.observe(document.body);
      var r = document.getElementById('nm-rx-root');
      if (r) ro.observe(r);
      reportHeight();
    });
  }
})();
${closeScript}
</head>
<body>
<div id="nm-rx-root" class="nm-rx-root">${bodyHtml}</div>
<script>
window.addEventListener('DOMContentLoaded', function () {
${userScriptsCode}
});
${closeScript}
</body>
</html>`;
});

function onMessage(ev: MessageEvent) {
  const data = ev.data;
  if (!data || data.__nmRx !== 1 || data.frameId !== frameId) return;
  if (data.type === 'resize' && typeof data.height === 'number') {
    frameHeight.value = Math.max(48, Math.min(4800, Math.ceil(data.height)));
  } else if (data.type === 'send-text' && typeof data.text === 'string' && data.text.trim()) {
    emit('send-text', data.text.trim());
  } else if (data.type === 'set-input' && typeof data.text === 'string') {
    emit('set-input', data.text);
  } else if (data.type === 'toast' && typeof data.text === 'string') {
    emit('toast', data.text);
  }
}

onMounted(() => window.addEventListener('message', onMessage));
onBeforeUnmount(() => window.removeEventListener('message', onMessage));
</script>

<template>
  <iframe
    data-testid="regex-html-frame"
    :srcdoc="srcdoc"
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
    class="w-full border-0 block bg-transparent transition-[height] duration-150"
    :style="{ height: `${frameHeight}px` }"
  ></iframe>
</template>
