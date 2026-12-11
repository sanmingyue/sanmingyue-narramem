import path from 'node:path';
import { NarramemError, PLUGIN_ID } from '@narramem/shared';
/**
 * 强校验 target 位于 root 目录内（拦截任何 ../ 路径穿越与盘符逃逸）。
 */
export function assertInsideRoot(rootDir, targetPath) {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedTarget = path.resolve(targetPath);
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new NarramemError('PATH_FORBIDDEN', `禁止越界访问目录之外的路径：${targetPath}`, 403);
    }
    return resolvedTarget;
}
export function safeJoin(rootDir, ...segments) {
    const joined = path.join(rootDir, ...segments);
    return assertInsideRoot(rootDir, joined);
}
export function getDataRoot(overrideDataRoot) {
    if (overrideDataRoot)
        return path.resolve(overrideDataRoot);
    const fromGlobal = globalThis.DATA_ROOT;
    if (typeof fromGlobal === 'string' && fromGlobal.trim()) {
        return path.resolve(fromGlobal);
    }
    return path.resolve(process.cwd(), 'data');
}
export function getGlobalKernelRoot(overrideDataRoot) {
    return path.join(getDataRoot(overrideDataRoot), `_${PLUGIN_ID}`);
}
export function getUserHandle(req) {
    return req.user?.profile?.handle || 'default-user';
}
export function getUserNarramemRoot(req, overrideDataRoot) {
    const userRoot = req.user?.directories?.root;
    if (userRoot) {
        return path.join(path.resolve(userRoot), PLUGIN_ID);
    }
    return path.join(getDataRoot(overrideDataRoot), getUserHandle(req), PLUGIN_ID);
}
export function sanitizeSegment(name, maxLen = 60) {
    const trimmed = String(name || '').trim();
    if (!trimmed || trimmed.length > maxLen) {
        throw new NarramemError('INVALID_INPUT', `非法名称长度：${trimmed}`, 400);
    }
    if (/[/\\<>:"|?*\x00-\x1f]/.test(trimmed) || trimmed === '.' || trimmed === '..') {
        throw new NarramemError('INVALID_INPUT', `名称包含非法字符：${trimmed}`, 400);
    }
    return trimmed;
}
//# sourceMappingURL=paths.js.map