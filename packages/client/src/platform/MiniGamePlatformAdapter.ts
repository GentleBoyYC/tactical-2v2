import type { IWebSocketAdapter, PlatformAdapter, ViewportSize } from './PlatformAdapter.js';

interface MiniGameGlobal {
  getSystemInfoSync(): { windowWidth: number; windowHeight: number; pixelRatio?: number };
  onWindowResize?(cb: () => void): void;
  offWindowResize?(cb: () => void): void;
  getStorageSync?(key: string): string;
  setStorageSync?(key: string, value: string): void;
  connectSocket(opts: { url: string }): {
    send(opts: { data: string }): void;
    close(opts?: { code?: number; reason?: string }): void;
    onOpen(cb: () => void): void;
    onMessage(cb: (res: { data: string | ArrayBuffer }) => void): void;
    onClose(cb: (res: { code?: number; reason?: string }) => void): void;
    onError(cb: (err: unknown) => void): void;
  };
}

class MiniGameWebSocketAdapter implements IWebSocketAdapter {
  private readonly socketTask: ReturnType<MiniGameGlobal['connectSocket']>;

  constructor(api: MiniGameGlobal, url: string) {
    this.socketTask = api.connectSocket({ url });
  }

  send(data: string): void {
    this.socketTask.send({ data });
  }

  close(): void {
    this.socketTask.close({});
  }

  onOpen(cb: () => void): void {
    this.socketTask.onOpen(cb);
  }

  onMessage(cb: (data: string) => void): void {
    this.socketTask.onMessage((res) => {
      if (typeof res.data === 'string') cb(res.data);
    });
  }

  onClose(cb: (code: number, reason: string) => void): void {
    this.socketTask.onClose((res) => cb(res.code ?? 1000, res.reason ?? ''));
  }

  onError(cb: (err: unknown) => void): void {
    this.socketTask.onError(cb);
  }
}

/**
 * 微信小游戏 (wx) / 抖音小游戏 (tt) 轻量化平台适配实现：
 * 后续迁移至小游戏容器时，仅需在 main.ts 中将 WebPlatformAdapter 替换为本类即可，
 * 业务玩法、Three.js 渲染与联机同步无需改动。
 */
export class MiniGamePlatformAdapter implements PlatformAdapter {
  readonly name: 'wechat_minigame' | 'bytedance_minigame';
  private readonly api: MiniGameGlobal;

  constructor(runtime: 'wechat_minigame' | 'bytedance_minigame' = 'wechat_minigame') {
    this.name = runtime;
    const g = globalThis as unknown as { wx?: MiniGameGlobal; tt?: MiniGameGlobal };
    const api = runtime === 'wechat_minigame' ? g.wx : g.tt;
    if (!api) {
      throw new Error(`Mini-game runtime API (${runtime}) is not available on globalThis`);
    }
    this.api = api;
  }

  getViewportSize(): ViewportSize {
    const info = this.api.getSystemInfoSync();
    return {
      width: Math.max(320, info.windowWidth),
      height: Math.max(240, info.windowHeight),
      dpr: Math.min(info.pixelRatio ?? 1, 1.5),
    };
  }

  onResize(cb: () => void): () => void {
    this.api.onWindowResize?.(cb);
    return () => this.api.offWindowResize?.(cb);
  }

  supportsTouch(): boolean {
    return true;
  }

  getStorageItem(key: string): string | null {
    try {
      const val = this.api.getStorageSync?.(key);
      return val ? val : null;
    } catch {
      return null;
    }
  }

  setStorageItem(key: string, value: string): void {
    try {
      this.api.setStorageSync?.(key, value);
    } catch {
      // ignore storage quota errors
    }
  }

  createWebSocket(url: string): IWebSocketAdapter {
    return new MiniGameWebSocketAdapter(this.api, url);
  }

  createAudioContext(): AudioContext | null {
    const g = globalThis as unknown as {
      wx?: { createWebAudioContext?: () => AudioContext };
      tt?: { createWebAudioContext?: () => AudioContext };
    };
    const creator =
      this.name === 'wechat_minigame'
        ? g.wx?.createWebAudioContext
        : g.tt?.createWebAudioContext;
    return creator ? creator() : null;
  }
}
