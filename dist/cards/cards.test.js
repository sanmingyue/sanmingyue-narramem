import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PURE_BRIDGE_SCRIPT } from './bridge-script.js';
import { buildCardDocument, buildEsmBundleScript, inlineAssetPlaceholders, resolveSafeWorldSubpath, } from './card-doc-builder.js';
import { readPanelStoreSlot, writePanelStoreSlot } from './card-routes.js';
const tmpDirs = [];
async function makeTempDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-m10-'));
    tmpDirs.push(dir);
    return dir;
}
afterEach(async () => {
    while (tmpDirs.length > 0) {
        await fs.rm(tmpDirs.pop(), { recursive: true, force: true });
    }
});
describe('M10 Pure-Blood Sandboxed Card Host & Capability Bridge', () => {
    it('enforces pure-blood bridge (zero legacy MVU/EJS/ST shims)', () => {
        expect(PURE_BRIDGE_SCRIPT).toContain('window.酒馆 = api');
        expect(PURE_BRIDGE_SCRIPT).toContain('window.Narramem = api');
        expect(PURE_BRIDGE_SCRIPT).not.toContain('substitudeMacros');
        expect(PURE_BRIDGE_SCRIPT).not.toContain('triggerSlash');
        expect(PURE_BRIDGE_SCRIPT).not.toContain('TavernHelper');
    });
    it('escapes < to \\u003c in multi-file ESM importmap to prevent <!-- from breaking </script>', () => {
        const script = buildEsmBundleScript({ './index.js': 'const a = "<!-- comment --> </script>"; console.log(a);' }, './index.js');
        expect(script).toContain('\\u003c!-- comment --> \\u003c/script>');
        expect(script).not.toContain('"<!-- comment -->');
    });
    it('builds self-contained card doc with asset inlining, missing-asset GIF fallback, and source line table', async () => {
        const worldDir = await makeTempDir();
        await fs.mkdir(path.join(worldDir, '素材'), { recursive: true });
        await fs.mkdir(path.join(worldDir, '面板脚本'), { recursive: true });
        await fs.writeFile(path.join(worldDir, '素材', 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
        await fs.writeFile(path.join(worldDir, '面板.html'), '<img src="{素材/icon.png}"><img src="{素材/missing.png}">', 'utf8');
        await fs.writeFile(path.join(worldDir, '面板脚本', 'helper.js'), 'export const tag = "<!-- safe -->";', 'utf8');
        await fs.writeFile(path.join(worldDir, '面板脚本', 'index.js'), 'import { tag } from "./helper"; console.log(tag);', 'utf8');
        const built = await buildCardDocument(worldDir, { name: '状态栏', spot: '正文尾', height: 200, htmlFile: '面板.html', jsFile: '面板脚本', cssFile: '' }, 0);
        expect(built.html).toContain('data:image/png;base64,');
        expect(built.html).toContain('data:image/gif;base64,');
        expect(built.html).toContain('window.__行表=[');
        expect(built.html).toContain('"@nm/helper.js"');
        expect(built.html).toContain('\\u003c!-- safe -->');
        // 防路径穿越
        expect(resolveSafeWorldSubpath(worldDir, '../secret.txt')).toBeNull();
        const safeInline = await inlineAssetPlaceholders(worldDir, '{素材/../../etc/passwd}');
        expect(safeInline).toContain('data:image/gif;base64,');
    });
    it('isolates concurrent 卡存.json writes across multiple panels without lost updates', async () => {
        const saveDir = await makeTempDir();
        await Promise.all([
            writePanelStoreSlot(saveDir, '状态栏', { collapsed: true, tab: 'vars' }),
            writePanelStoreSlot(saveDir, '悬浮球', { x: 120, y: 240 }),
        ]);
        expect(await readPanelStoreSlot(saveDir, '状态栏')).toEqual({ collapsed: true, tab: 'vars' });
        expect(await readPanelStoreSlot(saveDir, '悬浮球')).toEqual({ x: 120, y: 240 });
    });
});
//# sourceMappingURL=cards.test.js.map