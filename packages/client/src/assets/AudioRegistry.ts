import type { PlatformAdapter } from '../platform/PlatformAdapter.js';

export type AudioCueId =
  | 'fire_assault_rifle'
  | 'fire_smg'
  | 'fire_dmr'
  | 'reload_start'
  | 'reload_done'
  | 'hit_confirm'
  | 'kill_confirm'
  | 'flesh_hit'
  | 'cover_hit'
  | 'damage_taken'
  | 'mortar_deploy'
  | 'mortar_launch'
  | 'mortar_whistle'
  | 'mortar_explode'
  | 'spotter_ping'
  | 'smoke_pop'
  | 'beacon_scan'
  | 'cover_deploy'
  | 'roll_dash'
  | 'footstep_0'
  | 'footstep_1'
  | 'ui_click'
  | 'capture_tick';

export type AudioSynthFallback = (
  ctx: AudioContext,
  destination: AudioNode,
  volume: number,
  startTime: number
) => void;

/**
 * 音效解耦注册表（商业级 3D 空间声场 + 动态限幅 + 预加载缓存）：
 * - 内置主输出动态限幅器 (DynamicsCompressorNode)，高射速连发与多点爆炸绝不爆音
 * - 支持基于监听者世界坐标的距离衰减 + StereoPanner 左右声道定位（听声辨位）
 * - 支持随机音高微调 (pitchJitter) 与 pre-unlock 二进制预缓存
 */
export class AudioRegistry {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterOutput: AudioNode | null = null;
  private readonly buffers = new Map<AudioCueId, AudioBuffer>();
  private readonly rawBytes = new Map<AudioCueId, ArrayBuffer>();
  private readonly fetchPromises = new Map<AudioCueId, Promise<void>>();
  private readonly pendingUrls = new Map<AudioCueId, string>();
  private readonly synths = new Map<AudioCueId, AudioSynthFallback>();
  private readonly lastScheduledAt = new Map<AudioCueId, number>();
  private muted = false;
  private masterVolume = 0.85;
  private listenerX = 0;
  private listenerZ = 0;

  constructor(private readonly platform: PlatformAdapter) {}

  setListenerPose(x: number, z: number): void {
    this.listenerX = x;
    this.listenerZ = z;
  }

  unlock(): void {
    if (!this.ctx) {
      this.ctx = this.platform.createAudioContext();
      if (this.ctx) {
        const gain = this.ctx.createGain();
        gain.gain.value = this.muted ? 0 : this.masterVolume;

        const compressor = this.ctx.createDynamicsCompressor();
        compressor.threshold.value = -14;
        compressor.knee.value = 18;
        compressor.ratio.value = 8;
        compressor.attack.value = 0.002;
        compressor.release.value = 0.12;
        gain.connect(compressor);
        compressor.connect(this.ctx.destination);
        this.masterGain = gain;
        this.masterOutput = gain;

        for (const [cue, url] of this.pendingUrls.entries()) {
          void this.ensureDecoded(cue, url);
        }
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    if (this.masterGain) {
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
    }
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain) {
      this.masterGain.gain.value = muted ? 0 : this.masterVolume;
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  registerAudioAsset(cue: AudioCueId, url: string): void {
    this.pendingUrls.set(cue, url);
    if (this.ctx) {
      void this.ensureDecoded(cue, url);
    }
  }

  registerSynthFallback(cue: AudioCueId, fn: AudioSynthFallback): void {
    this.synths.set(cue, fn);
  }

  getRegisteredAssetCount(): number {
    return this.pendingUrls.size;
  }

  /**
   * 首屏预拉取所有外部真实音频流并存入内存（无需等待浏览器手势解锁 AudioContext）
   */
  async preloadAssets(onStep?: (cue: AudioCueId) => void): Promise<void> {
    const jobs: Array<Promise<void>> = [];
    for (const [cue, url] of this.pendingUrls.entries()) {
      const p = this.prefetchUrl(cue, url).finally(() => onStep?.(cue));
      jobs.push(p);
    }
    await Promise.all(jobs);
  }

  private prefetchUrl(cue: AudioCueId, url: string): Promise<void> {
    if (this.rawBytes.has(cue) || this.buffers.has(cue)) return Promise.resolve();
    const existing = this.fetchPromises.get(cue);
    if (existing) return existing;

    const p = (async () => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) return;
        const arr = await resp.arrayBuffer();
        this.rawBytes.set(cue, arr);
        if (this.ctx && !this.buffers.has(cue)) {
          await this.decodeCachedBytes(cue);
        }
      } catch {
        // 离线或资源未部署时保留程序化合成兜底
      }
    })();
    this.fetchPromises.set(cue, p);
    return p;
  }

  private async decodeCachedBytes(cue: AudioCueId): Promise<void> {
    if (!this.ctx || this.buffers.has(cue)) return;
    const raw = this.rawBytes.get(cue);
    if (!raw) return;
    try {
      const buf = await this.ctx.decodeAudioData(raw.slice(0));
      this.buffers.set(cue, buf);
    } catch {
      // ignore decode failure
    }
  }

  private async ensureDecoded(cue: AudioCueId, url: string): Promise<void> {
    if (this.buffers.has(cue)) return;
    await this.prefetchUrl(cue, url);
    await this.decodeCachedBytes(cue);
  }

  /**
   * 3D 俯视角空间化音效播放：按声源距相机监听点距离做指数衰减，并自动左右声道定位
   */
  playAt(
    cue: AudioCueId,
    worldX: number,
    worldZ: number,
    volume = 0.6,
    delaySec = 0,
    pitchJitter = 0.08
  ): void {
    const dx = worldX - this.listenerX;
    const dz = worldZ - this.listenerZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 30) return;

    const distAtten = 1 / (1 + Math.pow(dist / 10.5, 1.8));
    const finalVol = volume * distAtten;
    if (finalVol < 0.03) return;

    const pan = Math.max(-0.88, Math.min(0.88, dx / 13.5));
    this.playInternal(cue, finalVol, delaySec, pan, pitchJitter);
  }

  play(cue: AudioCueId, volume = 0.6, delaySec = 0, pitchJitter = 0): void {
    this.playInternal(cue, volume, delaySec, 0, pitchJitter);
  }

  private playInternal(
    cue: AudioCueId,
    volume: number,
    delaySec: number,
    pan: number,
    pitchJitter: number
  ): void {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || !this.masterOutput) return;

    const startTime = this.ctx.currentTime + Math.max(0, Math.min(0.25, delaySec));
    const prev = this.lastScheduledAt.get(cue) ?? -1;
    // 防止同帧多发包重叠触发产生爆音（最小间隔 28ms）
    const safeStart = prev >= 0 && startTime < prev + 0.028 ? prev + 0.028 : startTime;
    if (safeStart - this.ctx.currentTime > 0.28) {
      return;
    }
    this.lastScheduledAt.set(cue, safeStart);

    let dest: AudioNode = this.masterOutput;
    if (Math.abs(pan) > 0.04 && typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      panner.connect(this.masterOutput);
      dest = panner;
    }

    const buf = this.buffers.get(cue);
    if (buf) {
      const src = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      gain.gain.value = volume;
      src.buffer = buf;
      if (pitchJitter > 0) {
        src.playbackRate.value = 1 + (Math.random() - 0.5) * pitchJitter;
      }
      src.connect(gain);
      gain.connect(dest);
      src.start(safeStart);
      return;
    }

    const synth = this.synths.get(cue);
    if (synth) {
      synth(this.ctx, dest, volume, safeStart);
    }
  }
}
