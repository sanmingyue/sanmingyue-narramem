#!/usr/bin/env node
/**
 * 端到端真实回合闭环冒烟脚本（手动运行）：
 * 通过环境变量注入测试端点与可选预设文件，仓库零硬编码密钥或本机路径：
 *   NARRAMEM_API_BASE_URL=https://api.example.com/v1
 *   NARRAMEM_API_KEY=your-key
 *   NARRAMEM_MODEL=gpt-4o-mini
 *   NARRAMEM_PRESET_PATH=/optional/path/to/preset.json
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { BUILTIN_AGENT_PRESET } from '../../packages/prompt-core/dist/index.js';
import { TypedEventBus } from '../../packages/shared/dist/index.js';
import { bootstrapSave } from '../../server-plugin/dist/world/world-service.js';
import { TurnOrchestrator } from '../../server-plugin/dist/runtime/turn-driver.js';
import { turnBodyPath } from '../../server-plugin/dist/runtime/snapshot-manager.js';

async function main() {
  const baseUrl = process.env.NARRAMEM_API_BASE_URL || '';
  const apiKey = process.env.NARRAMEM_API_KEY || '';
  const model = process.env.NARRAMEM_MODEL || '';
  if (!baseUrl || !apiKey || !model) {
    console.error('请设置环境变量 NARRAMEM_API_BASE_URL、NARRAMEM_API_KEY 与 NARRAMEM_MODEL 后再运行。');
    process.exit(2);
  }

  const preset = process.env.NARRAMEM_PRESET_PATH
    ? JSON.parse(await fs.readFile(process.env.NARRAMEM_PRESET_PATH, 'utf8'))
    : BUILTIN_AGENT_PRESET;

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-live-p0-'));
  try {
    const wdir = path.join(tmpRoot, 'worlds', '雨夜剑馆');
    await fs.mkdir(wdir, { recursive: true });
    await fs.writeFile(path.join(wdir, '世界.md'), '---\ntype: 世界\nname: 江南武林\n---\n暮春烟雨，江南剑馆。\n');
    await fs.writeFile(
      path.join(wdir, '林晚.md'),
      '---\ntype: 角色\nname: 林晚\nsummary: 剑馆守馆人，外冷内韧\n---\n<林晚_基础信息>\n剑馆守馆人，常年一袭青衣。\n</林晚_基础信息>\n',
    );
    await fs.writeFile(
      path.join(wdir, '变量.md'),
      `---
type: 变量
位置: 正文尾
---
## 基础
银两: 数字 0~9999 默认 50 单位 两
花名册: 册
  好感: 数字 0~100 默认 30

## 怎么变
银两: 消费或赠予时按数增减
花名册.*.好感: 互动升温时小幅调整好感（单轮 ±5 以内）
`,
    );
    await fs.writeFile(
      path.join(wdir, '开场白_初见.md'),
      `---
type: 开场白
name: 初见
---
\`江南剑馆 · 暮春雨夜 · 戌时\`

细雨敲打青瓦，{{user}}撑伞走进前厅，林晚正坐在廊下擦拭长剑。

## 开局
【场景】
时间：暮春雨夜 戌时
地点：江南剑馆前厅
在场：{{user}}、林晚
现在：雨夜初聚。

【变量】
银两: 50
花名册.林晚.好感: 30
`,
    );

    const boot = await bootstrapSave(tmpRoot, { worldName: '雨夜剑馆', userRole: '旅人' });
    const bus = new TypedEventBus();
    const orchestrator = new TurnOrchestrator(bus);
    const target = {
      source: 'custom',
      baseUrl,
      apiKey,
      model,
      reasoningEffort: 'low',
      isAnthropic: false,
      isLocal: false,
    };

    const run = orchestrator.startTurn({
      userHandle: 'u1',
      userNarramemRoot: tmpRoot,
      saveId: boot.saveId,
      inputText: '收起油纸伞，掏出十两碎银放在石桌上，询问今日可否借宿一晚。',
      presetConfig: { mode: 'st-preset', stPreset: preset },
      writerTargetOverride: target,
      scribeTargetOverride: target,
    });

    for await (const ev of run.subscribe(0)) {
      if (ev.type === 'error') throw new Error(`写手报错：${ev.message}`);
      if (ev.type === 'done') {
        console.log('[live-p0] 正文完成，字数:', String(ev.payload.text || '').length);
      }
    }

    await orchestrator.waitStateIdle(`u1::${boot.saveId}`, 120_000);
    const bodyLen = (await fs.readFile(turnBodyPath(boot.saveDir, 1), 'utf8')).length;
    console.log('[live-p0] 后台叙忆落盘完成，正文长度:', bodyLen);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[live-p0] 失败：', err);
  process.exit(1);
});
