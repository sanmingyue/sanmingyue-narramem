#!/usr/bin/env node
/**
 * 端到端真实 API 冒烟测试脚本（手动运行）：
 * 通过环境变量注入测试端点，仓库零硬编码密钥或本机路径：
 *   NARRAMEM_API_BASE_URL=https://api.example.com/v1
 *   NARRAMEM_API_KEY=your-key
 *   NARRAMEM_MODEL=gpt-4o-mini
 */
import process from 'node:process';
import { fetchModelsFromTarget, runAgent } from '../../server-plugin/dist/gateway/run-agent.js';

async function main() {
  const baseUrl = process.env.NARRAMEM_API_BASE_URL || '';
  const apiKey = process.env.NARRAMEM_API_KEY || '';
  if (!baseUrl || !apiKey) {
    console.error('请设置环境变量 NARRAMEM_API_BASE_URL 与 NARRAMEM_API_KEY 后再运行。');
    process.exit(2);
  }

  console.log('[live-smoke] 1. 拉取模型列表...');
  const models = await fetchModelsFromTarget({
    agentId: 'writer',
    source: 'custom',
    baseUrl,
    apiKey,
    model: '',
    isAnthropic: false,
    isLocal: false,
  });
  console.log(`[live-smoke] 可用模型共 ${models.length} 个，前 8 个：`, models.slice(0, 8).map((m) => m.id));

  const picked =
    process.env.NARRAMEM_MODEL ||
    models.find((m) => /flash|lite|mini/i.test(m.id) && !/image|tts|embed/i.test(m.id))?.id ||
    models[0]?.id;

  if (!picked) throw new Error('模型列表为空');
  console.log(`[live-smoke] 2. 流式对话实测（model=${picked}）...`);

  let resultEv = null;
  for await (const ev of runAgent({
    agentId: 'writer',
    targetOverride: {
      source: 'custom',
      baseUrl,
      apiKey,
      model: picked,
      reasoningEffort: 'low',
      isAnthropic: false,
      isLocal: false,
    },
    messages: [{ role: 'user', content: '只回复两个字：联通' }],
    sampling: { max_tokens: 256 },
  })) {
    if (ev.type === 'error') throw new Error(ev.text);
    if (ev.type === 'result') resultEv = ev;
  }

  console.log('[live-smoke] 3. 实测结果：', {
    model: resultEv?.model,
    body: resultEv?.body,
    finishReason: resultEv?.finishReason,
    elapsedMs: resultEv?.elapsedMs,
    usage: resultEv?.usage,
  });
}

main().catch((err) => {
  console.error('[live-smoke] 失败：', err);
  process.exit(1);
});
