import fs from 'node:fs/promises';
import path from 'node:path';
import type { PanelDecl } from '@narramem/vars-core';
import { exists, readTextSafe } from '../kernel/storage-adapter.js';
import { PURE_BRIDGE_SCRIPT } from './bridge-script.js';

export const CARD_FILE_MAX_BYTES = 400_000;
export const INLINE_ASSET_SINGLE_MAX = 2 * 1024 * 1024;
export const INLINE_ASSET_TOTAL_MAX = 4 * 1024 * 1024;
const TRANSPARENT_1X1_GIF =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const LINE_TABLE_SENTINEL = '"__NARRAMEM_LINE_TABLE__"';

const CARD_BASE_CSS = `html,body{margin:0;padding:0;background:transparent;color:#e8e4de;font:13px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;-webkit-text-size-adjust:100%;}*{box-sizing:border-box;}`;

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.json': 'application/json',
};

export function guessMime(filePath: string): string {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

export function resolveSafeWorldSubpath(worldDir: string, relPath: string): string | null {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || path.isAbsolute(clean)) return null;
  const full = path.resolve(worldDir, clean);
  const root = path.resolve(worldDir);
  if (!full.startsWith(root + path.sep) && full !== root) return null;
  return full;
}

/**
 * 扫描面板源码中的 `{素材/xxx.png}` 占位符并静态内联为 data URI：
 * - 单图上限 2MB、单文档总计上限 4MB；
 * - 缺图或越界统一替换为 1×1 透明 GIF，确保不报裂图错。
 */
export async function inlineAssetPlaceholders(worldDir: string, text: string): Promise<string> {
  const matches = [...String(text || '').matchAll(/\{素材\/([^{}\r\n]+)\}/g)];
  if (matches.length === 0) return text;

  let totalBytes = 0;
  const cache = new Map<string, string>();

  for (const m of matches) {
    const rawRel = m[1]!.trim();
    if (cache.has(rawRel)) continue;

    const full = resolveSafeWorldSubpath(worldDir, path.join('素材', rawRel));
    if (!full || !(await exists(full))) {
      cache.set(rawRel, TRANSPARENT_1X1_GIF);
      continue;
    }

    const buf = await fs.readFile(full);
    if (buf.length > INLINE_ASSET_SINGLE_MAX || totalBytes + buf.length > INLINE_ASSET_TOTAL_MAX) {
      cache.set(rawRel, TRANSPARENT_1X1_GIF);
      continue;
    }
    totalBytes += buf.length;
    cache.set(rawRel, `data:${guessMime(full)};base64,${buf.toString('base64')}`);
  }

  return text.replace(/\{素材\/([^{}\r\n]+)\}/g, (_all, rel) => cache.get(String(rel).trim()) || TRANSPARENT_1X1_GIF);
}

/**
 * 将相对导入路径（如 `./foo.js`、`../bar`）归一化为 bare specifier `@nm/<rel>`，
 * 避免 `<iframe sandbox="allow-scripts" srcdoc>` 下 `about:srcdoc` 非层级 base URL 拒绝 `./` 相对模块解析。
 */
export function rewriteRelativeImports(code: string, currentModulePath: string, knownModules: ReadonlySet<string>): string {
  const curDir = path.posix.dirname(currentModulePath);
  const resolveTarget = (spec: string): string => {
    if (!spec.startsWith('./') && !spec.startsWith('../')) return spec;
    const joined = path.posix.normalize(path.posix.join(curDir, spec));
    if (knownModules.has(joined)) return `@nm/${joined}`;
    if (knownModules.has(`${joined}.js`)) return `@nm/${joined}.js`;
    return spec;
  };

  return code
    .replace(/(\bfrom\s*['"])(\.[^'"]+)(['"])/g, (_m, a, spec, c) => `${a}${resolveTarget(spec)}${c}`)
    .replace(/(\bimport\s*\(\s*['"])(\.[^'"]+)(['"]\s*\))/g, (_m, a, spec, c) => `${a}${resolveTarget(spec)}${c}`);
}

/**
 * 构建多文件 ESM Blob importmap 脚本块：
 * 关键铁律：将 JSON 中的 `<` 全部转义为 `\u003c`，彻底杜绝源码内 `<!--` 或 `</script>` 触发 HTML 13.2.5.4 截断！
 */
export function buildEsmBundleScript(modules: Record<string, string>, entryName: string): string {
  const escapedMap = JSON.stringify(modules).replace(/</g, '\\u003c');
  const escapedEntry = JSON.stringify(entryName).replace(/</g, '\\u003c');

  return [
    '<script>',
    '(() => {',
    `  const src = ${escapedMap};`,
    '  const imports = {};',
    '  window.__模块名 = {};',
    '  for (const [name, code] of Object.entries(src)) {',
    '    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));',
    '    imports[name] = url;',
    '    window.__模块名[url] = name;',
    '  }',
    '  const m = document.createElement("script");',
    '  m.type = "importmap";',
    '  m.textContent = JSON.stringify({ imports });',
    '  document.head.appendChild(m);',
    '})();',
    '</script>',
    `<script type="module">import ${escapedEntry};</script>`,
  ].join('\n');
}

