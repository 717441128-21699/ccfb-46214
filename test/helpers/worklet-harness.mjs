/**
 * worklet 离线仿真：用最小桩件模拟 AudioWorkletGlobalScope，
 * 在 Node 里直接跑 process()，验证运行时行为（不依赖浏览器）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const SR = 48000;
const BLOCK = 128;

// ---- 桩件 ----
class AudioParamStub {
  constructor(v) { this.value = v; }
  setTargetAtTime() { /* 测试用 k-rate 直读 value */ }
}

class AudioWorkletProcessorStub {
  constructor() {
    const messages = [];
    let handler = null;
    this.port = {
      posted: messages,
      postMessage: (m) => messages.push(m),
      set onmessage(fn) { handler = fn; },
      get onmessage() { return handler; },
      /** 测试辅助：模拟主线程发来一条消息 */
      emit(data) { if (handler) handler({ data }); },
    };
  }
}

let cachedReg = null;
function loadWorklet() {
  if (cachedReg) return cachedReg;
  const workletSrc = readFileSync(join(here, '..', '..', 'dist', 'worklet', 'pigeon-worklet.js'), 'utf8');
  const constantsSrc = readFileSync(join(here, '..', '..', 'dist', 'worklet', 'shared-constants.js'), 'utf8');
  const factory = new Function(
    'registerProcessor', 'sampleRate', 'AudioParam', 'AudioWorkletProcessor',
    `${constantsSrc.replace(/export /g, '')}
     ${workletSrc
      .replace(/^import[\s\S]*?from\s+'\.\/shared-constants\.js';/m, '')
      .replace(/export /g, '')}`
  );
  let captured = null;
  factory(
    (name, cls) => { captured = { name, cls }; },
    SR, AudioParamStub, AudioWorkletProcessorStub,
  );
  cachedReg = captured;
  return cachedReg;
}

export const PIGEON_FIELDS = 10;
export const MAX_VOICES = 64;

export function makeStateBuffer(count) {
  const buf = new Float32Array(MAX_VOICES * PIGEON_FIELDS + 2);
  buf[MAX_VOICES * PIGEON_FIELDS] = count;
  return buf;
}

export function setPigeon(buf, i, s) {
  const o = i * PIGEON_FIELDS;
  buf[o] = s.gate ?? 1;
  buf[o + 1] = s.wind ?? 8;
  buf[o + 2] = s.threshold ?? 4;
  buf[o + 3] = s.turbulence ?? 0.5;
  buf[o + 4] = s.alignment ?? 0;
  buf[o + 5] = s.bank ?? 0;
  buf[o + 6] = s.pan ?? 0;
  buf[o + 7] = s.depth ?? 1;
  buf[o + 8] = s.gust ?? 1;
}

export function makeProcessor(voiceCount, tubesPerVoice) {
  const reg = loadWorklet();
  const proc = new reg.cls();
  const whistles = Array.from({ length: voiceCount }, () => ({
    tubes: Array.from({ length: tubesPerVoice }, (_, j) => ({
      baseFreq: 300 * Math.pow(2, (j * 2) / 12),
      threshold: 3.5,
      gain: 0.9,
    })),
  }));
  const buf = makeStateBuffer(voiceCount);
  for (let i = 0; i < voiceCount; i++) setPigeon(buf, i, {});
  proc.port.emit({ type: 'state-buffer', buffer: buf });
  proc.port.emit({ type: 'configure', whistles, count: voiceCount });
  proc.params = { masterGain: [0.9], breathAmount: [1] };
  return { proc, buf, messages: proc.port.posted };
}

export function runBlocks(proc, n) {
  const allL = [];
  const allR = [];
  for (let b = 0; b < n; b++) {
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    proc.process([], [[outL, outR]], proc.params);
    allL.push(...outL);
    allR.push(...outR);
  }
  return { L: allL, R: allR };
}

/** 过零率估计主频 */
export function dominantFreq(sig, sr = SR) {
  let crossings = 0;
  for (let i = 1; i < sig.length; i++) {
    if ((sig[i - 1] <= 0 && sig[i] > 0) || (sig[i - 1] >= 0 && sig[i] < 0)) crossings++;
  }
  return ((crossings / 2) * sr) / sig.length;
}

export { SR, BLOCK };
