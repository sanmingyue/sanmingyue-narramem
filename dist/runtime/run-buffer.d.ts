import type { StreamEvent } from '@narramem/shared';
type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type StreamEventInput = DistributiveOmit<StreamEvent, 'seq'>;
/**
 * 后台异步生成任务事件缓冲器（1:1 移植新酒馆 `Run`）：
 * - 每条事件分配单调递增 seq；
 * - 支持多端/手机锁屏断线后携带 `cursor` 通过 `/follow` 无缝续接；
 * - 任务结束后在内存保留 30 分钟供延迟回拉，超时自动释放。
 */
export declare class RunBuffer {
    readonly id: string;
    readonly saveKey: string;
    readonly events: StreamEvent[];
    private seq;
    private finished;
    private waiters;
    private abortController;
    private cleanupTimer?;
    constructor(id: string, saveKey: string);
    get signal(): AbortSignal;
    get isFinished(): boolean;
    abort(): void;
    push(event: StreamEventInput): StreamEvent;
    finish(onExpire?: () => void): void;
    dispose(): void;
    private notifyWaiters;
    subscribe(afterSeq?: number, pingMs?: number): AsyncGenerator<StreamEvent>;
}
export {};
//# sourceMappingURL=run-buffer.d.ts.map