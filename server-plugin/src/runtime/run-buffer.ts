import type { StreamEvent } from '@narramem/shared';

const RUN_TTL_MS = 30 * 60 * 1000;

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type StreamEventInput = DistributiveOmit<StreamEvent, 'seq'>;

/**
 * 后台异步生成任务事件缓冲器（1:1 移植新酒馆 `Run`）：
 * - 每条事件分配单调递增 seq；
 * - 支持多端/手机锁屏断线后携带 `cursor` 通过 `/follow` 无缝续接；
 * - 任务结束后在内存保留 30 分钟供延迟回拉，超时自动释放。
 */
export class RunBuffer {
  readonly id: string;
  readonly saveKey: string;
  readonly events: StreamEvent[] = [];
  private seq = 0;
  private finished = false;
  private waiters: Array<() => void> = [];
  private abortController = new AbortController();
  private cleanupTimer?: NodeJS.Timeout;

  constructor(id: string, saveKey: string) {
    this.id = id;
    this.saveKey = saveKey;
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  abort(): void {
    this.abortController.abort();
  }

  push(event: StreamEventInput): StreamEvent {
    const stamped = { ...event, seq: ++this.seq } as StreamEvent;
    this.events.push(stamped);
    this.notifyWaiters();
    return stamped;
  }

  finish(onExpire?: () => void): void {
    if (this.finished) return;
    this.finished = true;
    this.notifyWaiters();
    if (onExpire) {
      this.cleanupTimer = setTimeout(onExpire, RUN_TTL_MS);
      this.cleanupTimer.unref?.();
    }
  }

  dispose(): void {
    if (this.cleanupTimer) clearTimeout(this.cleanupTimer);
    this.abort();
    this.finished = true;
    this.notifyWaiters();
  }

  private notifyWaiters(): void {
    const list = this.waiters.splice(0);
    for (const fn of list) fn();
  }

  async *subscribe(afterSeq = 0, pingMs = 25_000): AsyncGenerator<StreamEvent> {
    let idx = this.events.findIndex((e) => e.seq > afterSeq);
    if (idx < 0) idx = this.events.length;

    while (true) {
      while (idx < this.events.length) {
        yield this.events[idx++]!;
      }
      if (this.finished) break;

      let pingFired = false;
      await new Promise<void>((resolve) => {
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
