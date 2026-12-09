// 叙忆 (Narramem) 原生 SillyTavern 轻量启动扩展（全闭包隔离，不与其他第三方扩展冲突）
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
    btn.title = '切换到 叙忆 (Narramem) 界面';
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

    const btnStyle =
      'display:inline-flex!important;align-items:center!important;justify-content:center!important;' +
      'width:100%!important;min-width:0!important;margin:0!important;padding:8px 10px!important;' +
      'white-space:nowrap!important;writing-mode:horizontal-tb!important;line-height:1.3!important;' +
      'font-size:12.5px!important;border-radius:8px!important;box-sizing:border-box!important;';

    const primaryBtnStyle =
      btnStyle + 'background:rgba(215,161,83,0.22)!important;border-color:rgba(215,161,83,0.65)!important;color:#f3d299!important;font-weight:600!important;';

    const box = document.createElement('div');
    box.id = 'narramem-launcher-panel';
    box.className = 'inline-drawer';
    box.setAttribute('data-narramem-isolated', '1');
    box.innerHTML = `
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>叙忆 · Narramem</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div class="inline-drawer-content" style="padding:10px 6px 8px;display:flex;flex-direction:column;gap:10px;box-sizing:border-box;">
        <div id="nm-status-line" style="font-size:12px;line-height:1.5;opacity:0.88;padding:6px 10px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);">
          正在检测叙忆后端插件…
        </div>
        <div id="nm-install-hint" style="display:none;font-size:12px;line-height:1.6;padding:8px 10px;border-radius:8px;background:rgba(215,161,83,0.1);border:1px solid rgba(215,161,83,0.35);">
          <div style="font-weight:600;color:#f3d299;margin-bottom:4px;">还需要一步：安装后端引擎插件并重启酒馆</div>
          <div style="opacity:0.88;">SillyTavern 内置的 Git 扩展安装器仅会安装前端入口；请在酒馆外运行安装脚本装好后端插件后<b>重启酒馆</b>即可使用：</div>
          <pre style="margin:6px 0 0;padding:6px 8px;border-radius:6px;background:rgba(0,0,0,0.35);font-size:11px;overflow-x:auto;white-space:pre-wrap;word-break:break-all;">pnpm install && pnpm build:all && node scripts/install.mjs --st-dir "你的SillyTavern路径"</pre>
        </div>
        <div id="nm-actions-grid" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;width:100%;box-sizing:border-box;">
          <button id="nm-enter-here" class="menu_button" type="button" style="${primaryBtnStyle}">进入叙忆界面</button>
          <button id="nm-open-parallel" class="menu_button" type="button" style="${btnStyle}">新标签打开</button>
          <button id="nm-enable-takeover" class="menu_button" type="button" style="${btnStyle}">设为默认入口</button>
          <button id="nm-disable-takeover" class="menu_button" type="button" style="${btnStyle}">还原原版入口</button>
        </div>
      </div>
    `;
    host.appendChild(box);

    const statusEl = box.querySelector('#nm-status-line');
    const hintEl = box.querySelector('#nm-install-hint');
    const gridEl = box.querySelector('#nm-actions-grid');

    const refresh = async () => {
      try {
        const s = await fetchStatus();
        const t = s.takeover || {};
        const ver = s.plugin?.version || '0.1.0';
        hintEl.style.display = 'none';
        gridEl.style.display = 'grid';
        statusEl.textContent = t.enabled
          ? `已启用默认入口（随时可通过 /classic 回到原版） · v${ver}`
          : `后端引擎已就绪（当前保持原版首页） · v${ver}`;
      } catch {
        statusEl.textContent = '前端启动器已加载，但未检测到后端 Server Plugin。';
        hintEl.style.display = 'block';
        gridEl.style.display = 'none';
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
        ? '已设为默认打开叙忆，请立即重启 SillyTavern 生效（随时可通过 /classic 回到原版）。'
        : `切换失败：${r.message}`;
      setTimeout(refresh, 3500);
    });
    box.querySelector('#nm-disable-takeover')?.addEventListener('click', async () => {
      const r = await callTakeover('disable');
      statusEl.textContent = r.ok
        ? '已还原原版 SillyTavern 启动入口，请重启 SillyTavern 生效。'
        : `还原失败：${r.message}`;
      setTimeout(refresh, 3500);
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
