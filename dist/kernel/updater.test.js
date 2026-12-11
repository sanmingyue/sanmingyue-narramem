import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPluginUpdate, checkForUpdates, readInstalledVersion, resetUpdateCache, } from './updater.js';
const execFileAsync = promisify(execFile);
const tmpDirs = [];
afterEach(async () => {
    resetUpdateCache();
    while (tmpDirs.length > 0) {
        await fs.rm(tmpDirs.pop(), { recursive: true, force: true });
    }
});
describe('In-App Update Checker & Atomic In-Place Updater', () => {
    it('detects new commit cleanly and skips update when commits match', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-upd-check-'));
        tmpDirs.push(dir);
        await fs.writeFile(path.join(dir, 'version.json'), JSON.stringify({
            version: '0.1.0',
            commit: 'aaaaaaa1111111',
            commitShort: 'aaaaaaa',
            message: 'old',
            builtAt: '2026-12-09T00:00:00Z',
            repo: 'sanmingyue/sanmingyue-narramem',
            branch: 'dist-plugin',
        }));
        const mockFetchNew = (async () => new Response(JSON.stringify({
            version: '0.1.0',
            commit: 'bbbbbbb2222222',
            commitShort: 'bbbbbbb',
            message: 'feat: shiny update',
            builtAt: '2026-12-10T00:00:00Z',
        }), { status: 200 }));
        const r1 = await checkForUpdates(dir, { force: true, fetchImpl: mockFetchNew });
        expect(r1.ok).toBe(true);
        expect(r1.hasUpdate).toBe(true);
        expect(r1.latestCommitShort).toBe('bbbbbbb');
        expect(r1.latestMessage).toBe('feat: shiny update');
        const mockFetchSame = (async () => new Response(JSON.stringify({
            version: '0.1.0',
            commit: 'aaaaaaa1111111',
            commitShort: 'aaaaaaa',
            message: 'old',
            builtAt: '2026-12-09T00:00:00Z',
        }), { status: 200 }));
        const r2 = await checkForUpdates(dir, { force: true, fetchImpl: mockFetchSame });
        expect(r2.ok).toBe(true);
        expect(r2.hasUpdate).toBe(false);
    });
    it('applies tar.gz prebuilt update in-place, syncs st-launcher, and never touches user saves or server-main.js', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-upd-apply-'));
        tmpDirs.push(root);
        // 1. 构造模拟 ST 环境 + 旧版插件 + 用户存档
        const stRoot = path.join(root, 'st');
        const pluginRoot = path.join(stRoot, 'plugins', 'narramem');
        const userSaveFile = path.join(stRoot, 'data', 'default-user', 'narramem', 'saves', 'demo', 'scene.md');
        const serverMainFile = path.join(stRoot, 'src', 'server-main.js');
        await fs.mkdir(path.join(pluginRoot, 'dist'), { recursive: true });
        await fs.mkdir(path.dirname(userSaveFile), { recursive: true });
        await fs.mkdir(path.dirname(serverMainFile), { recursive: true });
        await fs.writeFile(serverMainFile, '// original server-main.js untouched', 'utf8');
        await fs.writeFile(userSaveFile, '用户珍贵存档内容', 'utf8');
        await fs.writeFile(path.join(pluginRoot, 'dist', 'index.js'), '// v1', 'utf8');
        await fs.writeFile(path.join(pluginRoot, 'version.json'), JSON.stringify({ version: '0.1.0', commit: '1111111', commitShort: '1111111', message: 'v1' }));
        // 2. 构造新版 tar.gz 预编译成品包
        const bundleStage = path.join(root, 'bundle-src', 'sanmingyue-narramem-dist-plugin');
        await fs.mkdir(path.join(bundleStage, 'dist'), { recursive: true });
        await fs.mkdir(path.join(bundleStage, 'st-launcher'), { recursive: true });
        await fs.writeFile(path.join(bundleStage, 'dist', 'index.js'), '// v2 updated!', 'utf8');
        await fs.writeFile(path.join(bundleStage, 'st-launcher', 'index.js'), '// launcher v2', 'utf8');
        await fs.writeFile(path.join(bundleStage, 'version.json'), JSON.stringify({ version: '0.1.0', commit: '2222222', commitShort: '2222222', message: 'v2 release' }));
        const tarFile = path.join(root, 'dist-plugin.tar.gz');
        await execFileAsync('tar', ['-czf', tarFile, '-C', path.join(root, 'bundle-src'), 'sanmingyue-narramem-dist-plugin']);
        const tarBuf = await fs.readFile(tarFile);
        const mockFetchArchive = (async () => new Response(tarBuf, { status: 200 }));
        const applied = await applyPluginUpdate(pluginRoot, stRoot, {
            fetchImpl: mockFetchArchive,
            archiveUrlOverride: 'https://mock.local/dist-plugin.tar.gz',
        });
        expect(applied.ok).toBe(true);
        expect(applied.method).toBe('archive');
        expect(applied.previousCommitShort).toBe('1111111');
        expect(applied.newCommitShort).toBe('2222222');
        expect(applied.launcherSynced).toBe(true);
        // 核对插件与前端启动器已更新，且用户存档与 server-main.js 丝毫未动
        expect(await fs.readFile(path.join(pluginRoot, 'dist', 'index.js'), 'utf8')).toBe('// v2 updated!');
        expect(await fs.readFile(path.join(stRoot, 'public', 'scripts', 'extensions', 'third-party', 'narramem-launcher', 'index.js'), 'utf8')).toBe('// launcher v2');
        expect(await fs.readFile(userSaveFile, 'utf8')).toBe('用户珍贵存档内容');
        expect(await fs.readFile(serverMainFile, 'utf8')).toBe('// original server-main.js untouched');
        expect((await readInstalledVersion(pluginRoot)).commitShort).toBe('2222222');
    });
});
//# sourceMappingURL=updater.test.js.map