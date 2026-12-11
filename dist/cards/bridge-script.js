/**
 * M10 纯血沙箱能力桥源码（注入于 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` 内部）。
 *
 * 架构红线（不可妥协）：
 * - 开能力，不开内部：绝不暴露宿主 Cookie、ST 上下文或任何磁盘路径；
 * - 纯血运行时：零 MVU / EJS / 旧酒馆助手垫片，卡片通过 `window.酒馆`（或别名 `window.Narramem`）获取全部能力；
 * - 源码级报错反查：捕获 error / unhandledrejection / securitypolicyviolation，查 `__行表` 与 `__模块名` 上报精准文件与行号。
 */
export const PURE_BRIDGE_SCRIPT = `(() => {
  if (window.酒馆) return;

  let reqSeq = 1;
  const pending = new Map();
  const listeners = new Map();
  const assetCache = new Map();
  let cachedVars = {};
  let cachedMeta = { saveId: '', userRole: '', theme: 'ink' };

  function emitLocal(evt, payload) {
    const set = listeners.get(evt);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(payload); } catch (e) { reportError('监听回调异常(' + evt + ')', e); }
    }
  }

  function callHost(action, data) {
    return new Promise((resolve, reject) => {
      const id = 'nm_' + (reqSeq++);
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error('宿主响应超时: ' + action));
        }
      }, 60000);
      pending.set(id, { resolve, reject, timer });
      window.parent.postMessage({ __narramem: true, kind: 'req', id, action, data: data || {} }, '*');
    });
  }

  function mapSourceLocation(filename, lineno) {
    if (filename && window.__模块名 && window.__模块名[filename]) {
      return { file: window.__模块名[filename], line: lineno || 1 };
    }
    const table = Array.isArray(window.__行表) ? window.__行表 : [];
    const ln = Number(lineno) || 1;
    for (const seg of table) {
      if (ln >= seg.from && ln <= seg.to) {
        return { file: seg.file || '面板', line: ln - seg.from + 1 };
      }
    }
    return { file: filename || 'inline', line: ln };
  }

  function reportError(title, err, filename, lineno) {
    const loc = mapSourceLocation(filename, lineno);
    const msg = (err && err.message) ? err.message : String(err || title || '未知错误');
    window.parent.postMessage({
      __narramem: true,
      kind: 'error',
      title: String(title || '面板脚本错误'),
      message: msg,
      file: loc.file,
      line: loc.line,
    }, '*');
  }

  window.addEventListener('error', (ev) => {
    reportError('脚本错误', ev.error || ev.message, ev.filename, ev.lineno);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    reportError('未捕获 Promise 异常', ev.reason);
  });
  window.addEventListener('securitypolicyviolation', (ev) => {
    reportError('沙箱安全策略拦截', ev.violatedDirective + ' -> ' + (ev.blockedURI || 'inline'));
  });

  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || !msg.__narramem) return;
    if (msg.kind === 'res' && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.data);
      else p.reject(new Error(msg.error || '宿主调用失败'));
      return;
    }
    if (msg.kind === 'event') {
      if (msg.event === 'init') {
        if (msg.payload && msg.payload.vars) cachedVars = msg.payload.vars;
        if (msg.payload && msg.payload.meta) cachedMeta = Object.assign(cachedMeta, msg.payload.meta);
      } else if (msg.event === '变量变了' && msg.payload) {
        cachedVars = msg.payload;
      } else if (msg.event === '主题变了' && msg.payload) {
        cachedMeta.theme = String(msg.payload);
        document.documentElement.setAttribute('data-theme', cachedMeta.theme);
      }
      emitLocal(msg.event, msg.payload);
    }
  });

  // 60ms 防抖量高（严禁发送 0 高度防折叠死循环）
  let heightTimer = null;
  let lastSentHeight = 0;
  function measureAndPostHeight(forceHeight) {
    const send = (h) => {
      const n = Math.ceil(Number(h) || 0);
      if (n <= 0 || n === lastSentHeight) return;
      lastSentHeight = n;
      window.parent.postMessage({ __narramem: true, kind: 'height', height: n }, '*');
    };
    if (forceHeight !== undefined) {
      send(forceHeight);
      return;
    }
    if (heightTimer) clearTimeout(heightTimer);
    heightTimer = setTimeout(() => {
      const h = Math.max(
        document.documentElement ? document.documentElement.scrollHeight : 0,
        document.body ? document.body.scrollHeight : 0,
      );
      send(h);
    }, 60);
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => measureAndPostHeight()) : null;
  window.addEventListener('DOMContentLoaded', () => {
    if (ro && document.body) ro.observe(document.body);
    measureAndPostHeight();
  });

  function on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
    return () => { listeners.get(evt)?.delete(fn); };
  }

  const api = {
    get 这局() { return cachedMeta.saveId; },
    get 我是谁() { return cachedMeta.userRole; },
    get 主题() { return cachedMeta.theme; },
    get 这块() { return window.__块 || { 第: 0, 名: '', 位置: '正文尾' }; },

    变量: {
      读: async (pathStr) => {
        const latest = await callHost('vars:read', { path: pathStr || '' });
        if (!pathStr) cachedVars = latest || {};
        return latest;
      },
      快照: () => structuredClone(cachedVars),
      改: (pathStr, value) => callHost('vars:op', { op: 'set', path: pathStr, value }),
      加: (pathStr, delta) => callHost('vars:op', { op: 'add', path: pathStr, value: delta }),
      增: (pathStr, item) => callHost('vars:op', { op: 'push', path: pathStr, value: item }),
      删: (pathStr, keyOrIdx) => callHost('vars:op', { op: 'del', path: pathStr, value: keyOrIdx }),
      操作: (ops) => callHost('vars:batch', { ops }),
      订阅: (fn) => on('变量变了', fn),
    },

    存: {
      读: () => callHost('store:read'),
      写: (data) => callHost('store:write', { data }),
    },

    发一轮: (text, opts) => callHost('turn:send', { text, narr: opts && opts['旁白'] ? opts['旁白'] : '' }),
    下轮旁白: (text) => callHost('narr:append', { text }),
    正文: {
      读: (n) => callHost('body:read', { count: n || 1 }),
    },
    场景: {
      读: () => callHost('context:scene'),
    },
    角色: {
      读: (name) => callHost('context:chars', { name: name || '' }),
    },
    时间线: {
      读: (n) => callHost('context:timeline', { count: n || 10 }),
    },
    声音: {
      放: (channel, audio) => callHost('audio:play', { channel: channel || 'bgm', audio }),
      停: (channel) => callHost('audio:pause', { channel: channel || 'bgm' }),
      设列表: (channel, list) => callHost('audio:list', { channel: channel || 'bgm', list: list || [] }),
      设置: (channel, settings) => callHost('audio:settings', { channel: channel || 'bgm', settings: settings || {} }),
    },
    按钮: {
      挂: (buttons) => callHost('buttons:set', { buttons: Array.isArray(buttons) ? buttons : [buttons] }),
      删: (name) => callHost('buttons:remove', { name }),
      听: (name, fn) => on('按钮:' + String(name), fn),
    },
    提示: (text, level) => callHost('ui:toast', { text: String(text || ''), level: level || 'info' }),
    问: (prompt, opts) => callHost('ai:ask', { prompt, withWorld: Boolean(opts && opts['带世界观']) }),
    后台: (task, opts) => callHost('ai:bg', {
      task,
      format: opts && opts['格式'],
      withWorld: Boolean(opts && opts['带世界观']),
      withVars: Boolean(opts && opts['带变量']),
    }),
    素材: async (name) => {
      if (assetCache.has(name)) return assetCache.get(name);
      const res = await callHost('asset:fetch', { name });
      const blob = new Blob([res.buffer], { type: res.mime || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      assetCache.set(name, url);
      return url;
    },
    生图: (opts) => callHost('visual:card-draw', opts || {}),
    高度: (h) => measureAndPostHeight(h),
    量高: () => measureAndPostHeight(),
    悬浮: (spec) => window.parent.postMessage({ __narramem: true, kind: 'float', spec }, '*'),
    退出整屏: () => window.parent.postMessage({ __narramem: true, kind: 'exit-fullscreen' }, '*'),
    订阅: on,
  };

  window.酒馆 = api;
  window.Narramem = api;
  window.parent.postMessage({ __narramem: true, kind: 'ready' }, '*');
})();`;
//# sourceMappingURL=bridge-script.js.map