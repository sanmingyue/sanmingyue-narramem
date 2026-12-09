/**
 * M10/M09 双轨音频引擎（BGM 背景音乐 + Ambient 环境音效）：
 * - 优雅承接酒馆助手最高频且零副作用的沉浸音频能力；
 * - 支持音量调节、全局静音、循环模式切换，与沙箱 `window.酒馆.声音` 直连。
 */

export type AudioChannel = 'bgm' | 'ambient';

export interface AudioTrack {
  url: string;
  title?: string;
}

export interface AudioChannelSettings {
  volume: number; // 0..100
  muted: boolean;
  mode: 'repeat_one' | 'repeat_all' | 'shuffle' | 'play_one_and_stop';
}

class DualTrackAudioEngine {
  private readonly players: Record<AudioChannel, HTMLAudioElement> = {
    bgm: new Audio(),
    ambient: new Audio(),
  };
  private readonly lists: Record<AudioChannel, AudioTrack[]> = {
    bgm: [],
    ambient: [],
  };
  private readonly settings: Record<AudioChannel, AudioChannelSettings> = {
    bgm: { volume: 45, muted: false, mode: 'repeat_all' },
    ambient: { volume: 60, muted: false, mode: 'repeat_one' },
  };
  private globalMuted = false;

  constructor() {
    for (const ch of ['bgm', 'ambient'] as const) {
      const el = this.players[ch];
      el.volume = this.settings[ch].volume / 100;
      el.addEventListener('ended', () => this.onEnded(ch));
    }
  }

  private onEnded(ch: AudioChannel) {
    const cfg = this.settings[ch];
    const list = this.lists[ch];
    if (cfg.mode === 'play_one_and_stop' || list.length === 0) return;
    if (cfg.mode === 'repeat_one') {
      this.players[ch].currentTime = 0;
      void this.players[ch].play().catch(() => {});
      return;
    }
    const cur = this.players[ch].src;
    const idx = list.findIndex((t) => cur.endsWith(t.url));
    const nextIdx =
      cfg.mode === 'shuffle'
        ? Math.floor(Math.random() * list.length)
        : (idx + 1) % list.length;
    const next = list[nextIdx];
    if (next) this.play(ch, next);
  }

  play(ch: AudioChannel, track: AudioTrack | string) {
    const item = typeof track === 'string' ? { url: track } : track;
    if (!item?.url) return;
    const el = this.players[ch];
    if (el.src !== item.url) el.src = item.url;
    el.muted = this.globalMuted || this.settings[ch].muted;
    el.volume = Math.min(1, Math.max(0, this.settings[ch].volume / 100));
    void el.play().catch(() => {});
  }

  pause(ch: AudioChannel) {
    this.players[ch].pause();
  }

  setList(ch: AudioChannel, list: AudioTrack[]) {
    this.lists[ch] = Array.isArray(list) ? list.filter((x) => x && x.url) : [];
  }

  updateSettings(ch: AudioChannel, patch: Partial<AudioChannelSettings>) {
    this.settings[ch] = { ...this.settings[ch], ...patch };
    const el = this.players[ch];
    el.muted = this.globalMuted || this.settings[ch].muted;
    el.volume = Math.min(1, Math.max(0, this.settings[ch].volume / 100));
  }

  setGlobalMuted(muted: boolean) {
    this.globalMuted = muted;
    for (const ch of ['bgm', 'ambient'] as const) {
      this.players[ch].muted = muted || this.settings[ch].muted;
    }
  }

  isGlobalMuted(): boolean {
    return this.globalMuted;
  }
}

export const audioEngine = new DualTrackAudioEngine();
