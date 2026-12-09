import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assembleWithStPreset,
  BUILTIN_AGENT_PRESET,
  type NarramemFeedSlots,
  type StPresetJson,
} from '@narramem/prompt-core';

const EXTRA_PRESETS_DIR = process.env.NARRAMEM_TEST_PRESETS_DIR || '';

const SAMPLE_SLOTS: NarramemFeedSlots = {
  worldStaticPrefix: '<世界观>\n江南古镇测试世界观常驻前缀。\n</世界观>',
  personaWithDream: '<用户角色>\n身份：旅人\n</用户角色>',
  recentTurns: [{ userInput: '推开茶馆木门。', assistantBody: '堂内茶香袅袅，炭炉微红。' }],
  dynamicSituationFeed: '<本局>\n<场景>时间：第1天 19:00</场景>\n<变量>银两：88两</变量>\n</本局>',
  currentUserInput: '环顾四周。',
  macros: { user: '旅人', char: '掌柜' },
};

describe('M05 SillyTavern Presets Compatibility Regression', () => {
  it('hijacks and assembles built-in & third-party ST presets cleanly without losing any Narramem slot', () => {
    const presets: Array<{ name: string; json: StPresetJson }> = [
      { name: 'builtin-agent-preset', json: BUILTIN_AGENT_PRESET },
      {
        name: 'synthetic-classic-st-preset',
        json: {
          temperature: 1.0,
          prompts: [
            { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Write vivid narrative for {{char}} and {{user}}.', enabled: true },
            { identifier: 'worldInfoBefore', name: 'WI Before', role: 'system', content: '', marker: true, enabled: true },
            { identifier: 'personaDescription', name: 'Persona', role: 'system', content: '', marker: true, enabled: true },
            { identifier: 'chatHistory', name: 'Chat History', role: 'system', content: '', marker: true, enabled: true },
            { identifier: 'post_note', name: 'Author Note', role: 'system', content: 'Keep pacing natural.', enabled: true },
          ],
          prompt_order: [
            {
              character_id: 100001,
              order: [
                { identifier: 'main', enabled: true },
                { identifier: 'worldInfoBefore', enabled: true },
                { identifier: 'personaDescription', enabled: true },
                { identifier: 'chatHistory', enabled: true },
                { identifier: 'post_note', enabled: true },
              ],
            },
          ],
        },
      },
    ];

    if (EXTRA_PRESETS_DIR && fs.existsSync(EXTRA_PRESETS_DIR)) {
      for (const file of fs.readdirSync(EXTRA_PRESETS_DIR).filter((f) => f.toLowerCase().endsWith('.json'))) {
        const raw = fs.readFileSync(path.join(EXTRA_PRESETS_DIR, file), 'utf8');
        presets.push({ name: file, json: JSON.parse(raw) as StPresetJson });
      }
    }

    for (const item of presets) {
      const res = assembleWithStPreset(item.json, SAMPLE_SLOTS);
      expect(res.messages.length, `${item.name} should produce messages`).toBeGreaterThan(2);
      expect(res.injectedSlots.worldStatic, `${item.name} missing worldStatic`).toBe(true);
      expect(res.injectedSlots.persona, `${item.name} missing persona`).toBe(true);
      expect(res.injectedSlots.history, `${item.name} missing history`).toBe(true);
      expect(res.injectedSlots.dynamicFeed, `${item.name} missing dynamicFeed`).toBe(true);

      const joined = res.messages.map((m) => m.content).join('\n');
      expect(joined, `${item.name} lost dynamic feed`).toContain('银两：88两');
      expect(joined, `${item.name} lost user input`).toContain('环顾四周。');
    }
  });
});
