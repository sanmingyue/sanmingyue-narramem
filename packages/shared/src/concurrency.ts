export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(Math.floor(limit || 1), items.length));
  const out = new Array<R>(items.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      out[idx] = await fn(items[idx]!, idx);
    }
  }

  await Promise.all(Array.from({ length: cap }, () => worker()));
  return out;
}

export class KeyedMutex {
  private readonly queues = new Map<string, Promise<void>>();

  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prev.then(() => gate);
    this.queues.set(key, chain);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(key) === chain) {
        this.queues.delete(key);
      }
    }
  }

  isLocked(key: string): boolean {
    return this.queues.has(key);
  }
}

export type NarramemEventMap = {
  'turn:written': { userHandle: string; saveId: string; turn: number; tier: number; text: string };
  'turn:redo': { userHandle: string; saveId: string; turn: number };
  'state:landed': {
    userHandle: string;
    saveId: string;
    turn: number;
    tier: number;
    seenWorldFiles: string[];
    saveDir?: string;
    worldDir?: string;
    userRole?: string;
    userNarramemRoot?: string;
    userDirs?: { root: string; [key: string]: string | undefined };
  };
  'archive:rewound': { userHandle: string; saveId: string; toTurn: number };
};

type Listener<T> = (payload: T) => void | Promise<void>;

export class TypedEventBus<Events extends Record<string, unknown> = NarramemEventMap> {
  private readonly handlers = new Map<keyof Events, Set<Listener<any>>>();

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.handlers.get(event);
    if (!set || set.size === 0) return;
    for (const fn of set) {
      try {
        const res = fn(payload);
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch((err) => {
            console.error(`[narramem:bus] listener error on ${String(event)}:`, err);
          });
        }
      } catch (err) {
        console.error(`[narramem:bus] sync listener error on ${String(event)}:`, err);
      }
    }
  }
}
