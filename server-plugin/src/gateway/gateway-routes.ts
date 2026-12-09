import type { Router, Request, Response } from 'express';
import { AGENT_IDS, FOLLOW_STATE_AGENTS, NarramemError, type AgentId } from '@narramem/shared';
import { getUserNarramemRoot, type StRequestLike } from '../kernel/paths.js';
import {
  countMessagesTokens,
  countTextTokens,
  listStConnectionProfiles,
  maskSecret,
  readEngineConfig,
  resolveAgentTarget,
  writeEngineConfig,
  writeStSecretValue,
} from './st-bridge.js';
import { fetchModelsFromTarget } from './run-agent.js';

export function registerGatewayRoutes(router: Router, opts: { dataRoot?: string; stRoot?: string } = {}): void {
  const stRoot = opts.stRoot || process.cwd();

  // 1. 列出可用 ST Connection Profiles + 13+1 槽位绑定 + 脱敏自定义出处
  router.get('/gateway/engines', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
      const [profiles, cfg] = await Promise.all([
        listStConnectionProfiles(stReq.user?.directories),
        readEngineConfig(userRoot),
      ]);
      res.json({
        ok: true,
        agentIds: AGENT_IDS,
        followStateAgents: [...FOLLOW_STATE_AGENTS],
        stProfiles: profiles,
        slots: cfg.slots,
        endpoints: cfg.endpoints.map((ep) => ({
          name: ep.name,
          baseUrl: ep.baseUrl,
          defaultModel: ep.defaultModel || '',
          hasKey: Boolean(ep.apiKey),
          maskedKey: maskSecret(ep.apiKey),
        })),
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || String(err) });
    }
  });

  // 2. 保存槽位映射（或新增/更新自定义出处，若新 key 留空则保留原 key）
  router.post('/gateway/engines', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
      const oldCfg = await readEngineConfig(userRoot);
      const body = req.body || {};

      const nextSlots = body.slots && typeof body.slots === 'object' ? body.slots : oldCfg.slots;
      let nextEndpoints = oldCfg.endpoints;

      if (Array.isArray(body.endpoints)) {
        const oldMap = new Map(oldCfg.endpoints.map((e) => [e.name, e]));
        nextEndpoints = body.endpoints
          .filter((e: any) => e && typeof e.name === 'string' && typeof e.baseUrl === 'string')
          .map((e: any) => {
            const prev = oldMap.get(e.name);
            const apiKey = typeof e.apiKey === 'string' && e.apiKey.trim() ? e.apiKey.trim() : prev?.apiKey || '';
            return {
              name: e.name.trim(),
              baseUrl: e.baseUrl.trim(),
              apiKey,
              defaultModel: typeof e.defaultModel === 'string' ? e.defaultModel.trim() : '',
            };
          });
      }

      await writeEngineConfig(userRoot, { slots: nextSlots, endpoints: nextEndpoints });
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || String(err) });
    }
  });

  // 3. 在叙忆前端直接向 ST 原生 secrets.json 写入 API Key（双向互通，零返回明文）
  router.post('/gateway/st-secret', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      if (!stReq.user?.directories) {
        throw new NarramemError('INVALID_INPUT', '未检测到 SillyTavern 用户目录上下文', 400);
      }
      const { source, apiKey, label } = req.body || {};
      if (!source || !apiKey) {
        throw new NarramemError('INVALID_INPUT', '请提供渠道类型 source 与 apiKey', 400);
      }
      const saved = await writeStSecretValue(
        stReq.user.directories,
        String(source),
        String(apiKey),
        String(label || 'Narramem'),
        stRoot,
      );
      res.json({ ok: true, secret: saved });
    } catch (err: any) {
      const status = err instanceof NarramemError ? err.status : 500;
      res.status(status).json({ ok: false, code: err?.code || 'INTERNAL_ERROR', message: err?.message || String(err) });
    }
  });

  // 4. 拉取指定 Agent 槽位对应渠道的模型列表
  router.post('/gateway/models', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
      const agentId = (req.body?.agentId || 'writer') as AgentId;
      const target = await resolveAgentTarget(agentId, stReq.user?.directories, userRoot, stRoot);
      if (!target.baseUrl) {
        throw new NarramemError('INVALID_INPUT', '当前渠道未配置 Base URL', 400);
      }
      const models = await fetchModelsFromTarget(target);
      res.json({ ok: true, models });
    } catch (err: any) {
      const status = err instanceof NarramemError ? err.status : 502;
      res.status(status).json({ ok: false, code: err?.code || 'CHANNEL_ERROR', message: err?.message || String(err) });
    }
  });

  // 5. 原生分词器桥接口
  router.post('/gateway/tokenize', async (req: Request, res: Response) => {
    try {
      const { text, messages, model } = req.body || {};
      const result = Array.isArray(messages)
        ? await countMessagesTokens(messages, model || 'gpt-4o', stRoot)
        : await countTextTokens(String(text || ''), model || 'gpt-4o', stRoot);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || String(err) });
    }
  });
}
