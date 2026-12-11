import path from 'node:path';
import { getUserHandle, getUserNarramemRoot, sanitizeSegment } from '../kernel/paths.js';
import { readTextSafe } from '../kernel/storage-adapter.js';
import { readSaveConfig } from '../world/world-service.js';
import { listTurnNumbers } from '../runtime/snapshot-manager.js';
import { readDream, saveDreamFromUi } from './dream.js';
import { readBedLayers, readOffscreenEntries, readOffscreenIndex } from './offscreen.js';
import { canRollbackTidy, readTidyLedger, rollbackTidyOnce } from './tidy.js';
const VALID_KINDS = new Set(['dream', 'compact', 'tidy', 'persona', 'advance', 'offwriter']);
export function registerLifecycleRoutes(router, logistics, opts = {}) {
    function resolveSave(req) {
        const stReq = req;
        const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
        const userHandle = getUserHandle(stReq);
        const saveId = sanitizeSegment(String(req.params.saveId || ''), 60);
        const saveDir = path.join(userRoot, 'saves', saveId);
        const saveKey = `${userHandle}::${saveId}`;
        return { stReq, userRoot, userHandle, saveId, saveDir, saveKey };
    }
    // 1. 后台生命系统总览状态（当前运行中任务、梦呓概要、整理回滚可用性、场外索引）
    router.get('/saves/:saveId/lifecycle/status', async (req, res) => {
        try {
            const { saveDir, saveKey } = resolveSave(req);
            const [dream, canRollback, tidyLedger, offscreen, bgLogRaw] = await Promise.all([
                readDream(saveDir),
                canRollbackTidy(saveDir),
                readTidyLedger(saveDir, 1),
                readOffscreenIndex(saveDir),
                readTextSafe(path.join(saveDir, '后台账.jsonl')),
            ]);
            const recentBgLogs = bgLogRaw
                .split(/\r?\n/)
                .filter((x) => x.trim())
                .slice(-12)
                .map((x) => {
                try {
                    return JSON.parse(x);
                }
                catch {
                    return { raw: x };
                }
            })
                .reverse();
            res.json({
                ok: true,
                activeTask: logistics.getActiveTask(saveKey),
                dream,
                tidy: { canRollback, recentLedger: tidyLedger },
                offscreen,
                recentBgLogs,
            });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 2. 读取/编辑梦呓（手改行自动加锁或标墓碑）
    router.get('/saves/:saveId/dream', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const dream = await readDream(saveDir);
            res.json({ ok: true, dream });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.put('/saves/:saveId/dream', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const body = req.body || {};
            const rows = Array.isArray(body.rows) ? body.rows : [];
            const dream = await saveDreamFromUi(saveDir, { rows, done: body.done });
            res.json({ ok: true, dream });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 3. 手动触发某一项或多项后台维护任务
    router.post('/saves/:saveId/lifecycle/run', async (req, res) => {
        try {
            const { stReq, userRoot, saveDir, saveKey } = resolveSave(req);
            const kind = String(req.body?.kind || '');
            if (!VALID_KINDS.has(kind)) {
                res.status(400).json({ ok: false, message: `未知后勤任务类型：${kind}` });
                return;
            }
            const cfg = await readSaveConfig(saveDir);
            const turns = await listTurnNumbers(saveDir);
            const latestTurn = turns.length > 0 ? turns[turns.length - 1] : 0;
            const worldDir = path.join(userRoot, 'worlds', cfg.worldBook);
            const results = await logistics.enqueue({
                saveKey,
                saveDir,
                worldDir,
                turn: latestTurn,
                userRole: cfg.userRole,
                userDirs: stReq.user?.directories,
                userNarramemRoot: userRoot,
            }, [kind], { force: req.body?.force !== false });
            res.json({ ok: true, results });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 4. 中止当前后勤队列任务
    router.post('/saves/:saveId/lifecycle/cancel', (req, res) => {
        const { saveKey } = resolveSave(req);
        const cancelled = logistics.cancel(saveKey);
        res.json({ ok: true, cancelled });
    });
    // 5. 一键整次回滚最近一次 tidy 档案整理
    router.post('/saves/:saveId/tidy/rollback', async (req, res) => {
        try {
            const { saveDir, saveKey } = resolveSave(req);
            logistics.bumpEpoch(saveKey);
            const ok = await rollbackTidyOnce(saveDir);
            res.json({ ok, message: ok ? '档案已整次回滚至整理之前' : '暂无可用整理回滚点' });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 6. 分页读取场外写手（风月录）第二正文流
    router.get('/saves/:saveId/offscreen/:name', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const page = Number.parseInt(String(req.query.page || '1'), 10) || 1;
            const pageSize = Number.parseInt(String(req.query.pageSize || '20'), 10) || 20;
            const data = await readOffscreenEntries(saveDir, String(req.params.name || ''), page, pageSize);
            res.json({ ok: true, ...data });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 7. 读取性爱三层表
    router.get('/saves/:saveId/bed', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const bed = await readBedLayers(saveDir);
            res.json({ ok: true, bed });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
}
//# sourceMappingURL=lifecycle-routes.js.map