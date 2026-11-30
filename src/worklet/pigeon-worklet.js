/**
 * 鸽哨实时合成 AudioWorklet。
 *
 * 设计要点（对应需求）：
 *  1. 每管的音高 = 亥姆霍兹共鸣频率（主线程按 V/A/L 预算好 baseFreq），
 *     风带来的音高偏移与慢颤音按"整只哨"统一施加 → 同哨各管音程始终不变；
 *     改某一管的 V/A/L 只换它自己的 baseFreq，其余管不受影响。
 *  2. 风速过门槛：软斜坡门控 + 指数 attack/release 包络，
 *     起声由弱渐强、熄声渐渐消失，绝不咔哒断。
 *  3. 风越大越响（gate 随富余风速增大），音高略微升高（每 m/s 0.12 半音）。
 *  4. 乱流 → 带通滤波噪声按比例混入，形成沙沙气声。
 *  5. 侧身/迎角偏离 → 有效风速衰减，声音一阵强一阵弱。
 *  6. 几十只鸽子：每只 tanh 软限 + 按 sqrt(N) 归一 + 总线 tanh，杜绝爆音。
 */
import {
  PITCH_WIND_SEMITONES_PER_MS,
  WOBBLE_DEPTH_SEMITONES,
  WOBBLE_RATE_MIN,
  WOBBLE_RATE_MAX,
  ATTACK_TAU,
  RELEASE_TAU,
  GATE_SOFT_WIDTH,
  BREATH_MAX_MIX,
  PER_BIRD_TANH_DRIVE,
} from './shared-constants.js';

const MAX_VOICES = 64;
const MAX_TUBES = 12;
const PIGEON_FIELDS = 10;
const GLOBAL_OFFSET = MAX_VOICES * PIGEON_FIELDS;
const GLOBAL_COUNT = GLOBAL_OFFSET;
const GLOBAL_FRAME = GLOBAL_OFFSET + 1;

// 状态缓冲字段下标（与 state-buffer.ts 的 FIELD 保持一致）
const F_GATE = 0;
const F_WIND = 1;
const F_THRESHOLD = 2;
const F_TURBULENCE = 3;
const F_ALIGNMENT = 4;
const F_BANK = 5;
const F_PAN = 6;
const F_DEPTH = 7;
const F_GUST = 8;

const TAU = Math.PI * 2;
const semitone = (s) => Math.pow(2, s / 12);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
/** 平滑斜坡系数：时间常数 tau 秒 */
const tauCoef = (tau, sampleRate) => Math.exp(-1 / (tau * sampleRate));

class TubeVoice {
  constructor() {
    this.baseFreq = 440;
    this.threshold = 4;
    this.gain = 1;
    this.phase = 0;
    this.env = 0;          // 指数包络 0..1
    this.noiseLP = 0;      // 噪声低通状态
    this.noiseBP = 0;      // 噪声带通状态
  }
}

class PigeonVoice {
  constructor() {
    this.active = false;
    this.tubeCount = 0;
    this.tubes = Array.from({ length: MAX_TUBES }, () => new TubeVoice());
    // 平滑后的控制量
    this.sGate = 0;
    this.sWind = 0;
    this.sTurb = 0;
    this.sAlign = 0;
    this.sPan = 0;
    this.sDepth = 0;
    this.sGust = 1;
    this.wobblePhase = 0;
    this.wobbleRate = 5;
    this.noiseState = 0;
    this.dcX = 0;
    this.dcY = 0;
  }
}

class PigeonWhistleProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'masterGain', defaultValue: 0.9, minValue: 0, maxValue: 2, automationRate: 'k-rate' },
      { name: 'breathAmount', defaultValue: 1, minValue: 0, maxValue: 2, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.voices = Array.from({ length: MAX_VOICES }, () => new PigeonVoice());
    this.stateBuffer = null;
    this.voiceCount = 0;
    // 总线 DC 去除（左右各一组状态）
    this.busDc = { xL: 0, yL: 0, xR: 0, yR: 0 };
    // 电平表（RMS 与峰值，每块更新一次，端口回传）
    this.meterAccum = 0;
    this.meterPeak = 0;
    this.meterSamples = 0;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'state-buffer') {
        // 主线程发来的是 SharedArrayBuffer，这里包成 Float32Array 视图
        this.stateBuffer = msg.buffer instanceof Float32Array ? msg.buffer : new Float32Array(msg.buffer);
      } else if (msg.type === 'configure') {
        this.applyConfig(msg.whistles, msg.count);
      } else if (msg.type === 'reset') {
        for (const v of this.voices) this.resetVoice(v);
      }
    };
  }

  resetVoice(v) {
    v.active = false;
    v.tubeCount = 0;
    v.sGate = v.sWind = v.sTurb = v.sAlign = 0;
    v.sPan = 0;
    v.sDepth = 0;
    v.sGust = 1;
    v.wobblePhase = 0;
    v.noiseState = 0;
    v.dcX = v.dcY = 0;
    for (const t of v.tubes) {
      t.env = 0;
      t.phase = 0;
      t.noiseLP = t.noiseBP = 0;
    }
  }

  /**
   * whistles: 每只鸽子一个 { tubes: [{baseFreq, threshold, gain}] }
   */
  applyConfig(whistles, count) {
    this.voiceCount = Math.min(count, MAX_VOICES);
    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      if (i >= this.voiceCount || !whistles[i]) {
        this.resetVoice(v);
        continue;
      }
      const spec = whistles[i];
      const wasActive = v.active;
      v.active = true;
      v.tubeCount = Math.min(spec.tubes.length, MAX_TUBES);
      // 颤音相位/速率只在首次分配时随机；热更新（如设计页拖滑块）保留，
      // 否则每帧重配会让振荡器相位跳变产生咔哒
      if (!wasActive) {
        v.wobblePhase = Math.random() * TAU;
        v.wobbleRate = WOBBLE_RATE_MIN + Math.random() * (WOBBLE_RATE_MAX - WOBBLE_RATE_MIN);
      }
      for (let j = 0; j < MAX_TUBES; j++) {
        const t = v.tubes[j];
        if (j < v.tubeCount) {
          const ts = spec.tubes[j];
          t.baseFreq = ts.baseFreq;
          t.threshold = ts.threshold;
          t.gain = ts.gain;
          // 起始相位错开仅在首次激活时做，避免同相叠加的梳状峰值
          if (!wasActive) t.phase = Math.random() * TAU;
        } else {
          t.env = 0;
        }
      }
    }
  }

  process(inputs, outputs, parameters) {
    const output = outputs[0];
    const outL = output[0];
    const outR = output[1] || outL;
    const block = outL.length;
    const sr = sampleRate;
    const masterGain = parameters.masterGain[0];
    const breathAmount = parameters.breathAmount[0];

    const buf = this.stateBuffer;
    const norm = Math.sqrt(Math.max(1, this.voiceCount));
    const attackCoef = tauCoef(ATTACK_TAU, sr);
    const releaseCoef = tauCoef(RELEASE_TAU, sr);
    // 控制量平滑 ~20ms（状态缓冲 30Hz 更新，斜坡消除拉链噪声）
    const ctrlCoef = tauCoef(0.02, sr);

    for (let n = 0; n < block; n++) {
      let busL = 0;
      let busR = 0;

      for (let i = 0; i < this.voiceCount; i++) {
        const v = this.voices[i];
        if (!v.active) continue;
        const off = i * PIGEON_FIELDS;

        // —— 读取本块目标控制量（状态缓冲约 30Hz 更新，这里逐样本向目标斜坡） ——
        if (buf) {
          const g = buf[off + F_GATE];
          const w = buf[off + F_WIND];
          v.sGate += (g - v.sGate) * (1 - ctrlCoef);
          v.sWind += (w - v.sWind) * (1 - ctrlCoef);
          v.sTurb += (buf[off + F_TURBULENCE] - v.sTurb) * (1 - ctrlCoef);
          v.sAlign += (buf[off + F_ALIGNMENT] - v.sAlign) * (1 - ctrlCoef);
          v.sPan += (buf[off + F_PAN] - v.sPan) * (1 - ctrlCoef);
          v.sDepth += (buf[off + F_DEPTH] - v.sDepth) * (1 - ctrlCoef);
          v.sGust += (buf[off + F_GUST] - v.sGust) * (1 - ctrlCoef);
        }
        // 门控未开时仍要保持控制量平滑（否则会自锁在 0），只是不发声
        if (v.sGate < 0.0005) {
          // 包络也要朝 0 释放，避免重新开门时爆一下
          for (let j = 0; j < v.tubeCount; j++) {
            const t = v.tubes[j];
            t.env += (0 - t.env) * (1 - releaseCoef);
          }
          continue;
        }

        // —— 迎角二次修正：主衰减已在飞行模拟里按 cos(bank) 计入有效风速，
        // 这里只对残余偏角做温和补充，保证参数异常时也不会出现负风速杂讯 ——
        const alignRad = (v.sAlign * Math.PI) / 180;
        const alignFactor = 0.7 + 0.3 * Math.cos(alignRad); // 0°→1，90°→0.7
        const effectiveWind = v.sWind * alignFactor;

        // —— 整只哨统一的音高倍率：风越大音微微升高 + 慢颤音（同哨各管一致 → 音程不变） ——
        v.wobblePhase += (TAU * v.wobbleRate) / sr;
        const windPush = Math.max(0, effectiveWind - 4) * PITCH_WIND_SEMITONES_PER_MS;
        const wobble = Math.sin(v.wobblePhase) * WOBBLE_DEPTH_SEMITONES * v.sGust;
        const pitchMul = semitone(windPush + wobble);

        // —— 逐管合成 ——
        let mixL = 0;
        let mixR = 0;
        for (let j = 0; j < v.tubeCount; j++) {
          const t = v.tubes[j];

          // 门槛软门控：门槛附近 GATE_SOFT_WIDTH 宽度内线性过渡；
          // over<=0 完全不响，0..1 软斜坡，>=1 全开。不起硬开关。
          const over = (effectiveWind - t.threshold) / GATE_SOFT_WIDTH;
          // 风越大越响：富余风速继续把响度从 0.4 推到 1（约 6 m/s 富余到顶）
          const strength = clamp01(0.4 + Math.max(0, effectiveWind - t.threshold) * 0.1);
          const targetEnv = clamp01(over) * strength;

          // 指数包络：起声 attack、熄声 release，都无咔哒
          const coef = targetEnv > t.env ? attackCoef : releaseCoef;
          t.env += (targetEnv - t.env) * (1 - coef);
          // 仅在目标也是零（正在熄声）时才做归零截断，
          // 起声阶段 env 虽小但目标 > 0，绝不能截断，否则包络永远爬不起来
          if (targetEnv === 0 && t.env < 0.0005) {
            t.env = 0;
            continue;
          }

          // 频率（每样本更新，颤音连续）
          const freq = t.baseFreq * pitchMul;
          t.phase += (TAU * freq) / sr;
          if (t.phase > TAU) t.phase -= TAU;

          // 共鸣管主体：基频 + 少量二次谐波（竹管/葫芦腔的自然泛音）
          const ph = t.phase;
          const tone = Math.sin(ph) + 0.18 * Math.sin(2 * ph);

          // 沙沙气声：白噪声 → 低通软化 → 以基频为中心的带通，随管高不同音色不同
          v.noiseState = Math.random() * 2 - 1;
          t.noiseLP += 0.12 * (v.noiseState - t.noiseLP);
          const bpCoef = Math.min(0.95, TAU * freq / sr);
          t.noiseBP += bpCoef * (t.noiseLP - t.noiseBP);
          const breath = t.noiseBP * BREATH_MAX_MIX * breathAmount *
            (0.35 + v.sTurb) * clamp01(over + 0.5);

          const sig = (tone * 0.9 + breath) * t.env * t.gain;
          mixL += sig;
          mixR += sig * 0.985;
        }

        if (mixL === 0 && mixR === 0) continue;

        // 每只鸽子软限幅 + 距离 + 起飞门控
        const birdGain = v.sGate * (0.35 + 0.65 * v.sDepth);
        const left = Math.tanh(mixL * PER_BIRD_TANH_DRIVE) * birdGain;
        const right = Math.tanh(mixR * PER_BIRD_TANH_DRIVE) * birdGain;

        // 等功率声像
        const pan = v.sPan * 0.85;
        const pl = Math.cos((pan * Math.PI) / 4);
        const pr = Math.sin((pan * Math.PI) / 4) + Math.cos((pan * Math.PI) / 4);
        busL += left * pl;
        busR += right * pr;
      }

      // 总线：按 sqrt(N) 归一（保留"鸽子越多越热闹"的密度感，但不爆）+ tanh 软限
      busL = Math.tanh((busL / norm) * 1.05);
      busR = Math.tanh((busR / norm) * 1.05);

      // 总线 DC 去除（左右独立状态）
      const dc = this.busDc;
      dc.yL = busL - dc.xL + 0.995 * dc.yL;
      dc.xL = busL;
      dc.yR = busR - dc.xR + 0.995 * dc.yR;
      dc.xR = busR;

      outL[n] = dc.yL * masterGain;
      outR[n] = dc.yR * masterGain;

      // 电平表累计
      const mono = (outL[n] + outR[n]) * 0.5;
      this.meterAccum += mono * mono;
      const ap = Math.abs(mono);
      if (ap > this.meterPeak) this.meterPeak = ap;
      this.meterSamples++;
    }

    // 每块回传一次电平（约 86Hz）
    if (this.meterSamples >= block) {
      const rms = Math.sqrt(this.meterAccum / this.meterSamples);
      this.port.postMessage({ type: 'meter', rms, peak: this.meterPeak });
      this.meterAccum = 0;
      this.meterPeak = 0;
      this.meterSamples = 0;
    }
    return true;
  }
}

registerProcessor('pigeon-whistle-processor', PigeonWhistleProcessor);
