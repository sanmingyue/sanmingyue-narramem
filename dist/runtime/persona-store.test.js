import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deleteNarramemPersona, formatUserPersonaBlock, listNarramemPersonas, listStNativePersonas, resolveSaveUserPersona, saveNarramemPersona, setDefaultPersonaName, writeSaveUserPersona, } from './persona-store.js';
const tempDirs = [];
async function makeTempDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-persona-'));
    tempDirs.push(dir);
    return dir;
}
afterEach(async () => {
    while (tempDirs.length > 0) {
        const d = tempDirs.pop();
        await fs.rm(d, { recursive: true, force: true });
    }
});
describe('User Persona / Identity Cards Store + ST Native Sync', () => {
    it('supports CRUD, rename, default selection, and narrator/character prompt formatting', async () => {
        const nmRoot = await makeTempDir();
        const p1 = await saveNarramemPersona(nmRoot, {
            name: '沈渡',
            mode: 'character',
            summary: '冷静克制的散修',
            body: '黑衣短发，重诺轻言，不喜废话。',
            setDefault: true,
        });
        expect(p1.isDefault).toBe(true);
        await saveNarramemPersona(nmRoot, {
            name: '命运镜头',
            mode: 'narrator',
            summary: '纯旁白视角',
            body: '不强行入场，只以镜头推动世界运转。',
        });
        const list1 = await listNarramemPersonas(nmRoot);
        expect(list1.defaultRole).toBe('沈渡');
        expect(list1.roles.map((r) => r.name)).toEqual(['沈渡', '命运镜头']);
        // 改名时默认身份卡同步更新
        await saveNarramemPersona(nmRoot, {
            name: '沈长青',
            renameFrom: '沈渡',
            overwrite: true,
            mode: 'character',
            summary: '改名后的散修',
            body: '依然黑衣短发。',
        });
        const list2 = await listNarramemPersonas(nmRoot);
        expect(list2.defaultRole).toBe('沈长青');
        expect(list2.roles.some((r) => r.name === '沈渡')).toBe(false);
        // 切换默认到旁白卡
        await setDefaultPersonaName(nmRoot, '命运镜头');
        expect((await listNarramemPersonas(nmRoot)).defaultRole).toBe('命运镜头');
        // 验证格式化输出 + 自动展开人设正文里的 {{user}} / {{User}}
        const narratorXml = formatUserPersonaBlock({ userRole: '命运镜头', mode: 'narrator', summary: '{{user}}纯旁白视角', body: '{{User}}只观察不入场。', source: 'narramem:命运镜头' }, '喜欢短句');
        expect(narratorXml).toContain('旁白 / 观察者模式');
        expect(narratorXml).toContain('命运镜头只观察不入场。');
        expect(narratorXml).not.toContain('{{user}}');
        expect(narratorXml).not.toContain('{{User}}');
        expect(narratorXml).toContain('<他怎么表达>');
        expect(await deleteNarramemPersona(nmRoot, '命运镜头')).toBe(true);
        expect((await listNarramemPersonas(nmRoot)).defaultRole).toBe('');
    });
    it('reads ST native power_user.personas non-destructively and isolates per-save persona snapshots', async () => {
        const base = await makeTempDir();
        const stUserRoot = path.join(base, 'st-user');
        const nmRoot = path.join(base, 'narramem');
        const saveDir = path.join(nmRoot, 'saves', '测试局_01');
        await fs.mkdir(stUserRoot, { recursive: true });
        await fs.mkdir(saveDir, { recursive: true });
        await fs.writeFile(path.join(saveDir, 'config.md'), '---\nname: 测试局_01\nworld_book: 测试卡\nuser_role: 原名\n---\n', 'utf8');
        const origSettings = JSON.stringify({
            power_user: {
                default_persona: 'hero.png',
                personas: { 'hero.png': '洛尘', 'alt.png': '路人甲' },
                persona_descriptions: {
                    'hero.png': { description: '从原版酒馆同步来的散修主角。' },
                    'alt.png': { description: '备用马甲。' },
                },
            },
        });
        await fs.writeFile(path.join(stUserRoot, 'settings.json'), origSettings, 'utf8');
        const stList = await listStNativePersonas({ root: stUserRoot });
        expect(stList).toHaveLength(2);
        expect(stList[0].name).toBe('洛尘');
        expect(stList[0].isDefault).toBe(true);
        expect(stList[0].description).toBe('从原版酒馆同步来的散修主角。');
        // 从 ST 人设解析（存档尚未写快照时）
        const resolvedFromSt = await resolveSaveUserPersona({
            saveDir,
            userNarramemRoot: nmRoot,
            userDirs: { root: stUserRoot },
            userRole: '洛尘',
            roleSource: 'st:hero.png',
        });
        expect(resolvedFromSt.body).toBe('从原版酒馆同步来的散修主角。');
        // 写入本局独立人设快照，优先级高于外部模板且绝不改动原版 settings.json
        await writeSaveUserPersona(saveDir, {
            userRole: '洛尘（暗线）',
            mode: 'character',
            summary: '本局专属微调',
            body: '左臂有旧伤，隐藏身份潜入茶寮。',
            source: 'st:hero.png',
        });
        const resolvedFromSnap = await resolveSaveUserPersona({
            saveDir,
            userNarramemRoot: nmRoot,
            userDirs: { root: stUserRoot },
            userRole: '洛尘',
            roleSource: 'st:hero.png',
        });
        expect(resolvedFromSnap.userRole).toBe('洛尘（暗线）');
        expect(resolvedFromSnap.body).toContain('左臂有旧伤');
        expect(await fs.readFile(path.join(stUserRoot, 'settings.json'), 'utf8')).toBe(origSettings);
    });
});
//# sourceMappingURL=persona-store.test.js.map