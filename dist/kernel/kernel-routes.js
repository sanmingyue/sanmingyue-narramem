import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NarramemError, PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION } from '@narramem/shared';
import { disableAndRestoreTakeover, enableTakeover, verifyTakeover } from './patcher.js';
import { getUserHandle, getUserNarramemRoot } from './paths.js';
import { applyPluginUpdate, checkForUpdates, readInstalledVersion } from './updater.js';
const DEFAULT_PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function sendError(res, err) {
    if (err instanceof NarramemError) {
        res.status(err.status).json(err.toResponse());
        return;
    }
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message });
}
export function registerKernelRoutes(router, opts = {}) {
    const resolveStRoot = () => (opts.stRoot ? path.resolve(opts.stRoot) : process.cwd());
    const resolvePluginRoot = () => (opts.pluginRoot ? path.resolve(opts.pluginRoot) : DEFAULT_PLUGIN_ROOT);
    router.get('/kernel/status', async (req, res) => {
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
                userHandle: getUserHandle(req),
                userDataRoot: getUserNarramemRoot(req, opts.dataRoot),
                parallelUrl: `/api/plugins/${PLUGIN_ID}/app/`,
                classicUrl: '/classic',
                takeover: verify,
            });
        }
        catch (err) {
            sendError(res, err);
        }
    });
    router.get('/kernel/update-check', async (req, res) => {
        try {
            const force = String(req.query.force || '') === '1';
            const result = await checkForUpdates(resolvePluginRoot(), { force });
            res.json(result);
        }
        catch (err) {
            sendError(res, err);
        }
    });
    router.post('/kernel/update-apply', async (_req, res) => {
        try {
            const result = await applyPluginUpdate(resolvePluginRoot(), resolveStRoot());
            res.json(result);
        }
        catch (err) {
            sendError(res, err);
        }
    });
    router.post('/kernel/takeover/enable', async (_req, res) => {
        try {
            const result = await enableTakeover(resolveStRoot(), opts.dataRoot);
            res.json(result);
        }
        catch (err) {
            sendError(res, err);
        }
    });
    router.post('/kernel/takeover/disable', async (_req, res) => {
        try {
            const result = await disableAndRestoreTakeover(resolveStRoot(), opts.dataRoot);
            res.json(result);
        }
        catch (err) {
            sendError(res, err);
        }
    });
    router.post('/kernel/takeover/verify', async (_req, res) => {
        try {
            const verify = await verifyTakeover(resolveStRoot(), opts.dataRoot);
            res.json({ ok: true, takeover: verify });
        }
        catch (err) {
            sendError(res, err);
        }
    });
}
//# sourceMappingURL=kernel-routes.js.map