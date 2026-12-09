import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Router, Request, Response } from 'express';
import { NarramemError, PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION } from '@narramem/shared';
import { disableAndRestoreTakeover, enableTakeover, verifyTakeover } from './patcher.js';
import { getUserHandle, getUserNarramemRoot, type StRequestLike } from './paths.js';
import { applyPluginUpdate, checkForUpdates, readInstalledVersion } from './updater.js';

export interface KernelRouteOptions {
  stRoot?: string;
  dataRoot?: string;
  pluginRoot?: string;
}

const DEFAULT_PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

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
  const resolvePluginRoot = () => (opts.pluginRoot ? path.resolve(opts.pluginRoot) : DEFAULT_PLUGIN_ROOT);

  router.get('/kernel/status', async (req: Request, res: Response) => {
    try {
      const stRoot = resolveStRoot();
      const [verify, versionMeta] = await Promise.all([
        verifyTakeover(stRoot, opts.dataRoot),
        readInstalledVersion(resolvePluginRoot()),
      ]);
      res.json({
        ok: true,
        pluginId: PLUGIN_ID,
        pluginName: PLUGIN_DISPLAY_NAME,
        pluginVersion: versionMeta.version || PLUGIN_VERSION,
        pluginCommit: versionMeta.commitShort,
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

  router.get('/kernel/update-check', async (req: Request, res: Response) => {
    try {
      const force = String(req.query.force || '') === '1';
      const result = await checkForUpdates(resolvePluginRoot(), { force });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/kernel/update-apply', async (_req: Request, res: Response) => {
    try {
      const result = await applyPluginUpdate(resolvePluginRoot(), resolveStRoot());
      res.json(result);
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
