import type { IWebSocketAdapter, PlatformAdapter, ViewportSize } from './PlatformAdapter.js';

class BrowserWebSocketAdapter implements IWebSocketAdapter {
  private readonly ws: WebSocket;

  constructor(url: string) {
    this.ws = new WebSocket(url);
  }

  send(data: string): void {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(data);
    }
  }

  close(): void {
    this.ws.close();
  }

  onOpen(cb: () => void): void {
    this.ws.addEventListener('open', () => cb());
  }

  onMessage(cb: (data: string) => void): void {
    this.ws.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') cb(ev.data);
    });
  }

  onClose(cb: (code: number, reason: string) => void): void {
    this.ws.addEventListener('close', (ev) => cb(ev.code, ev.reason));
  }

  onError(cb: (err: unknown) => void): void {
    this.ws.addEventListener('error', (err) => cb(err));
  }
}

export class WebPlatformAdapter implements PlatformAdapter {
  readonly name = 'web' as const;

  getViewportSize(): ViewportSize {
    return {
      width: Math.max(320, window.innerWidth),
      height: Math.max(240, window.innerHeight),
      dpr: Math.min(window.devicePixelRatio || 1, 1.5),
    };
  }

  onResize(cb: () => void): () => void {
    window.addEventListener('resize', cb);
    return () => window.removeEventListener('resize', cb);
  }

  supportsTouch(): boolean {
    return 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  }

  getStorageItem(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  setStorageItem(key: string, value: string): void {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // 隐私模式或无权限时静默忽略
    }
  }

  createWebSocket(url: string): IWebSocketAdapter {
    return new BrowserWebSocketAdapter(url);
  }

  createAudioContext(): AudioContext | null {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    return new AudioCtx();
  }

  supportsFullscreen(): boolean {
    const doc = document as Document & { webkitFullscreenEnabled?: boolean };
    return Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
  }

  isFullscreen(): boolean {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
  }

  async setFullscreen(enabled: boolean): Promise<boolean> {
    try {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (enabled) {
        if (!this.isFullscreen()) {
          if (el.requestFullscreen) {
            await el.requestFullscreen();
          } else if (el.webkitRequestFullscreen) {
            await el.webkitRequestFullscreen();
          }
        }
      } else if (this.isFullscreen()) {
        if (doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        }
      }
    } catch {
      // 浏览器策略或自动化环境拒绝时静默降级
    }
    return this.isFullscreen();
  }

  onFullscreenChange(cb: (isFullscreen: boolean) => void): () => void {
    const handler = () => cb(this.isFullscreen());
    document.addEventListener('fullscreenchange', handler);
    document.addEventListener('webkitfullscreenchange', handler);
    return () => {
      document.removeEventListener('fullscreenchange', handler);
      document.removeEventListener('webkitfullscreenchange', handler);
    };
  }
}
