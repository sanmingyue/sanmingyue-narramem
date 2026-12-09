import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TypedEventBus } from '@narramem/shared';
import type { StPresetJson } from '@narramem/prompt-core';
import { bootstrapSave } from '../../server-plugin/src/world/world-service.js';
import { TurnOrchestrator } from '../../server-plugin/src/runtime/turn-driver.js';
import { readStaleQueue, rewindTo, turnBodyPath } from '../../server-plugin/src/runtime/snapshot-manager.js';

let server: http.Server;
let baseUrl = '';
let failNextCountSlice = false;
let turnCounter = 0;

function sendSse(res: http.ServerResponse, text: string) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }) + '\n\n');
  res.write('data: [DONE]\n\n');
  res.end();
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const allText = (body.messages || []).map((m: any) => m.content || '').join('\n');

      // 叙忆「记数」分片
      if (allText.includes('这一份只管变量')) {
        if (failNextCountSlice) {
          failNextCountSlice = false;
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'simulated count slice failure' } }));
          return;
        }
        sendSse(res, '【变量】\n灵石: +50\n花名册.林晚.好感: +15');
        return;
      }

      // 叙忆「记录」分片
      if (allText.includes('这一份只管这一轮的记录和人物档案')) {
        const turnMatch = /本轮编号：T(\d+)/.exec(allText);
        const tn = turnMatch ? Number(turnMatch[1]) : 1;
        sendSse(
          res,
          `【时间线】
时间：2026年4月${tn}日 22:00
地点：后山竹屋
在场：洛尘、林晚
事件：第${tn}轮雨夜交谈。

【场景】
时间：2026年4月${tn}日 22:00
地点：后山竹屋
在场：洛尘、林晚
现在：第${tn}轮结束后灯火安静。

【角色·林晚】
此刻：收剑落座（第${tn}轮）
记忆详细：第${tn}轮与洛尘在竹屋聊起玉佩。`,
        );
        return;
      }

      // 写手
      turnCounter++;
      if (turnCounter === 1) {
        sendSse(
          res,
          '`后山竹屋 · 2026年4月1日 · 星期三 · 21:30`\n\n林晚抬眼看向洛尘。\n[信号] 切阶段=秘境\n雨点落在窗棂上。',
        );
      } else {
        sendSse(res, `\`后山竹屋 · 2026年4月${turnCounter}日 · 22:00\`\n\n第${turnCounter}轮剧情稳步推进，林晚微微颔首。`);
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}/v1`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function createDemoWorld(narramemRoot: string) {
  const wdir = path.join(narramemRoot, 'worlds', '竹屋测试');
  await fs.mkdir(wdir, { recursive: true });
  await fs.writeFile(
    path.join(wdir, '_卡片信息.json'),
    JSON.stringify({
      简介: '测试世界',
      正文样式: [{ 认: '^\\[信号\\]\\s*切阶段=(.+)$', 藏: true, 改: { 阶段: '$1' } }],
    }),
  );
  await fs.writeFile(path.join(wdir, '世界.md'), '---\ntype: 世界\nname: 九洲\n---\n九洲灵气稀薄。\n');
  await fs.writeFile(
    path.join(wdir, '林晚.md'),
    '---\ntype: 角色\nname: 林晚\nsummary: 剑修大师姐\n---\n<林晚_基础信息>\n居于后山竹屋，与{{user}}相识多年。\n</林晚_基础信息>\n',
  );
  await fs.writeFile(
    path.join(wdir, '变量.md'),
    `---
type: 变量
---
## 基础
_阶段: 文字 值 日常|秘境 默认 日常
灵石: 数字 0~9999 默认 100
花名册: 册 行名 人
  好感: 数字 0~100 默认 20
`,
  );
  await fs.writeFile(
    path.join(wdir, '开场白_雨夜.md'),
    `---
type: 开场白
name: 雨夜
---
雨夜竹屋开局。
---
\`后山竹屋 · 2026年4月1日 · 星期三 · 21:00\`

{{user}}推开竹门，林晚正在灯下拭剑。

## 开局
【场景】
时间：2026年4月1日 星期三 21:00
地点：后山竹屋
在场：洛尘、林晚
现在：初入竹屋。

【变量】
花名册: +林晚 好感=30
`,
  );
}