async function readPanelScriptBundle(
  worldDir: string,
  scriptSpec: string,
): Promise<{ singleCode: string; modules: Record<string, string> | null; entryName: string }> {
  const full = resolveSafeWorldSubpath(worldDir, scriptSpec);
  if (!full || !(await exists(full))) {
    return { singleCode: '', modules: null, entryName: '' };
  }
  const stat = await fs.stat(full);
  if (stat.isFile()) {
    const code = (await readTextSafe(full)).slice(0, CARD_FILE_MAX_BYTES);
    return { singleCode: await inlineAssetPlaceholders(worldDir, code), modules: null, entryName: '' };
  }

  // 目录多文件 ESM 模式：递归收集全部 .js / .mjs 文件并构建 Blob importmap
  const rawMap = new Map<string, string>();
  async function walk(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(p);
      } else if (e.isFile() && (e.name.endsWith('.js') || e.name.endsWith('.mjs'))) {
        const rel = path.relative(full!, p).replace(/\\/g, '/');
        const content = (await readTextSafe(p)).slice(0, CARD_FILE_MAX_BYTES);
        rawMap.set(rel, await inlineAssetPlaceholders(worldDir, content));
      }
    }
  }
  await walk(full);

  const known = new Set(rawMap.keys());
  const entryRel = known.has('index.js')
    ? 'index.js'
    : known.has('main.js')
      ? 'main.js'
      : [...known].sort()[0] || '';
  if (!entryRel) return { singleCode: '', modules: null, entryName: '' };

  const modules: Record<string, string> = {};
  for (const [rel, code] of rawMap.entries()) {
    modules[`@nm/${rel}`] = rewriteRelativeImports(code, rel, known);
  }
  return { singleCode: '', modules, entryName: `@nm/${entryRel}` };
}

export interface BuiltCardDoc {
  html: string;
  panelName: string;
  spot: string;
  index: number;
}

/**
 * 1:1 移植服务端单文档装配器（`card_doc`）：
 * 拼接基础样式 + 卡样式 + `__行表` 报错行号反查 + 纯血 `bridge.js` + `{素材}` 内联 + 单文件或目录 ESM 脚本。
 */
export async function buildCardDocument(
  worldDir: string,
  panel: PanelDecl,
  index: number,
): Promise<BuiltCardDoc> {
  const htmlPath = panel.htmlFile ? resolveSafeWorldSubpath(worldDir, panel.htmlFile) : null;
  const cssPath = panel.cssFile ? resolveSafeWorldSubpath(worldDir, panel.cssFile) : null;

  const rawHtml = htmlPath && (await exists(htmlPath)) ? (await readTextSafe(htmlPath)).slice(0, CARD_FILE_MAX_BYTES) : '';
  const rawCss = cssPath && (await exists(cssPath)) ? (await readTextSafe(cssPath)).slice(0, CARD_FILE_MAX_BYTES) : '';

  const htmlBody = await inlineAssetPlaceholders(worldDir, rawHtml);
  const cssText = await inlineAssetPlaceholders(worldDir, rawCss);
  const scriptBundle = panel.jsFile ? await readPanelScriptBundle(worldDir, panel.jsFile) : { singleCode: '', modules: null, entryName: '' };

  const blockMeta = JSON.stringify({
    第: index,
    名: panel.name || `面板_${index}`,
    位置: panel.spot || '正文尾',
  }).replace(/</g, '\\u003c');

  const parts: Array<[string, string]> = [
    ['<!doctype html><html data-theme="ink"><head><meta charset="utf-8"><meta name="color-scheme" content="dark light">', ''],
    [`<style>${CARD_BASE_CSS}</style>`, ''],
    ...(cssText ? [[`<style>${cssText.replace(/<\/style>/gi, '<\\/style>')}</style>`, panel.cssFile || '样式.css'] as [string, string]] : []),
    [`<script>window.__行表=${LINE_TABLE_SENTINEL};window.__块=${blockMeta};</script>`, ''],
    [`<script>${PURE_BRIDGE_SCRIPT.replace(/<\/script>/gi, '<\\/script>')}</script>`, ''],
    ['</head><body>', ''],
    ...(htmlBody ? [[htmlBody, panel.htmlFile || '界面.html'] as [string, string]] : []),
  ];

  if (scriptBundle.modules && scriptBundle.entryName) {
    parts.push([buildEsmBundleScript(scriptBundle.modules, scriptBundle.entryName), '']);
  } else if (scriptBundle.singleCode) {
    const safeSingle = scriptBundle.singleCode.replace(/<\/script>/gi, '<\\/script>');
    parts.push([`<script type="module">\n${safeSingle}\n</script>`, panel.jsFile || '脚本.js']);
  }
  parts.push(['</body></html>', '']);

  // 生成精确 __行表（报错反查文件与行号）
  const lineTable: Array<{ file: string; from: number; to: number }> = [];
  let curLine = 1;
  const joinedChunks: string[] = [];

  for (const [chunk, label] of parts) {
    const lineCount = chunk.split('\n').length;
    if (label) {
      // `<script type="module">\n` 首行偏移 +1
      const offset = chunk.startsWith('<script type="module">\n') ? 1 : 0;
      lineTable.push({
        file: label,
        from: curLine + offset,
        to: curLine + lineCount - 1,
      });
    }
    joinedChunks.push(chunk);
    curLine += lineCount;
  }

  const assembled = joinedChunks
    .join('\n')
    .replace(LINE_TABLE_SENTINEL, JSON.stringify(lineTable).replace(/</g, '\\u003c'));

  return {
    html: assembled,
    panelName: panel.name || `面板_${index}`,
    spot: panel.spot || '正文尾',
    index,
  };
}
