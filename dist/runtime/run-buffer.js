const RUN_TTL_MS = 30 * 60 * 1000;
/**
 * 后台异步生成任务事件缓冲器（1:1 移植新酒馆 `Run`）：
 * - 每条事件分配单调递增 seq；
 * - 支持多端/手机锁屏断线后携带 `cursor` 通过 `/follow` 无缝续接；
 * - 任务结束后在内存保留 30 分钟供延迟回拉，超时自动释放。
 */
export class RunBuffer {
    id;
    saveKey;
    events = [];
    seq = 0;
    finished = false;
    waiters = [];
    abortController = new AbortController();
    cleanupTimer;
    constructor(id, saveKey) {
        this.id = id;
        this.saveKey = saveKey;
    }
    get signal() {
        return this.abortController.signal;
    }
    get isFinished() {
        return this.finished;
    }
    abort() {
        this.abortController.abort();
    }
    push(event) {
        const stamped = { ...event, seq: ++this.seq };
        this.events.push(stamped);
        this.notifyWaiters();
        return stamped;
    }
    finish(onExpire) {
        if (this.finished)
            return;
        this.finished = true;
        this.notifyWaiters();
        if (onExpire) {
            this.cleanupTimer = setTimeout(onExpire, RUN_TTL_MS);
            this.cleanupTimer.unref?.();
        }
    }
    dispose() {
        if (this.cleanupTimer)
            clearTimeout(this.cleanupTimer);
        this.abort();
        this.finished = true;
        this.notifyWaiters();
    }
    notifyWaiters() {
        const list = this.waiters.splice(0);
        for (const fn of list)
            fn();
    }
    async *subscribe(afterSeq = 0, pingMs = 25_000) {
        let idx = this.events.findIndex((e) => e.seq > afterSeq);
        if (idx < 0)
            idx = this.events.length;
        while (true) {
            while (idx < this.events.length) {
                yield this.events[idx++];
            }
            if (this.finished)
                break;
            let pingFired = false;
            await new Promise((resolve) => {
                const timer = setTimeout(() => {
                    pingFired = true;
                    resolve();
                }, pingMs);
                const wake = () => {
                    clearTimeout(timer);
                    resolve();
                };
                this.waiters.push(wake);
            });
            if (pingFired && !this.finished && idx >= this.events.length) {
                yield { seq: this.seq, type: 'ping', ts: Date.now() };
            }
        }
    }
}
//# sourceMappingURL=run-buffer.js.map