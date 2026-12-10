import { describe, expect, it } from 'vitest';
import {
  assembleWithStPreset,
  BUILTIN_AGENT_PRESET,
  detectRichHtml,
  extractOaiBody,
  filterKnowingForWriter,
  inspectPresetEntries,
  packOaiPseudoJson,
  pickRelevantMemories,
  REGEX_PLACEMENT,
  runRegexScripts,
  scrubBodyNotes,
  scrubForStorage,
  splitIntroTurns,
  unwrapFencedHtmlBlocks,
  type NarramemFeedSlots,
  type StPresetJson,
} from './index.js';

const DEMO_SLOTS: NarramemFeedSlots = {
  worldStaticPrefix: '<世界观>\n九洲修真界，灵气枯竭。\n</世界观>',
  personaWithDream: '<用户角色>\n身份：散修洛尘\n<他怎么表达>说话简短，很少解释</他怎么表达>\n</用户角色>',
  recentTurns: [
    { userInput: '推开竹门。', assistantBody: '林晚抬头看了你一眼。' },
    { userInput: '把灵石放在桌上。', assistantBody: '她指尖轻敲桌面。' },
  ],
  dynamicSituationFeed: '<本局>\n<场景>时间：第3天 21:00｜地点：竹屋</场景>\n<变量>灵石：100枚</变量>\n</本局>',
  currentUserInput: '问她昨晚去了哪儿。',
  macros: { user: '洛尘', char: '林晚' },
};

