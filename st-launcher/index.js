// 叙忆 (Narramem) 极薄原生 SillyTavern 启动扩展（全闭包隔离版）
// 职责：在原版 ST 页面中不侵入任何原有逻辑、不暴露任何全局变量、与酒馆助手等第三方扩展 100% 隔离共存，仅提供：
// 1. 扩展面板里的「叙忆 (Narramem) 引擎」状态与接管/还原控制；
// 2. 顶栏一个极简快捷入口，方便玩家在原版酒馆与叙忆纯净界面间 1 秒互切。
(function narramemLauncherIsolated() {
  'use strict';

  const API_BASE = '/api/plugins/narramem/kernel';
  const PARALLEL_APP_URL = '/api/plugins/narramem/app/';

  async function getHeaders() {
    const ctx = window.SillyTavern?.getContext?.();
    if (typeof ctx?.getRequestHeaders === 'function') {
      return ctx.getRequestHeaders();
    }
    const res = await fetch('/csrf-token');
    const data = await res.json().catch(() => ({}));
    return {
      'Content-Type': 'application/json',
      ...(data.token && data.token !== 'disabled' ? { 'X-CSRF-TOKEN': data.token } : {}),
    };
  }

  async function fetchStatus() {
    const res = await fetch(`${API_BASE}/status`, { headers: await getHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function callTakeover(action) {
    const res = await fetch(`${API_BASE}/takeover/${action}`, {
      method: 'POST',
      headers: await getHeaders(),
      body: '{}',
    });
    return res.json();
  }

  function mountTopBarShortcut() {
    const topBar = document.getElementById('top-settings-holder');
    if (!topBar || document.getElementById('narramem-topbar-btn')) return;

    const btn = document.createElement('div');
    btn.id = 'narramem-topbar-btn';
    btn.className = 'drawer';
    btn.title = '切换到 叙忆 (Narramem) 纯净引擎界面';
    btn.setAttribute('data-narramem-isolated', '1');
    btn.innerHTML = `
      <div class="drawer-toggle" style="display:flex!important;align-items:center!important;gap:4px!important;cursor:pointer!important;padding:0 8px!important;user-select:none!important;">
        <span style="font-size:13px!important;font-weight:700!important;color:#d7a153!important;white-space:nowrap!important;letter-spacing:0.04em!important;">叙忆</span>
      </div>
    `;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      window.location.href = PARALLEL_APP_URL;
    });
    topBar.appendChild(btn);
  }

  function mountPanel() {
    mountTopBarShortcut();

    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host || document.getElementById('narramem-launcher-panel')) return;

    const box = document.createElement('div');
    box.id = 'narramem-launcher-panel';
    box.className = 'inline-drawer';
    box.setAttribute('data-narramem-isolated', '1');
    box.innerHTML = `
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>叙忆 (Narramem) 引擎</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div class="inline-drawer-content" style="padding:8px 4px;display:flex;flex-direction:column;gap:8px;">
        <div id="nm-status-line" style="font-size:12px;opacity:0.85;">正在连接叙忆后端插件…</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button id="nm-enter-here" class="menu_button" type="button">进入叙忆界面</button>
          <button id="nm-open-parallel" class="menu_button" type="button">新标签打开叙忆</button>
          <button id="nm-enable-takeover" class="menu_button" type="button">开启底层接管（需重启）</button>
          <button id="nm-disable-takeover" class="menu_button" type="button">关闭接管并还原原版</button>
        </div>
      </div>
    `;
    host.appendChild(box);

    const statusEl = box.querySelector('#nm-status-line');
    const refresh = async () => {
      try {
        const s = await fetchStatus();
        const t = s.takeover || {};
        const ver = s.plugin?.version || '0.1.0';
        statusEl.textContent = `状态：${t.enabled ? '已启用底层接管' : '未启用接管（平行模式可用）'} ｜ 完整性：${t.integrity || 'unknown'} ｜ v${ver}`;
      } catch {
        statusEl.textContent = '未检测到叙忆 Server Plugin（请确认 config.yaml 已开启 enableServerPlugins: true 并重启酒馆）。';
      }
    };

    box.querySelector('#nm-enter-here')?.addEventListener('click', () => {
      window.location.href = PARALLEL_APP_URL;
    });
    box.querySelector('#nm-open-parallel')?.addEventListener('click', () => {
      window.open(PARALLEL_APP_URL, '_blank');
    });
    box.querySelector('#nm-enable-takeover')?.addEventListener('click', async () => {
      const r = await callTakeover('enable');
      statusEl.textContent = r.ok
        ? '已设为默认打开叙忆！请重启 SillyTavern 生效（随时可通过 /classic 回到原版）。'
        : `切换失败：${r.message}`;
      setTimeout(refresh, 3200);
    });
    box.querySelector('#nm-disable-takeover')?.addEventListener('click', async () => {
      const r = await callTakeover('disable');
      statusEl.textContent = r.ok
        ? '已还原原版 SillyTavern 启动入口，请重启 SillyTavern 生效。'
        : `还原失败：${r.message}`;
      setTimeout(refresh, 3200);
    });

    refresh();
  }

  const ctx = window.SillyTavern?.getContext?.();
  if (ctx?.eventSource && ctx?.event_types?.APP_READY) {
    ctx.eventSource.on(ctx.event_types.APP_READY, mountPanel);
  }
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(mountPanel, 800);
  } else {
    window.addEventListener('DOMContentLoaded', () => setTimeout(mountPanel, 800));
  }
})();
