import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addOrImportCustomRegex, collectManagedRegexScripts, createOrImportUserScripts, deleteCustomRegex, deleteUserScript, extractLegacyPresetHelperScripts, readUserScripts, setRegexOverride, updateUserScript, } from './extensions-store.js';
import { runOutboundMessageScripts } from './outbound-script-runner.js';
const tempDirs = [];
async function makeTempDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-ext-'));
    tempDirs.push(dir);
    return dir;
}
afterEach(async () => {
    while (tempDirs.length > 0) {
        const d = tempDirs.pop();
        await fs.rm(d, { recursive: true, force: true });
    }
});
describe('Extensions Store (ST Regex Inheritance + Non-Destructive Overrides + Narramem User Scripts)', () => {
    it('merges ST global, Narramem custom, and preset regex scripts with non-destructive overrides', async () => {
        const base = await makeTempDir();
        const stUserRoot = path.join(base, 'st-user');
        const nmRoot = path.join(base, 'narramem');
        await fs.mkdir(stUserRoot, { recursive: true });
        await fs.mkdir(nmRoot, { recursive: true });
        const origSettings = JSON.stringify({
            extension_settings: {
                regex: [
                    {
                        id: 'st-g-1',
                        scriptName: '全局思维链折叠',
                        findRegex: '/<thinking>([\\s\\S]*?)<\\/thinking>/g',
                        replaceString: '<details><summary>思考</summary>$1</details>',
                        placement: [2],
                        markdownOnly: true,
                        promptOnly: false,
                        disabled: false,
                    },
                ],
            },
        });
        await fs.writeFile(path.join(stUserRoot, 'settings.json'), origSettings, 'utf8');
        const added = await addOrImportCustomRegex(nmRoot, {
            scriptName: '自建选项美化',
            findRegex: '/\\[选项\\](.+)/g',
            replaceString: '<button>$1</button>',
            placement: [2],
            markdownOnly: true,
        });
        expect(added.added).toHaveLength(1);
        // 停用 ST 全局正则，但原 settings.json 纹丝不动
        await setRegexOverride(nmRoot, 'st-global', 'st-g-1', false);
        expect(await fs.readFile(path.join(stUserRoot, 'settings.json'), 'utf8')).toBe(origSettings);
        const preset = {
            extensions: {
                regex_scripts: [
                    {
                        id: 'pre-1',
                        scriptName: '预设剧场美化',
                        findRegex: '/<theater>([\\s\\S]*?)<\\/theater>/g',
                        replaceString: '<div class="theater">$1</div>',
                        placement: [2],
                        markdownOnly: true,
                        disabled: false,
                    },
                ],
            },
        };
        const merged = await collectManagedRegexScripts({
            userRoot: nmRoot,
            userDirs: { root: stUserRoot },
            preset: preset,
            presetName: '测试预设',
        });
        expect(merged.map((x) => x.source)).toEqual(['st-global', 'narramem-user', 'st-preset']);
        expect(merged[0].effectiveEnabled).toBe(false);
        expect(merged[0].isOverridden).toBe(true);
        expect(merged[1].effectiveEnabled).toBe(true);
        expect(merged[2].effectiveEnabled).toBe(true);
        expect(await deleteCustomRegex(nmRoot, added.added[0].id)).toBe(true);
    });
    it('supports CRUD for Narramem user scripts across render-latest and pre-send hooks', async () => {
        const nmRoot = await makeTempDir();
        const res = await createOrImportUserScripts(nmRoot, [
            {
                name: '最新楼快捷按钮',
                description: '渲染快捷按钮',
                hook: 'render-latest',
                code: 'console.log(window.Narramem.turn);',
            },
            {
                name: '场外缩写展开',
                hook: 'pre-send',
                code: 'function transform(t){ return t; }',
            },
        ]);
        expect(res.added).toHaveLength(2);
        const updated = await updateUserScript(nmRoot, res.added[0].id, { enabled: false });
        expect(updated?.enabled).toBe(false);
        const list = await readUserScripts(nmRoot);
        expect(list).toHaveLength(2);
        expect(list[0].enabled).toBe(false);
        expect(list[1].hook).toBe('pre-send');
        expect(await deleteUserScript(nmRoot, res.added[0].id)).toBe(true);
        expect((await readUserScripts(nmRoot)).length).toBe(1);
    });
    it('runs outbound-messages scripts inside isolated node:vm sandbox with NoAss, stop, timeout and safety fallback', () => {
        const baseCtx = {
            messages: [
                { role: 'system', content: '世界观设定' },
                { role: 'user', content: '第一轮' },
                { role: 'assistant', content: '回复一' },
                { role: 'user', content: '第二轮' },
            ],
            model: 'claude-sonnet',
            presetName: '自定义预设',
            user: '沈渡',
            char: '林晚',
            tier: 1,
            vars: { 好感: 25 },
            sampling: { temperature: 0.9 },
        };
        const out = runOutboundMessageScripts([
            {
                id: 'sc_noass',
                name: '自定义 NoAss',
                description: '',
                enabled: true,
                hook: 'outbound-messages',
                updatedAt: new Date().toISOString(),
                code: `
            function transform(ctx) {
              // 确认沙箱内无 process / require
              if (typeof process !== 'undefined' || typeof require !== 'undefined') {
                throw new Error('sandbox escaped');
              }
              const joined = ctx.messages.map(m => '[' + m.role + '] ' + m.content).join('\\n---\\n');
              return {
                messages: [{ role: 'user', content: joined + '\\n(好感=' + ctx.vars['好感'] + ')' }],
                stop: ['</content>'],
              };
            }
          `,
            },
            {
                id: 'sc_bad',
                name: '返回非法结构脚本',
                description: '',
                enabled: true,
                hook: 'outbound-messages',
                updatedAt: new Date().toISOString(),
                code: `function transform() { return 'not-an-array'; }`,
            },
            {
                id: 'sc_loop',
                name: '死循环超时脚本',
                description: '',
                enabled: true,
                hook: 'outbound-messages',
                updatedAt: new Date().toISOString(),
                code: `function transform() { while (true) {} }`,
            },
        ], baseCtx, 50);
        expect(out.appliedScripts).toEqual(['自定义 NoAss']);
        expect(out.messages).toHaveLength(1);
        expect(out.messages[0].role).toBe('user');
        expect(out.messages[0].content).toContain('[assistant] 回复一');
        expect(out.messages[0].content).toContain('(好感=25)');
        expect(out.stop).toEqual(['</content>']);
        expect(out.errors).toHaveLength(2);
        expect(out.errors[0].name).toBe('返回非法结构脚本');
        expect(out.errors[1].name).toBe('死循环超时脚本');
        const legacy = extractLegacyPresetHelperScripts({
            extensions: {
                tavern_helper: {
                    scripts: [
                        { name: '旧NoAss脚本', enabled: true },
                        { name: '旧按钮脚本', enabled: false },
                    ],
                },
            },
        });
        expect(legacy).toEqual([
            { name: '旧NoAss脚本', enabled: true },
            { name: '旧按钮脚本', enabled: false },
        ]);
    });
});
//# sourceMappingURL=extensions-store.test.js.map