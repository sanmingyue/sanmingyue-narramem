import { describe, expect, it } from 'vitest';
import {
  applyScribeVarLines,
  applyUiVarOps,
  buildWriterReminders,
  evalCondition,
  hideStreamingSignals,
  normalizeVars,
  parseVarDecl,
  renderVarsForScribe,
  renderVarsForWriter,
  scrubBodySignals,
  stripDerivedForSave,
  type BodyStyleRule,
} from './index.js';

const SAMPLE_VAR_MD = `---
type: 变量
面板:
  - 名=主面板 位置=顶部 高度=160 界面=面板/主.html
  - 名=悬浮球 位置=悬浮 界面=面板/球.html
---

## 基础
_阶段: 文字 值 日常|比赛 默认 日常
天数: 数字 来自 场景.day
灵石: 数字 0~99999 默认 100 单位 枚
暗线危机: 文字 样式 暗 默认 潜伏中
内部保底: 数字 样式 隐藏 默认 0

花名册: 册 行名 人 详 在场 摘要 关系 最多 5
  好感: 数字 0~100 默认 20
  关系: 文字 值 陌生|朋友|恋人 默认 陌生
  此刻: 文字
  旧物: 列表 元素 文字

花名册人数: 数字 算 花名册 个数
平均好感: 数字 算 花名册.*.好感 平均

## 赛场 当: 阶段 是 比赛
连胜: 数字 0~50 默认 0
战意: 数字 0~100 默认 50

## 怎么变
**金钱组**
灵石：消费或赚取时加减
花名册：角色好感与关系按剧情变动，单轮不超过 ±10
`;