describe('P0 Full Backend Loop (Bootstrap -> ST Preset -> Signal Scrub -> Concurrent Scribe -> Partial Retry -> Rewind)', () => {
  it('runs complete lifecycle with zero data corruption and exact snapshot rewind', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-p0-'));
    try {
      await createDemoWorld(tmpRoot);

      // 1. 零 Token 建档
      const boot = await bootstrapSave(tmpRoot, { worldName: '竹屋测试', userRole: '洛尘' });
      expect(boot.turn0Body).toContain('洛尘推开竹门');
      const initVars = JSON.parse(await fs.readFile(path.join(boot.saveDir, '变量.json'), 'utf8'));
      expect(initVars.花名册.林晚.好感).toBe(30);

      const bus = new TypedEventBus();
      const landedEvents: number[] = [];
      bus.on('state:landed', (ev) => { landedEvents.push(ev.turn); });
      const orchestrator = new TurnOrchestrator(bus);

      const stPreset: StPresetJson = {
        temperature: 0.9,
        prompts: [
          { identifier: 'main', role: 'system', content: '玩家自定义破限({{user}})', enabled: true },
          { identifier: 'worldInfoBefore', marker: true },
          { identifier: 'personaDescription', marker: true },
          { identifier: 'chatHistory', marker: true },
          { identifier: 'worldInfoAfter', marker: true },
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
            ],
          },
        ],
      };

      const target = {
        source: 'custom',
        baseUrl,
        apiKey: '',
        model: 'mock-model',
        isAnthropic: false,
        isLocal: true,
      };
      const saveKey = `u1::${boot.saveId}`;

      // 2. 第 1 轮：正文信号句洗除 + 提前切 _阶段 + 并发 记数/记录 落盘
      const run1 = orchestrator.startTurn({
        userHandle: 'u1',
        userNarramemRoot: tmpRoot,
        saveId: boot.saveId,
        inputText: '递给她一袋灵石。',
        presetConfig: { mode: 'st-preset', stPreset },
        writerTargetOverride: target,
        scribeTargetOverride: target,
      });
      for await (const _ of run1.subscribe(0)) { /* drain */ }
      await orchestrator.waitStateIdle(saveKey, 15_000);

      const t1Body = await fs.readFile(turnBodyPath(boot.saveDir, 1), 'utf8');
      expect(t1Body).not.toContain('[信号]'); // 信号句已被洗出正文
      const varsAfterT1 = JSON.parse(await fs.readFile(path.join(boot.saveDir, '变量.json'), 'utf8'));
      expect(varsAfterT1.阶段).toBe('秘境'); // 信号句成功改写 _只读变量
      expect(varsAfterT1.灵石).toBe(150); // 100 + 50
      expect(varsAfterT1.花名册.林晚.好感).toBe(45); // 30 + 15
      expect(landedEvents).toEqual([1]);

      // 3. 第 2 轮：故意让 `记数` 分片挂掉 → 校验仅标 `｜缺:记数`
      failNextCountSlice = true;
      const run2 = orchestrator.startTurn({
        userHandle: 'u1',
        userNarramemRoot: tmpRoot,
        saveId: boot.saveId,
        inputText: '继续聊。',
        writerTargetOverride: target,
        scribeTargetOverride: target,
      });
      for await (const _ of run2.subscribe(0)) { /* drain */ }
      await orchestrator.waitStateIdle(saveKey, 15_000);

      const staleAfterT2 = await readStaleQueue(boot.saveDir);
      expect(staleAfterT2).toHaveLength(1);
      expect(staleAfterT2[0]?.turn).toBe(2);
      expect(staleAfterT2[0]?.why).toContain('｜缺:记数');
      // 此时 `记录` 已落盘，但 `记数` 尚未加 50
      const varsAfterT2Fail = JSON.parse(await fs.readFile(path.join(boot.saveDir, '变量.json'), 'utf8'));
      expect(varsAfterT2Fail.灵石).toBe(150);

      // 4. 第 3 轮开写前自动局部补算 T002 的 `记数` (+50 → 200)，再跑 T003 (+50 → 250)！
      const run3 = orchestrator.startTurn({
        userHandle: 'u1',
        userNarramemRoot: tmpRoot,
        saveId: boot.saveId,
        inputText: '问明天的行程。',
        writerTargetOverride: target,
        scribeTargetOverride: target,
      });
      for await (const _ of run3.subscribe(0)) { /* drain */ }
      await orchestrator.waitStateIdle(saveKey, 15_000);

      const varsAfterT3 = JSON.parse(await fs.readFile(path.join(boot.saveDir, '变量.json'), 'utf8'));
      expect(varsAfterT3.灵石).toBe(250);
      expect(await readStaleQueue(boot.saveDir)).toHaveLength(0);

      // 5. 退回至 T001 → 恢复 快照/T002（即 T001 结算完态：灵石=150, 好感=45, 阶段=秘境），清除 T002/T003！
      const rw = await rewindTo(boot.saveDir, 1);
      expect(rw.restored).toBe(true);
      expect(rw.removedTurns).toEqual([2, 3]);
      const varsAfterRewind = JSON.parse(await fs.readFile(path.join(boot.saveDir, '变量.json'), 'utf8'));
      expect(varsAfterRewind.灵石).toBe(150);
      expect(varsAfterRewind.花名册.林晚.好感).toBe(45);
      expect(varsAfterRewind.阶段).toBe('秘境');
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
