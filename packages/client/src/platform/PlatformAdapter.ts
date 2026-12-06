export interface ViewportSize {
  width: number;
  height: number;
  dpr: number;
}

export interface IWebSocketAdapter {
  send(data: string): void;
  close(): void;
  onOpen(cb: () => void): void;
  onMessage(cb: (data: string) => void): void;
  onClose(cb: (code: number, reason: string) => void): void;
  onError(cb: (err: unknown) => void): void;
}

/**
 * 轻量化平台适配抽象层：隔离 DOM / Storage / WebSocket / AudioContext，
 * 以便后续一键适配微信小游戏 (wx.*) 或抖音小游戏 (tt.*)
 */
export interface PlatformAdapter {
  readonly name: 'web' | 'wechat_minigame' | 'bytedance_minigame';
  getViewportSize(): ViewportSize;
  onResize(cb: () => void): () => void;
  supportsTouch(): boolean;
  getStorageItem(key: string): string | null;
  setStorageItem(key: string, value: string): void;
  createWebSocket(url: string): IWebSocketAdapter;
  createAudioContext(): AudioContext | null;
  supportsFullscreen?(): boolean;
  isFullscreen?(): boolean;
  setFullscreen?(enabled: boolean): Promise<boolean>;
  onFullscreenChange?(cb: (isFullscreen: boolean) => void): () => void;
}
