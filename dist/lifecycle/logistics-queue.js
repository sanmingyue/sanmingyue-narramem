/**
 * 叙忆（Narramem）原创记忆生命周期队列架构
 * Original Author: 三明月 (sanmingyue)
 * Copyright (c) 2026 三明月 (sanmingyue). All rights reserved for the Narramem memory architecture.
 * See LICENSE & NOTICE in the repository root for attribution requirements.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { KeyedMutex } from '@narramem/shared';
import { maybeRunCompact } from './compact.js';
import { maybeRunDream } from './dream.js';
import { maybeRunAdvance, maybeRunOffwriter } from './offscreen.js';
import { maybeRunPersonaUpgrade } from './persona-upgrade.js';
import { maybeRunTidy } from './tidy.js';
/**
 * M07 轨 3 后勤串行队列管理器：
 * - 按 saveKey 严格串行，绝不阻塞主写手与叙忆；
 * - 内置代次版本号（epoch）守卫：任务期间若主存档触发了 rewind / redo，落盘前立刻丢弃过期产出防幽灵脏写；
 * - 任何子任务异常仅记录至 `后台账.jsonl`，绝不拖垮主流程或其他子任务。
 */
export class LogisticsQueue {
    eventBus;
    mutex = new KeyedMutex();
    epochs = new Map();
    active = new Map();
    tailPromises = new Map();
    constructor(eventBus) {
        this.eventBus = eventBus;
        this.eventBus.on('turn:redo', ({ userHandle, saveId }) => {
            this.bumpEpoch(`${userHandle}::${saveId}`);
        });
        this.eventBus.on('archive:rewound', ({ userHandle, saveId }) => {
            this.bumpEpoch(`${userHandle}::${saveId}`);
        });
    }
    getEpoch(saveKey) {
        return this.epochs.get(saveKey) || 0;
    }
    bumpEpoch(saveKey) {
        const next = this.getEpoch(saveKey) + 1;
        this.epochs.set(saveKey, next);
        const cur = this.active.get(saveKey);
        if (cur) {
            cur.abort.abort();
        }
        return next;
    }
    getActiveTask(saveKey) {
        return this.active.get(saveKey)?.info || null;
    }
    cancel(saveKey) {
        const cur = this.active.get(saveKey);
        if (!cur)
            return false;
        this.bumpEpoch(saveKey);
        return true;
    }
    async logBg(saveDir, row) {
        try {
            await fs.appendFile(path.join(saveDir, '后台账.jsonl'), `${JSON.stringify({ ts: new Date().toISOString(), ...row })}\n`, 'utf8');
        }
        catch {
            // ignore log errors
        }
    }
    /**
     * 将指定后勤任务排入该存档的串行队尾，返回执行完成后的摘要。
     */
    enqueue(ctx, kinds, opts = {}) {
        const startEpoch = this.getEpoch(ctx.saveKey);
        const prev = this.tailPromises.get(ctx.saveKey) || Promise.resolve();
        const taskPromise = prev.then(async () => {
            const results = [];
            for (const kind of kinds) {
                if (this.getEpoch(ctx.saveKey) !== startEpoch) {
                    results.push({ kind, ran: false, summary: '存档已退回或重写，过期后勤任务已取消', discarded: true });
                    await this.logBg(ctx.saveDir, { kind, turn: ctx.turn, discarded: true, reason: 'epoch_changed' });
                    continue;
                }
                const ac = new AbortController();
                this.active.set(ctx.saveKey, {
                    info: { kind, startedAt: new Date().toISOString(), turn: ctx.turn },
                    abort: ac,
                });
                try {
                    const r = await this.runSingleGuarded(ctx, kind, startEpoch, ac.signal, Boolean(opts.force));
                    results.push({ kind, ...r });
                    await this.logBg(ctx.saveDir, { kind, turn: ctx.turn, ...r });
                }
                catch (err) {
                    const msg = err?.message || String(err);
                    results.push({ kind, ran: false, summary: `失败：${msg}` });
                    await this.logBg(ctx.saveDir, { kind, turn: ctx.turn, error: msg });
                }
                finally {
                    if (this.active.get(ctx.saveKey)?.abort === ac) {
                        this.active.delete(ctx.saveKey);
                    }
                }
            }
            return results;
        });
        this.tailPromises.set(ctx.saveKey, taskPromise.then(() => undefined, () => undefined));
        return taskPromise;
    }
    async runSingleGuarded(ctx, kind, startEpoch, signal, force) {
        return this.mutex.runExclusive(ctx.saveKey, async () => {
            if (this.getEpoch(ctx.saveKey) !== startEpoch || signal.aborted) {
                return { ran: false, summary: '写盘前检测到存档版本已变动，已丢弃防幽灵脏写', discarded: true };
            }
            switch (kind) {
                case 'dream':
                    return maybeRunDream({
                        saveDir: ctx.saveDir,
                        turn: ctx.turn,
                        force,
                        userDirs: ctx.userDirs,
                        userNarramemRoot: ctx.userNarramemRoot,
                        targetOverride: ctx.targetOverride,
                        signal,
                    });
                case 'compact':
                    return maybeRunCompact({
                        saveDir: ctx.saveDir,
                        force,
                        userDirs: ctx.userDirs,
                        userNarramemRoot: ctx.userNarramemRoot,
                        targetOverride: ctx.targetOverride,
                        signal,
                    });
                case 'tidy':
                    return maybeRunTidy({
                        saveDir: ctx.saveDir,
                        turn: ctx.turn,
                        force,
                        userDirs: ctx.userDirs,
                        userNarramemRoot: ctx.userNarramemRoot,
                        targetOverride: ctx.targetOverride,
                        signal,
                    });
                case 'persona':
                    return maybeRunPersonaUpgrade({
                        saveDir: ctx.saveDir,
                        userRole: ctx.userRole,
                        force,
                        userDirs: ctx.userDirs,
                        userNarramemRoot: ctx.userNarramemRoot,
                        targetOverride: ctx.targetOverride,
                        signal,
                    });
                case 'advance':
                    return maybeRunAdvance({
                        saveDir: ctx.saveDir,
                        worldDir: ctx.worldDir,
                        turn: ctx.turn,
                        userRole: ctx.userRole,
                        force,
                        userDirs: ctx.userDirs,
                        userNarramemRoot: ctx.userNarramemRoot,
                        targetOverride: ctx.targetOverride,
                        signal,
                    });
                case 'offwriter':
                    return maybeRunOffwriter({
                        saveDir: ctx.saveDir,
                        worldDir: ctx.worldDir,
                        turn: ctx.turn,
                        userRole: ctx.userRole,
                        force,
                        userDirs: ctx.userDirs,
                        userNarramemRoot: ctx.userNarramemRoot,
                        targetOverride: ctx.targetOverride,
                        signal,
                    });
            }
        });
    }
}
//# sourceMappingURL=logistics-queue.js.map