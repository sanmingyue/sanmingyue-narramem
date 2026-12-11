import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { PLUGIN_DISPLAY_NAME, PLUGIN_ID, PLUGIN_VERSION, TypedEventBus, } from '@narramem/shared';
import { registerKernelRoutes } from './kernel/kernel-routes.js';
import { registerGatewayRoutes } from './gateway/gateway-routes.js';
import { TurnOrchestrator } from './runtime/turn-driver.js';
import { registerRuntimeRoutes } from './runtime/runtime-routes.js';
import { LogisticsQueue } from './lifecycle/logistics-queue.js';
import { registerLifecycleRoutes } from './lifecycle/lifecycle-routes.js';
import { VisualQueue } from './visual/illus-director.js';
import { registerVisualRoutes } from './visual/visual-routes.js';
import { registerCardRoutes } from './cards/card-routes.js';
import { registerStudioRoutes } from './studio/studio-routes.js';
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = path.resolve(THIS_DIR, '..', 'web-dist');
export const info = {
    id: PLUGIN_ID,
    name: PLUGIN_DISPLAY_NAME,
    description: 'Narramem (叙忆) — 叙事与记忆引擎：结构化变量树、并发叙忆、新世界书、玩家预设槽位接管、生图与对话写卡（作者：三明月）',
};
let activeRuntime = null;
/**
 * SillyTavern Server Plugin 标准初始化入口。
 * 挂载路径由 ST plugin-loader.js 固定为 `/api/plugins/narramem`。
 */
export async function init(router) {
    const runtime = {
        eventBus: new TypedEventBus(),
        disposeHooks: [],
    };
    activeRuntime = runtime;
    // 放宽插件路由 JSON 体上限（大 PNG 角色卡 base64 上传可达 20~40MB，避免触发 413 Payload Too Large）
    router.use(express.json({ limit: '50mb' }));
    // 1. M01 内核状态、单针接管与 100% 还原路由
    registerKernelRoutes(router);
    // 2. M02 原生渠道网关、ST Secrets/Profiles 读写与原生分词器桥
    registerGatewayRoutes(router);
    // 3. M03 + M06 世界书建档、双模式写手与并发叙忆运行时（轨 1）
    const orchestrator = new TurnOrchestrator(runtime.eventBus);
    registerRuntimeRoutes(router, orchestrator);
    // 4. M07 后台生命系统与长局维护（轨 3 串行队列）
    const logistics = new LogisticsQueue(runtime.eventBus);
    registerLifecycleRoutes(router, logistics);
    // 5. M08 外观设计师与 NAI 生图管线（轨 2 独立视觉队列）
    const visualQueue = new VisualQueue(runtime.eventBus);
    registerVisualRoutes(router, visualQueue);
    // 6. M10 纯血沙箱面板宿主能力桥与挑句收藏路由
    registerCardRoutes(router);
    // 7. M11 对话式写卡工坊、全量体检、按轮撤回与双向 ST PNG 导出路由
    registerStudioRoutes(router);
    // 8. 监听主轨 state:landed，零阻塞异步调度轨 2（外观/插画）与轨 3（梦呓/压缩/整理/人设/场外）
    runtime.eventBus.on('state:landed', (ev) => {
        if (!ev.saveDir || !ev.worldDir || !ev.userRole)
            return;
        const saveKey = `${ev.userHandle}::${ev.saveId}`;
        void visualQueue.scheduleTurnVisual({
            saveKey,
            saveDir: ev.saveDir,
            turn: ev.turn,
            userRole: ev.userRole,
            userDirs: ev.userDirs,
            userNarramemRoot: ev.userNarramemRoot,
        });
        void logistics.enqueue({
            saveKey,
            saveDir: ev.saveDir,
            worldDir: ev.worldDir,
            turn: ev.turn,
            userRole: ev.userRole,
            userDirs: ev.userDirs,
            userNarramemRoot: ev.userNarramemRoot,
        }, ['dream', 'compact', 'persona', 'tidy', 'advance', 'offwriter'], { force: false });
    });
    // 2. 零 Diff 平行模式静态托管：/api/plugins/narramem/app/
    if (fs.existsSync(WEB_DIST_DIR)) {
        router.use('/app', express.static(WEB_DIST_DIR, {
            etag: true,
            setHeaders: (res, filePath) => {
                if (filePath.endsWith('.html')) {
                    res.setHeader('Cache-Control', 'no-store');
                }
            },
        }));
    }
    else {
        router.get('/app', (_req, res) => {
            res
                .status(200)
                .type('html')
                .send(`<!doctype html><meta charset="utf-8"><title>${PLUGIN_DISPLAY_NAME}</title>` +
                `<body style="font-family:system-ui;padding:32px;background:#111;color:#eee">` +
                `<h1>${PLUGIN_DISPLAY_NAME} v${PLUGIN_VERSION}</h1>` +
                `<p>后端内核插件已正常运行，前端尚未构建（web-dist）。</p>` +
                `<p><a href="/classic" style="color:#7dd3fc">返回原版 SillyTavern</a></p></body>`);
        });
    }
    console.log(`[narramem] ${PLUGIN_DISPLAY_NAME} v${PLUGIN_VERSION} server plugin initialized.`);
}
export async function exit() {
    if (!activeRuntime)
        return;
    const hooks = activeRuntime.disposeHooks.splice(0);
    for (const fn of hooks) {
        try {
            await fn();
        }
        catch (err) {
            console.error('[narramem] cleanup hook failed:', err);
        }
    }
    activeRuntime = null;
}
//# sourceMappingURL=index.js.map