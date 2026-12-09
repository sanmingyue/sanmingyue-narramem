import path from 'node:path';
import type { Router, Request, Response } from 'express';
import { NarramemError, PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION } from '@narramem/shared';
import { disableAndRestoreTakeover, enableTakeover, verifyTakeover } from './patcher.js';
import { getUserHandle, getUserNarramemRoot, type StRequestLike } from './paths.js';

export interface KernelRouteOptions {
  stRoot?: string;
  dataRoot?: string;
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof NarramemError) {
    res.status(err.status).json(err.toResponse());
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message });
}

export function registerKernelRoutes(router: Router, opts: KernelRouteOptions = {}): void {
  const resolveStRoot = () => (opts.stRoot ? path.resolve(opts.stRoot) : process.cwd());

  router.get('/kernel/status', async (req: Request, res: Response) => {
    try {
      const stRoot = resolveStRoot();
      const verify = await verifyTakeover(stRoot, opts.dataRoot);
      res.json({
        ok: true,
        pluginId: PLUGIN_ID,
        pluginName: PLUGIN_DISPLAY_NAME,
        pluginVersion: PLUGIN_VERSION,
        userHandle: getUserHandle(req as unknown as StRequestLike),
        userDataRoot: getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot),
        parallelUrl: `/api/plugins/${PLUGIN_ID}/app/`,
        classicUrl: '/classic',
        takeover: verify,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/kernel/takeover/enable', async (_req: Request, res: Response) => {
    try {
      const result = await enableTakeover(resolveStRoot(), opts.dataRoot);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/kernel/takeover/disable', async (_req: Request, res: Response) => {
    try {
      const result = await disableAndRestoreTakeover(resolveStRoot(), opts.dataRoot);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/kernel/takeover/verify', async (_req: Request, res: Response) => {
    try {
      const verify = await verifyTakeover(resolveStRoot(), opts.dataRoot);
      res.json({ ok: true, takeover: verify });
    } catch (err) {
      sendError(res, err);
    }
  });
}
