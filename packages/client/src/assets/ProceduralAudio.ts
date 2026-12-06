import type { AudioRegistry } from './AudioRegistry.js';

const noiseBufferCache = new WeakMap<AudioContext, AudioBuffer>();

function getSharedNoiseBuffer(ctx: AudioContext): AudioBuffer {
  let buf = noiseBufferCache.get(ctx);
  if (!buf) {
    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * 0.65));
    buf = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    noiseBufferCache.set(ctx, buf);
  }
  return buf;
}

function playNoiseBurst(
  ctx: AudioContext,
  destination: AudioNode,
  startTime: number,
  duration: number,
  filterFreq: number,
  filterType: BiquadFilterType,
  gainPeak: number
): void {
  const src = ctx.createBufferSource();
  src.buffer = getSharedNoiseBuffer(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(filterFreq, startTime);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(Math.max(0.001, gainPeak), startTime);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

  src.connect(filter);
  filter.connect(gain);
  gain.connect(destination);
  src.start(startTime);
  src.stop(startTime + duration + 0.01);
}

function playTone(
  ctx: AudioContext,
  destination: AudioNode,
  startTime: number,
  type: OscillatorType,
  startFreq: number,
  endFreq: number,
  duration: number,
  gainPeak: number
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(startFreq, startTime);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
  gain.gain.setValueAtTime(Math.max(0.001, gainPeak), startTime);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
  osc.connect(gain);
  gain.connect(destination);
  osc.start(startTime);
  osc.stop(startTime + duration + 0.01);
}

/**
 * 注册程序化 Web Audio API 合成音效（复用共享噪波缓冲区，高射速零堆内存分配）
 */
export function registerProceduralAudioDefaults(audio: AudioRegistry): void {
  audio.registerSynthFallback('fire_assault_rifle', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.085, 1600, 'bandpass', 0.25 * vol);
    playTone(ctx, dest, t, 'sawtooth', 190, 55, 0.075, 0.22 * vol);
  });

  audio.registerSynthFallback('fire_smg', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.05, 2500, 'bandpass', 0.19 * vol);
    playTone(ctx, dest, t, 'triangle', 260, 95, 0.045, 0.16 * vol);
  });

  audio.registerSynthFallback('fire_dmr', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.16, 1200, 'lowpass', 0.34 * vol);
    playTone(ctx, dest, t, 'sawtooth', 150, 38, 0.14, 0.3 * vol);
  });

  audio.registerSynthFallback('reload_start', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'square', 520, 310, 0.055, 0.12 * vol);
  });

  audio.registerSynthFallback('reload_done', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'triangle', 680, 940, 0.07, 0.15 * vol);
  });

  audio.registerSynthFallback('hit_confirm', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'sine', 1450, 820, 0.045, 0.18 * vol);
  });

  audio.registerSynthFallback('kill_confirm', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'triangle', 880, 1320, 0.12, 0.24 * vol);
  });

  audio.registerSynthFallback('mortar_deploy', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'square', 140, 240, 0.12, 0.22 * vol);
    playNoiseBurst(ctx, dest, t, 0.09, 800, 'lowpass', 0.2 * vol);
  });

  audio.registerSynthFallback('spotter_ping', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'sine', 1180, 1560, 0.09, 0.18 * vol);
  });

  audio.registerSynthFallback('mortar_launch', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'sine', 165, 52, 0.24, 0.35 * vol);
    playNoiseBurst(ctx, dest, t, 0.14, 480, 'lowpass', 0.22 * vol);
  });

  audio.registerSynthFallback('mortar_whistle', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'sine', 1100, 340, 0.55, 0.12 * vol);
  });

  audio.registerSynthFallback('mortar_explode', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.55, 620, 'lowpass', 0.52 * vol);
    playTone(ctx, dest, t, 'sine', 110, 26, 0.45, 0.42 * vol);
  });

  audio.registerSynthFallback('smoke_pop', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.35, 2200, 'highpass', 0.18 * vol);
  });

  audio.registerSynthFallback('beacon_scan', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'sine', 960, 1440, 0.16, 0.16 * vol);
  });

  audio.registerSynthFallback('cover_deploy', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'square', 220, 140, 0.11, 0.2 * vol);
  });

  audio.registerSynthFallback('roll_dash', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.14, 900, 'bandpass', 0.18 * vol);
  });

  audio.registerSynthFallback('capture_tick', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'sine', 660, 740, 0.06, 0.08 * vol);
  });

  audio.registerSynthFallback('flesh_hit', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.075, 950, 'lowpass', 0.28 * vol);
    playTone(ctx, dest, t, 'sine', 170, 62, 0.08, 0.24 * vol);
  });

  audio.registerSynthFallback('cover_hit', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'triangle', 1950, 920, 0.07, 0.2 * vol);
    playNoiseBurst(ctx, dest, t, 0.045, 3200, 'highpass', 0.14 * vol);
  });

  audio.registerSynthFallback('damage_taken', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'sawtooth', 120, 48, 0.14, 0.28 * vol);
    playNoiseBurst(ctx, dest, t, 0.1, 650, 'lowpass', 0.22 * vol);
  });

  audio.registerSynthFallback('footstep_0', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.045, 700, 'bandpass', 0.11 * vol);
  });

  audio.registerSynthFallback('footstep_1', (ctx, dest, vol, t) => {
    playNoiseBurst(ctx, dest, t, 0.045, 820, 'bandpass', 0.11 * vol);
  });

  audio.registerSynthFallback('ui_click', (ctx, dest, vol, t) => {
    playTone(ctx, dest, t, 'sine', 1120, 680, 0.032, 0.1 * vol);
  });
}
