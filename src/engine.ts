/**
 * 主线程音频引擎：AudioContext 建图 + worklet 生命周期 + 状态推送。
 *
 * 状态通过 SharedArrayBuffer 零拷贝共享（服务器需发 COOP/COEP 头）：
 * 飞行模拟每帧直接写共享内存，worklet 在音频线程读，无 postMessage 抖动。
 *
 * 信号链：
 *   PigeonWhistleProcessor(AudioWorkletNode, 双声道)
 *     → DynamicsCompressor（防爆音第二道保险）
 *     → 主增益 → 分析器 → destination
 */
import { tubeFrequency } from './acoustics.js';
import { stampFrame, writePigeon, STATE_BUFFER_SIZE } from './state-buffer.js';
import type { PigeonState, WhistleSpec } from './types.js';
import { MAX_PIGEONS } from './types.js';

export interface WorkletTube {
  baseFreq: number;
  threshold: number;
  gain: number;
}
export interface WorkletWhistle {
  id: string;
  tubes: WorkletTube[];
}

export interface MeterReading {
  rms: number;
  peak: number;
}

export function isCrossOriginIsolated(): boolean {
  return typeof self !== 'undefined' && (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
}

export class WhistleEngine {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private analyser: AnalyserNode | null = null;
  private stateBuffer: Float32Array;
  private shared: SharedArrayBuffer;
  private whistles: WorkletWhistle[] = [];
  private count = 0;
  private frame = 0;
  private meterCb: ((m: MeterReading) => void) | null = null;
  private previewId = 0;

  constructor() {
    this.shared = new SharedArrayBuffer(STATE_BUFFER_SIZE * Float32Array.BYTES_PER_ELEMENT);
    this.stateBuffer = new Float32Array(this.shared);
  }

  /** 必须在用户手势里调用 */
  async ensureStarted(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return;
    }
    if (!isCrossOriginIsolated()) {
      throw new Error('需要跨源隔离环境（COOP/COEP）才能使用 SharedArrayBuffer，请通过本项目的 server.mjs 打开页面。');
    }
    const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    // 根目录直跑时 worklet 在 src/ 下；构建产物里与 main.js 同级
    const workletUrl = new URL('.', import.meta.url).pathname.includes('/dist/')
      ? './worklet/pigeon-worklet.js'
      : './src/worklet/pigeon-worklet.js';
    await ctx.audioWorklet.addModule(workletUrl);

    const node = new AudioWorkletNode(ctx, 'pigeon-whistle-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    // 防爆音第二道保险：柔和压缩
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.knee.value = 18;
    compressor.ratio.value = 8;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.22;

    const master = ctx.createGain();
    master.gain.value = 0.9;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;

    node.connect(compressor);
    compressor.connect(master);
    master.connect(analyser);
    analyser.connect(ctx.destination);
    node.port.onmessage = (e: MessageEvent) => {
      if (e.data?.type === 'meter' && this.meterCb) {
        this.meterCb({ rms: e.data.rms as number, peak: e.data.peak as number });
      }
    };

    this.ctx = ctx;
    this.node = node;
    this.analyser = analyser;

    // 共享内存交给 worklet（SharedArrayBuffer 的 transfer 不会分离，两边都可访问）
    node.port.postMessage({ type: 'state-buffer', buffer: this.shared });
    if (this.count > 0) this.pushConfiguration();
  }

  /** 把鸽哨形制（含每管物理频率）下发给 worklet */
  configureFlock(whistles: WhistleSpec[], count: number): void {
    this.whistles = whistles.map((w) => ({
      id: w.id,
      tubes: w.tubes.map((t) => ({
        baseFreq: tubeFrequency(t),
        threshold: t.threshold,
        gain: t.gain,
      })),
    }));
    this.count = Math.min(count, MAX_PIGEONS);
    this.pushConfiguration();
  }

  private pushConfiguration(): void {
    if (!this.node) return;
    // worklet 按下标取哨；鸽群里同形制的鸽子共享一份定义
    const perPigeon: WorkletWhistle[] = [];
    for (let i = 0; i < this.count; i++) {
      perPigeon.push(this.whistles[i % Math.max(1, this.whistles.length)]);
    }
    this.node.port.postMessage({ type: 'configure', whistles: perPigeon, count: this.count });
  }

  /** 每帧（~30Hz）写入鸽群状态 */
  publishStates(states: PigeonState[]): void {
    const n = Math.min(states.length, MAX_PIGEONS);
    for (let i = 0; i < n; i++) {
      const s = states[i];
      writePigeon(this.stateBuffer, i, {
        gate: s.gate,
        wind: s.wind,
        threshold: s.threshold,
        turbulence: s.turbulence,
        alignment: s.alignment,
        bank: s.bank,
        pan: s.pan,
        depth: s.depth,
        gust: s.gust,
        takeoff: 0,
      });
    }
    this.frame++;
    stampFrame(this.stateBuffer, n, this.frame);
  }

  /** 全部停飞：把计数清零并静音所有门控 */
  silence(): void {
    this.stateBuffer.fill(0);
    stampFrame(this.stateBuffer, 0, ++this.frame);
  }

  setMasterGain(v: number): void {
    const p = this.node?.parameters.get('masterGain');
    if (p && this.ctx) p.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }

  setBreathAmount(v: number): void {
    const p = this.node?.parameters.get('breathAmount');
    if (p && this.ctx) p.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  onMeter(cb: (m: MeterReading) => void): void {
    this.meterCb = cb;
  }

  getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  /**
   * 设计页单管试听：不走 worklet，用一只小振荡器+噪声走相同信号特征，
   * 避免为试听重建整群配置。风的扫速曲线模拟"由弱渐强→保持→渐熄"。
   */
  async previewTube(whistle: WhistleSpec, tubeId: string | null, windSpeed: number, duration = 2.6): Promise<void> {
    await this.ensureStarted();
    const ctx = this.ctx!;
    const id = ++this.previewId;
    const tubes = tubeId === null ? whistle.tubes : whistle.tubes.filter((t) => t.id === tubeId);
    const t0 = ctx.currentTime + 0.05;
    const sources: { stop: () => void }[] = [];

    for (const tube of tubes) {
      const freq = tubeFrequency(tube);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const osc2 = ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.value = freq * 2;
      const g2 = ctx.createGain();
      g2.gain.value = 0.18;

      // 风从门槛下方扫上来再落回去，包络与 worklet 的起熄曲线近似
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(tube.gain * 0.22, t0 + 0.35);
      env.gain.setTargetAtTime(tube.gain * 0.22, t0 + 0.35, 0.4);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

      // 风推音高：最多 +0.5 半音
      const push = Math.max(0, windSpeed - tube.threshold) * 0.12;
      osc.frequency.setValueAtTime(freq, t0);
      osc.frequency.linearRampToValueAtTime(freq * Math.pow(2, push / 12), t0 + duration * 0.5);
      osc2.frequency.setValueAtTime(freq * 2, t0);
      osc2.frequency.linearRampToValueAtTime(freq * 2 * Math.pow(2, push / 12), t0 + duration * 0.5);

      // 气声
      const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
      const noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = freq;
      bp.Q.value = 1.2;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t0);
      ng.gain.exponentialRampToValueAtTime(0.05, t0 + 0.4);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

      osc.connect(env);
      osc2.connect(g2);
      g2.connect(env);
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(env);
      env.connect(ctx.destination);

      osc.start(t0);
      osc2.start(t0);
      noise.start(t0);
      const stopAt = t0 + duration + 0.1;
      osc.stop(stopAt);
      osc2.stop(stopAt);
      noise.stop(stopAt);
      sources.push({
        stop: () => {
          try { osc.stop(); } catch { /* 已停止 */ }
          try { osc2.stop(); } catch { /* 已停止 */ }
          try { noise.stop(); } catch { /* 已停止 */ }
        },
      });
    }

    window.setTimeout(() => {
      if (this.previewId === id) return;
      sources.forEach((s) => s.stop());
    }, (duration + 0.3) * 1000);
  }

  stopPreviews(): void {
    this.previewId++;
  }
}
