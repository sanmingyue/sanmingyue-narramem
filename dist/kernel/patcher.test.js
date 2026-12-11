import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { disableAndRestoreTakeover, enableTakeover, SENTINEL_END, SENTINEL_START, verifyTakeover, } from './patcher.js';
import { sha256 } from './storage-adapter.js';
const tempDirs = [];
async function makeFakeSt(eol = '\r\n') {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-st-'));
    tempDirs.push(dir);
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.mkdir(path.join(dir, 'data'), { recursive: true });
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.0' }));
    const serverMain = [
        "import express from 'express';",
        'const app = express();',
        '',
        '// Host index page',
        "app.get('/', cacheBuster.middleware, (request, response) => {",
        "    return response.sendFile('index.html', { root: 'public' });",
        '});',
        '',
    ].join(eol);
    await fs.writeFile(path.join(dir, 'src', 'server-main.js'), serverMain, 'utf8');
    return { stRoot: dir, dataRoot: path.join(dir, 'data'), originalHash: sha256(Buffer.from(serverMain, 'utf8')) };
}
afterEach(async () => {
    while (tempDirs.length) {
        const d = tempDirs.pop();
        await fs.rm(d, { recursive: true, force: true });
    }
});
describe('M01 Single-Pin Patcher & 100% Byte-Exact Restore', () => {
    it('enables takeover preserving CRLF, is idempotent, and restores 100% byte-exact original', async () => {
        const { stRoot, dataRoot, originalHash } = await makeFakeSt('\r\n');
        const target = path.join(stRoot, 'src', 'server-main.js');
        // 1. 启用接管
        const enabled = await enableTakeover(stRoot, dataRoot);
        expect(enabled.ok).toBe(true);
        expect(enabled.alreadyPatched).toBe(false);
        expect(enabled.needsRestart).toBe(true);
        expect(enabled.manifest.originalSha256).toBe(originalHash);
        const patchedText = await fs.readFile(target, 'utf8');
        expect(patchedText).toContain(SENTINEL_START);
        expect(patchedText).toContain(SENTINEL_END);
        expect(patchedText).toContain('try {');
        // 确认未破坏 CRLF
        expect(patchedText.includes('\r\n')).toBe(true);
        // 2. 巡检完整性
        const v1 = await verifyTakeover(stRoot, dataRoot);
        expect(v1.enabled).toBe(true);
        expect(v1.integrity).toBe('patched-intact');
        // 3. 幂等重复启用不重复注入
        const again = await enableTakeover(stRoot, dataRoot);
        expect(again.alreadyPatched).toBe(true);
        const afterAgain = await fs.readFile(target, 'utf8');
        expect(afterAgain.split(SENTINEL_START).length - 1).toBe(1);
        // 4. 关闭并还原 → 100% 字节级一致
        const disabled = await disableAndRestoreTakeover(stRoot, dataRoot);
        expect(disabled.restoreMode).toBe('byte-exact');
        expect(disabled.restoredSha256).toBe(originalHash);
        const restoredBuf = await fs.readFile(target);
        expect(sha256(restoredBuf)).toBe(originalHash);
        const v2 = await verifyTakeover(stRoot, dataRoot);
        expect(v2.enabled).toBe(false);
        expect(v2.hasSentinel).toBe(false);
        expect(v2.integrity).toBe('clean');
    });
    it('safely strips only sentinel block if SillyTavern was upgraded after patching', async () => {
        const { stRoot, dataRoot } = await makeFakeSt('\n');
        const target = path.join(stRoot, 'src', 'server-main.js');
        await enableTakeover(stRoot, dataRoot);
        // 模拟用户执行了 git pull 升级 SillyTavern（server-main.js 新增了一行新特性）
        const upgraded = (await fs.readFile(target, 'utf8')) + '\n// ST 1.20.0 new feature\n';
        await fs.writeFile(target, upgraded, 'utf8');
        const v = await verifyTakeover(stRoot, dataRoot);
        expect(v.integrity).toBe('st-upgraded-with-sentinel');
        const res = await disableAndRestoreTakeover(stRoot, dataRoot);
        expect(res.restoreMode).toBe('sentinel-strip');
        expect(res.warning).toBeTruthy();
        const finalContent = await fs.readFile(target, 'utf8');
        expect(finalContent).not.toContain(SENTINEL_START);
        expect(finalContent).not.toContain(SENTINEL_END);
        // 新版 ST 代码被完好保留，没有被旧备份覆盖
        expect(finalContent).toContain('// ST 1.20.0 new feature');
    });
    it('refuses to touch file when anchor is missing', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-bad-'));
        tempDirs.push(dir);
        await fs.mkdir(path.join(dir, 'src'), { recursive: true });
        const raw = 'console.log("no root route here");\n';
        await fs.writeFile(path.join(dir, 'src', 'server-main.js'), raw, 'utf8');
        await expect(enableTakeover(dir, path.join(dir, 'data'))).rejects.toThrow(/锚点/);
        expect(await fs.readFile(path.join(dir, 'src', 'server-main.js'), 'utf8')).toBe(raw);
    });
});
//# sourceMappingURL=patcher.test.js.map