describe('M04 @narramem/vars-core (Pure Blood Structured Variable Tree)', () => {
  it('parses 3-level nested schema, conditional groups, panel aliases, and change rules', () => {
    const schema = parseVarDecl(SAMPLE_VAR_MD);
    expect(schema.panels).toHaveLength(2);
    // 退役位置「顶部」自动归位为「正文尾」
    expect(schema.panels[0]?.spot).toBe('正文尾');
    expect(schema.panels[1]?.spot).toBe('悬浮');

    expect(schema.fieldMap['阶段']?.readonly).toBe(true);
    expect(schema.fieldMap['天数']?.fromScene).toBe('场景.day');
    expect(schema.fieldMap['花名册']?.type).toBe('册');
    expect(schema.fieldMap['花名册']?.element?.type).toBe('记录');
    expect(schema.fieldMap['花名册']?.element?.children.map((c) => c.name)).toEqual([
      '好感',
      '关系',
      '此刻',
      '旧物',
    ]);
    expect(schema.rules['_组_金钱组']).toBe('');
    expect(schema.rules['灵石']).toContain('消费');
  });

  it('normalizes, injects scene meta, computes derived formulas, and strips them before save', () => {
    const schema = parseVarDecl(SAMPLE_VAR_MD);
    const state = normalizeVars(
      schema,
      {
        灵石: 500,
        花名册: {
          林晚: { 好感: 40, 关系: '朋友', 此刻: '窗边喝茶' },
          苏晴: { 好感: 80, 关系: '恋人', 此刻: '练剑' },
        },
      },
      { day: 7, date: '2026-04-12' },
    );

    expect(state['天数']).toBe(7);
    expect(state['花名册人数']).toBe(2);
    expect(state['平均好感']).toBe(60);

    const toSave = stripDerivedForSave(schema, state);
    expect('天数' in toSave).toBe(false);
    expect('平均好感' in toSave).toBe(false);
    expect('灵石' in toSave).toBe(true);
  });

  it('enforces readonly/enum guards, auto-creates missing map entries, and supports wildcard updates', () => {
    const schema = parseVarDecl(SAMPLE_VAR_MD);
    const init = normalizeVars(schema, {});

    const r1 = applyScribeVarLines(schema, init, [
      '阶段: 比赛', // 只读拦截！
      '灵石: +250',
      '花名册: +林晚 好感=35 关系=朋友 此刻=刚进门',
      '花名册.苏晴.好感: +30', // 不存在自动新建（默认20 + 30 = 50）
      '花名册.林晚.关系: 路人甲', // 非法枚举值域拦截！
      '花名册.*.好感: +10', // 通配批量加 10
    ]);

    expect(r1.nextState['阶段']).toBe('日常');
    expect(r1.nextState['灵石']).toBe(350);
    expect((r1.nextState['花名册'] as any).林晚.好感).toBe(45);
    expect((r1.nextState['花名册'] as any).林晚.关系).toBe('朋友');
    expect((r1.nextState['花名册'] as any).苏晴.好感).toBe(60);
    expect(r1.nextState['平均好感']).toBe(52.5);
    expect(r1.warnings.some((w) => w.includes('只读'))).toBe(true);
    expect(r1.warnings.some((w) => w.includes('值域'))).toBe(true);
  });

  it('retries inactive conditional group variables in the same turn once activated', () => {
    const md = `
## 主状态
开关A: 开关 默认 关

## 隐藏阶段 当: 开关A 是 开
进度: 数字 0~100 默认 0
`;
    const schema = parseVarDecl(md);
    const init = normalizeVars(schema, {});
    // 故意先写「进度: +25」，后写「开关A: 开」测试同轮二次重试！
    const res = applyScribeVarLines(schema, init, ['进度: +25', '开关A: 开']);
    expect(res.nextState['开关A']).toBe(true);
    expect(res.nextState['进度']).toBe(25);
    expect(res.warnings).toHaveLength(0);
  });

  it('renders writer view folding absent characters and separating hidden/secret vars', () => {
    const schema = parseVarDecl(SAMPLE_VAR_MD);
    const state = normalizeVars(schema, {
      花名册: {
        林晚: { 好感: 40, 关系: '朋友', 此刻: '窗边喝茶' },
        苏晴: { 好感: 80, 关系: '恋人', 此刻: '闭关中' },
      },
    });
    const { visibleText, secretText } = renderVarsForWriter(schema, state, ['林晚']);
    // 林晚在场：全字段展开
    expect(visibleText).toContain('林晚：好感=40 关系=朋友 此刻=窗边喝茶');
    // 苏晴不在场：仅摘要字段（关系）
    expect(visibleText).toContain('苏晴：关系=恋人');
    expect(visibleText).not.toContain('闭关中');
    // 隐藏项不给写手，暗账分离
    expect(visibleText).not.toContain('内部保底');
    expect(visibleText).not.toContain('暗线危机');
    expect(secretText).toContain('暗线危机：潜伏中');

    const scribeText = renderVarsForScribe(schema, state, ['林晚']);
    expect(scribeText).toContain('仅允许取值：陌生|朋友|恋人');
    expect(scribeText).toContain('**金钱组**');
  });

  it('evaluates wildcard conditions (ANY for positive, ALL for negative) & unknownAsTrue', () => {
    const state = {
      花名册: {
        林晚: { 好感: 40, 关系: '朋友' },
        苏晴: { 好感: 85, 关系: '恋人' },
      },
    };
    expect(evalCondition('花名册.*.好感 >= 80', state).ok).toBe(true);
    expect(evalCondition('花名册.*.关系 是 恋人', state).ok).toBe(true);
    expect(evalCondition('花名册.*.关系 不是 恋人', state).ok).toBe(false);
    expect(evalCondition('花名册.*.关系 不是 陌生', state).ok).toBe(true);
    const unknown = evalCondition('不存在变量 是 1', state, { unknownAsTrue: true });
    expect(unknown.ok).toBe(true);
    expect(unknown.errors.length).toBeGreaterThan(0);
  });

  it('scrubs body signal sentences before scribe, updates _readonly vars, and pre-hides streaming signals', () => {
    const schema = parseVarDecl(SAMPLE_VAR_MD);
    const init = normalizeVars(schema, {});
    const rules: BodyStyleRule[] = [
      { 认: '^\\[信号\\]\\s*切阶段=(.+)$', 藏: true, 改: { 阶段: '$1' } },
    ];
    const body = '她缓缓抬起眼帘。\n[信号] 切阶段=比赛\n窗外起风了。';
    const res = scrubBodySignals(rules, body, schema, init);

    expect(res.cleanText).toBe('她缓缓抬起眼帘。\n窗外起风了。');
    expect(res.signals).toEqual([{ line: '[信号] 切阶段=比赛', groups: ['比赛'] }]);
    expect(res.nextState['阶段']).toBe('比赛');

    // 验证前端 UI 通道增删操作
    const uiRes = applyUiVarOps(schema, res.nextState, [
      { 做: '加', 路: '灵石', 值: -50 },
      { 做: '增', 路: '花名册', 键: '沈璃', 值: { 好感: 66, 关系: '朋友' } },
    ]);
    expect(uiRes.nextState['灵石']).toBe(50);
    expect((uiRes.nextState['花名册'] as any).沈璃.好感).toBe(66);

    // 验证流式未闭合信号行提前隐藏
    expect(hideStreamingSignals(rules, '第一段。\n[信')).toBe('第一段。');

    // 验证条件写手提醒
    const reminder = buildWriterReminders(
      [
        { 当: '阶段 是 比赛', 话: '比赛结束时务必输出 [信号] 切阶段=日常' },
        { 当: '阶段 是 日常', 话: '不要发比赛信号' },
      ],
      res.nextState,
    );
    expect(reminder).toBe('比赛结束时务必输出 [信号] 切阶段=日常');
  });
});