describe('M05 @narramem/prompt-core (Dual-Mode & ST Preset Hijacker)', () => {
  it('packs OAI pseudo-JSON with pure ASCII skeleton, open tail, and byte-identical stable prefix', () => {
    const intro = splitIntroTurns('|门徒|准备好了吗？|阿撒托斯|开始吧。');
    expect(intro).toHaveLength(2);

    const turn1 = packOaiPseudoJson(
      [
        { role: 'system', content: 'HEAD_CONST\n' + DEMO_SLOTS.worldStaticPrefix },
        ...intro,
        { role: 'user', content: '第1轮输入' },
      ],
      'writer',
    );
    const turn2 = packOaiPseudoJson(
      [
        { role: 'system', content: 'HEAD_CONST\n' + DEMO_SLOTS.worldStaticPrefix },
        ...intro,
        { role: 'user', content: '第2轮输入' },
      ],
      'writer',
    );

    // 稳定前缀（前 3 条消息）必须字节级完全相同以命中 Prefix Cache
    expect(turn1[0]).toEqual(turn2[0]);
    expect(turn1[1]).toEqual(turn2[1]);
    expect(turn1[2]).toEqual(turn2[2]);
    // 末条必须断在纯 ASCII 未闭合字段
    expect(turn1[turn1.length - 1]?.content.endsWith('{"role":"azathoth","plan":"')).toBe(true);

    const scribePacked = packOaiPseudoJson([{ role: 'user', content: '记账' }], 'scribe');
    expect(scribePacked[scribePacked.length - 1]?.content.endsWith('{"role":"scribe","plan":"')).toBe(true);
  });

  it('extracts complete turn_body, salvages half-truncated JSON, and scrubs thinking/comments', () => {
    const ok = extractOaiBody('', [
      { function: { name: 'turn_body', arguments: JSON.stringify({ content: '完整正文。' }) } },
    ]);
    expect(ok).toEqual({ body: '完整正文。', truncated: false, source: 'turn_body' });

    const half = extractOaiBody('', [
      { function: { name: 'turn_body', arguments: '{"content":"第一段\\n她说：\\"别走' } },
    ]);
    expect(half.source).toBe('salvaged');
    expect(half.truncated).toBe(true);
    expect(half.body).toBe('第一段\n她说："别走');

    expect(scrubBodyNotes('<thinking>规划中</thinking>\n正文<!--注-->内容\n<thought>被截断了')).toBe('正文内容');
    // 兼容 ST 预设 Assistant Prefill "<content>" 续写 + 尾部 </content> + <details>小总结</details>
    expect(
      scrubBodyNotes(
        '她盯着那枚铜牌看了许久。\n</content>\n<details><summary>小总结</summary>林晚认出铜牌。</details>',
      ),
    ).toBe('她盯着那枚铜牌看了许久。');
    expect(
      scrubBodyNotes(
        '<content>\n雨夜灯火微弱。\n</content>\n<details><summary>回顾</summary>要点</details>',
      ),
    ).toBe('雨夜灯火微弱。');
  });

  it('picks relevant memories by bigram overlap + recent 2 and filters >40-row knowing table', () => {
    const items = [
      { id: 'T001', summary: '在茶馆遇见神秘剑客', detail: '神秘剑客留下半块玉佩。' },
      { id: 'T002', summary: '去集市买干粮', detail: '买了十斤灵米。' },
      { id: 'T003', summary: '夜探藏书阁', detail: '偷看禁术残卷。' },
      { id: 'T004', summary: '回竹屋休息', detail: '雨声滴答。' },
      { id: 'T005', summary: '清晨练剑', detail: '剑气惊飞麻雀。' },
    ];
    const picked = pickRelevantMemories(items, '拿出那半块玉佩问神秘剑客的事', 2, 5);
    expect(picked.map((x) => x.id)).toEqual(['T001', 'T004', 'T005']);

    const rows = Array.from({ length: 45 }, (_, i) =>
      i === 10 ? '| 林晚 | 玉佩来历 | 亲眼看到 | 确定 |' : `| 路人${i} | 无关杂事${i} | 听说 | 模糊 |`,
    );
    const md = `## 知道\n| 谁 | 知道什么 | 怎么知道 | 把握 |\n|---|---|---|---|\n${rows.join('\n')}`;
    const filtered = filterKnowingForWriter(md, ['林晚'], '问玉佩', 40);
    expect(filtered).toContain('玉佩来历');
    expect(filtered).not.toContain('无关杂事30');
  });

  it('hijacks ST preset slots, preserves in-chat depths (@D2 / @D9999), expands macros, and mutes conflicts non-destructively', () => {
    const preset: StPresetJson = {
      temperature: 0.85,
      top_p: 0.92,
      openai_max_tokens: 4096,
      prompts: [
        { identifier: 'main', name: '玩家破限头', role: 'system', content: '你是{{char}}的叙事者，尊重{{user}}选择。', enabled: true },
        { identifier: 'worldInfoBefore', marker: true },
        { identifier: 'personaDescription', marker: true },
        { identifier: 'chatHistory', marker: true },
        { identifier: 'worldInfoAfter', marker: true },
        { identifier: 'mvu_old', name: '旧MVU指令', role: 'system', content: '请每轮输出 <UpdateVariable> 块', enabled: true },
        { identifier: 'd_top', name: '深度顶', role: 'system', content: '远古记忆锚点', injection_position: 1, injection_depth: 9999, injection_order: 100 },
        { identifier: 'd2', name: '深度2', role: 'system', content: '距尾2条文风提醒({{user}})', injection_position: 1, injection_depth: 2, injection_order: 100 },
        { identifier: 'prefill', name: '预填尾', role: 'assistant', content: '好的，正文如下：', enabled: true },
      ],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: 'main', enabled: true },
            { identifier: 'worldInfoBefore', enabled: true },
            { identifier: 'personaDescription', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'worldInfoAfter', enabled: true },
            { identifier: 'mvu_old', enabled: true },
            { identifier: 'd_top', enabled: true },
            { identifier: 'd2', enabled: true },
            { identifier: 'prefill', enabled: true },
          ],
        },
      ],
    };

    const res = assembleWithStPreset(preset, DEMO_SLOTS, { mutedIdentifiers: ['mvu_old'] });
    expect(res.sampling).toEqual({ temperature: 0.85, top_p: 0.92, max_tokens: 4096 });
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]?.identifier).toBe('mvu_old');
    expect(res.mutedCount).toBe(1);
    expect(res.injectedSlots).toEqual({ worldStatic: true, persona: true, history: true, dynamicFeed: true });

    // 确认基础宏已展开、旧 MVU 已被无损静音、Prefill 仍稳居末尾
    expect(res.messages[0]?.content).toBe('你是林晚的叙事者，尊重洛尘选择。');
    expect(res.messages.some((m) => m.content.includes('<UpdateVariable>'))).toBe(false);
    expect(res.messages[res.messages.length - 1]).toEqual({ role: 'assistant', content: '好的，正文如下：' });

    // 确认 @D9999 落在历史最前，@D2 落在倒数第 2 条历史之前
    const idxTop = res.messages.findIndex((m) => m.content === '远古记忆锚点');
    const idxFirstHistory = res.messages.findIndex((m) => m.content === '推开竹门。');
    const idxD2 = res.messages.findIndex((m) => m.content === '距尾2条文风提醒(洛尘)');
    const idxLastInput = res.messages.findIndex((m) => m.content === '问她昨晚去了哪儿。');
    expect(idxTop).toBeGreaterThan(-1);
    expect(idxTop).toBeLessThan(idxFirstHistory);
    expect(idxD2).toBeGreaterThan(idxFirstHistory);
    expect(idxD2).toBeLessThan(idxLastInput);
  });

  it('stage 5A: runs two-phase macros, locks dynamic feed before current input even when worldInfoAfter is misplaced, auto-mutes 6 conflict types, and produces dry-run segments', () => {
    const trickyPreset: StPresetJson = {
      prompts: [
        {
          identifier: 'init_vars',
          name: '预设开关宏',
          role: 'system',
          content: '{{// 这里注释掉的 <UpdateVariable> 不应误报}}{{setvar::tone::冷峻武侠}}{{trim}}文风：{{getvar::tone}}，时间 {{date}} {{time}}，{{original}}',
          enabled: true,
        },
        { identifier: 'worldInfoBefore', marker: true },
        // 恶意/奇葩第三方预设把 worldInfoAfter 放在 chatHistory 前面！
        { identifier: 'worldInfoAfter', marker: true },
        { identifier: 'personaDescription', marker: true },
        { identifier: 'chatHistory', marker: true },
        {
          identifier: 'bad_status',
          name: '旧状态栏强迫指令',
          role: 'system',
          content: '每次回复末尾必须附带HTML状态栏 <StatusBlock>...</StatusBlock>',
          enabled: true,
        },
        {
          identifier: 'bad_ejs',
          name: '旧EJS片段',
          role: 'system',
          content: '<% if (true) { %>强制输出<% } %>',
          enabled: true,
        },
      ],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: 'init_vars', enabled: true },
            { identifier: 'worldInfoBefore', enabled: true },
            { identifier: 'worldInfoAfter', enabled: true },
            { identifier: 'personaDescription', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'bad_status', enabled: true },
            { identifier: 'bad_ejs', enabled: true },
          ],
        },
      ],
    };

    const res = assembleWithStPreset(trickyPreset, DEMO_SLOTS, {
      now: new Date(2026, 11, 9, 21, 5),
    });

    // 1. 阶段一静态宏已正确计算，注释里的 <UpdateVariable> 未触发误报，悬空 {{original}} 已清理
    expect(res.macroVarsResolved).toEqual({ tone: '冷峻武侠' });
    expect(res.messages[0]?.content).toBe('文风：冷峻武侠，时间 2026-12-09 21:05，');
    expect(res.conflicts.map((c) => c.identifier)).toEqual(['bad_status', 'bad_ejs']);

    // 2. 默认自动预静音冲突项，绝不污染模型输入
    expect(res.autoMutedIdentifiers).toEqual(['bad_status', 'bad_ejs']);
    expect(res.mutedCount).toBe(2);
    expect(res.messages.some((m) => m.content.includes('<StatusBlock>'))).toBe(false);

    // 3. 即使 worldInfoAfter 被放在 chatHistory 前面，动态 <本局> 仍强锁在最新用户输入之前（位于近期历史之后），保护 Prefix Cache！
    const idxHistoryEnd = res.messages.findIndex((m) => m.content === '她指尖轻敲桌面。');
    const idxDynamic = res.messages.findIndex((m) => m.content.includes('<本局>'));
    const idxUserInput = res.messages.findIndex((m) => m.content === '问她昨晚去了哪儿。');
    expect(idxHistoryEnd).toBeGreaterThan(-1);
    expect(idxDynamic).toBeGreaterThan(idxHistoryEnd);
    expect(idxDynamic).toBeLessThan(idxUserInput);

    // 4. Dry-Run 透视 segments 与 messages 一一对应
    expect(res.segments).toHaveLength(res.messages.length);
    expect(res.segments.some((s) => s.source === 'narramem-static')).toBe(true);
    expect(res.segments.some((s) => s.source === 'narramem-dynamic')).toBe(true);

    // 5. 允许玩家显式恢复某条冲突（unmutedIdentifiers）
    const restored = assembleWithStPreset(trickyPreset, DEMO_SLOTS, {
      unmutedIdentifiers: ['bad_status'],
    });
    expect(restored.messages.some((m) => m.content.includes('<StatusBlock>'))).toBe(true);

    // 6. 扩展 scrubBodyNotes 清洗第三方预设杂壳
    expect(
      scrubBodyNotes('<think>内部推理</think>雪落无声。<StatusBlock>HP:100</StatusBlock><UpdateVariable>a=1</UpdateVariable><StatusPlaceHolderImpl/>'),
    ).toBe('雪落无声。');
  });

  it('stage 7A: supports non-destructive enabledOverrides (turning ON disabled entries & OFF enabled ones), sampling overrides, and built-in Agent preset', () => {
    const inspectedDefault = inspectPresetEntries(BUILTIN_AGENT_PRESET);
    const slowEntry = inspectedDefault.entries.find((e) => e.identifier === 'nm_style_slow_detail');
    expect(slowEntry?.defaultEnabled).toBe(false);
    expect(slowEntry?.effectiveEnabled).toBe(false);

    // 无损开启默认关闭的条目 + 关闭默认开启的条目 + 覆盖 temperature，不修改 BUILTIN_AGENT_PRESET 原对象
    const assembled = assembleWithStPreset(BUILTIN_AGENT_PRESET, DEMO_SLOTS, {
      enabledOverrides: {
        nm_style_slow_detail: true,
        nm_style_restrained: false,
      },
      samplingOverrides: { temperature: 0.72 },
    });
    expect(assembled.sampling.temperature).toBe(0.72);
    expect(assembled.messages.some((m) => m.content.includes('放慢叙事流速'))).toBe(true);
    expect(assembled.messages.some((m) => m.content.includes('行文克制干净'))).toBe(false);
    expect(assembled.injectedSlots).toEqual({ worldStatic: true, persona: true, history: true, dynamicFeed: true });
    // 确认原内置预设未被修改
    expect(BUILTIN_AGENT_PRESET.temperature).toBe(0.9);
  });

  it('supports ST post-processing (squash/strict/noass) while preserving trailing assistant prefill and regex engine', () => {
    const prefillPreset: StPresetJson = {
      squash_system_messages: true,
      prompts: [
        { identifier: 'sys1', name: '主破限', role: 'system', content: '系统主规则', enabled: true },
        { identifier: 'worldInfoBefore', marker: true },
        { identifier: 'chatHistory', marker: true },
        { identifier: 'tail_sys', name: '尾部提示', role: 'system', content: '紧贴输入规则', enabled: true },
        { identifier: 'tail_prefill', name: '卡思维链', role: 'assistant', content: '<thinking>', enabled: true },
      ],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: 'sys1', enabled: true },
            { identifier: 'worldInfoBefore', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'tail_sys', enabled: true },
            { identifier: 'tail_prefill', enabled: true },
          ],
        },
      ],
    };

    // NoAss 模式：头部 system 合并为 1 条，中间所有历史与动态喂料压成 user，末尾预设 assistant Prefill 完整保留
    const noass = assembleWithStPreset(prefillPreset, DEMO_SLOTS, { postProcessing: 'noass' });
    expect(noass.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant']);
    expect(noass.messages[1]?.content).toContain('<本局>');
    expect(noass.messages[1]?.content).toContain('[Assistant]');
    expect(noass.messages[2]?.content).toBe('<thinking>');

    // auto 模式跟随 squash_system_messages=true：中间非开头 system 自动转为 user 并合并
    const squashed = assembleWithStPreset(prefillPreset, DEMO_SLOTS, { postProcessing: 'auto' });
    expect(squashed.messages[0]?.role).toBe('system');
    expect(squashed.messages.slice(1).some((m) => m.role === 'system')).toBe(false);
    expect(squashed.messages[squashed.messages.length - 1]).toEqual({ role: 'assistant', content: '<thinking>' });

    // 落盘轻清洗保留美化标签，记忆清洗剥离思考与附属块
    const rawReply = '<thinking>内部推演</thinking>\n<content>夜雨打窗。</content>\n<options>1. 推门</options><UpdateVariable>x=1</UpdateVariable>';
    expect(scrubForStorage(rawReply)).toContain('<thinking>内部推演</thinking>');
    expect(scrubForStorage(rawReply)).toContain('<options>1. 推门</options>');
    expect(scrubForStorage(rawReply)).not.toContain('<UpdateVariable>');
    expect(scrubBodyNotes(rawReply)).toBe('夜雨打窗。');

    // ST 全兼容正则引擎（display vs prompt 双轨 + HTML/Script 检测）
    const rxRes = runRegexScripts(
      rawReply,
      [
        {
          id: 'r1',
          scriptName: '月相思维链',
          findRegex: '/<thinking>([\\s\\S]*?)<\\/thinking>/g',
          replaceString: '<style>.moon{color:gold}</style><details class="moon"><summary>思考</summary>$1</details>',
          placement: [REGEX_PLACEMENT.AI_OUTPUT],
          markdownOnly: true,
          promptOnly: false,
          disabled: false,
        },
        {
          id: 'r2',
          scriptName: '仅提示词去选项',
          findRegex: '/<options>[\\s\\S]*?<\\/options>/g',
          replaceString: '',
          placement: [REGEX_PLACEMENT.AI_OUTPUT],
          markdownOnly: false,
          promptOnly: true,
          disabled: false,
        },
      ],
      { placement: REGEX_PLACEMENT.AI_OUTPUT, depth: 0, mode: 'display', user: '沈渡', char: '林晚' },
    );
    expect(rxRes.hasRichHtml).toBe(true);
    expect(rxRes.hasStyle).toBe(true);
    expect(rxRes.matchedScripts).toEqual(['月相思维链']);
    expect(rxRes.output).toContain('<details class="moon">');
    expect(rxRes.output).toContain('<options>1. 推门</options>');

    // 代码围栏内的 HTML/CSS 必须被识别为富 HTML 并拆围栏直接渲染
    const fencedHtml = '正文开头。\n```html\n<style>.card{color:red}</style><div class="card">状态卡片</div>\n```\n正文结尾。';
    const richFence = detectRichHtml(fencedHtml);
    expect(richFence.hasRichHtml).toBe(true);
    expect(richFence.hasStyle).toBe(true);
    expect(richFence.hasFencedHtml).toBe(true);
    const unwrapped = unwrapFencedHtmlBlocks(fencedHtml);
    expect(unwrapped.unwrappedCount).toBe(1);
    expect(unwrapped.text).not.toContain('```html');
    expect(unwrapped.text).toContain('<div class="card">状态卡片</div>');
  });
});
