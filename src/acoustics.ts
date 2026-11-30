/**
 * 共鸣管声学模型 —— 亥姆霍兹共鸣器 (Helmholtz resonator)
 *
 *     f = c / (2π) · √( A / (V · L') )
 *
 *   c  声速；A  哨口有效面积；V  共鸣腔容积；L' = L + 1.7r  管口修正后的有效颈长。
 *
 * 规律与老师傅所说一致：
 *   容积 V 越大 → 音越低；哨口 A 越小 → 音越低；颈越长 → 音越低。
 * 改变任一管的参数只影响该管自己的 f，同哨其他管不动（见预设与设计页）。
 */
import { SPEED_OF_SOUND } from './worklet/shared-constants.js';
import type { TubeSpec, WhistleSpec } from './types.js';

/* ---------- 单位换算 ---------- */

const CM3_TO_M3 = 1e-6;
const MM2_TO_M2 = 1e-6;
const CM_TO_M = 1e-2;

/* ---------- 频率正算 / 反算 ---------- */

/**
 * 计算一根管的共鸣频率 Hz。
 * 颈口修正 L' = L + 1.7r，r 为哨口等效半径。
 */
export function tubeFrequency(tube: TubeSpec): number {
  const V = tube.volume * CM3_TO_M3;
  const A = tube.aperture * MM2_TO_M2;
  const L = tube.neckLength * CM_TO_M;
  const r = Math.sqrt(A / Math.PI);
  const effectiveNeck = L + 1.7 * r;
  return (SPEED_OF_SOUND / (2 * Math.PI)) * Math.sqrt(A / (V * effectiveNeck));
}

/**
 * 反算：给定目标频率、哨口面积与颈长，求所需共鸣腔容积 cm³。
 * 由 f² = c²/(4π²) · A/(V·L') 得 V = c²·A / (4π²·f²·L')。
 * 用于按目标音高生成形制合理的预设管。
 */
export function volumeForFrequency(freq: number, aperture: number, neckLength: number): number {
  const A = aperture * MM2_TO_M2;
  const L = neckLength * CM_TO_M;
  const r = Math.sqrt(A / Math.PI);
  const effectiveNeck = L + 1.7 * r;
  const Vm3 = (SPEED_OF_SOUND * SPEED_OF_SOUND * A) /
    (4 * Math.PI * Math.PI * freq * freq * effectiveNeck);
  return Vm3 / CM3_TO_M3;
}

/* ---------- 音高工具 ---------- */

const SEMITONE = Math.pow(2, 1 / 12);

/** 半音转倍率：+12 半音 = 频率翻倍 */
export function semitoneRatio(semitones: number): number {
  return Math.pow(SEMITONE, semitones);
}

/** 频率 → MIDI 音符号（小数） */
export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PENTATONIC = new Set(['C', 'D', 'E', 'G', 'A']);

/** 最近的音名（如 D4、A4），并标注是否落在五声音阶上 */
export function nearestNoteName(freq: number): { name: string; pentatonic: boolean } {
  const midi = Math.round(freqToMidi(freq));
  const name = NAMES[((midi % 12) + 12) % 12];
  return { name: `${name}${Math.floor(midi / 12) - 1}`, pentatonic: PENTATONIC.has(name) };
}

/** 两频率间的音程（半音，正数表示 b 更高） */
export function intervalSemitones(fA: number, fB: number): number {
  return 12 * Math.log2(fB / fA);
}

/* ---------- 预设管生成 ---------- */

interface TubeSeed {
  id: string;
  /** 相对基准管的半音数 */
  semitones: number;
  aperture: number;
  neckLength: number;
  threshold: number;
  gain: number;
}

function buildTube(seed: TubeSeed, baseFreq: number): TubeSpec {
  const freq = baseFreq * semitoneRatio(seed.semitones);
  return {
    id: seed.id,
    volume: volumeForFrequency(freq, seed.aperture, seed.neckLength),
    aperture: seed.aperture,
    neckLength: seed.neckLength,
    threshold: seed.threshold,
    gain: seed.gain,
  };
}

/* ---------- 五种鸽哨形制（自编，参照老北京鸽哨的命名习惯） ---------- */

export const WHISTLE_PRESETS: WhistleSpec[] = [
  {
    id: 'erlian',
    name: '二联葫芦',
    description: '一大一小两只葫芦拼成，低音浑厚、高音清亮，新手养鸽人最常用的入门形制。',
    tubes: [
      { id: '大葫芦', semitones: 0, aperture: 28, neckLength: 1.2, threshold: 3.2, gain: 1.0 },
      { id: '小葫芦', semitones: 12, aperture: 14, neckLength: 0.9, threshold: 3.6, gain: 0.85 },
    ].map((s) => buildTube(s, 330)),
  },
  {
    id: 'sanyin',
    name: '三音筒',
    description: '三根竹管扎成一排，取宫、角、徵三个音，转弯时和音像一小阵风铃。',
    tubes: [
      { id: '头管', semitones: 0, aperture: 24, neckLength: 1.4, threshold: 3.4, gain: 1.0 },
      { id: '二管', semitones: 4, aperture: 18, neckLength: 1.1, threshold: 3.6, gain: 0.9 },
      { id: '三管', semitones: 7, aperture: 13, neckLength: 0.9, threshold: 3.9, gain: 0.8 },
    ].map((s) => buildTube(s, 392)),
  },
  {
    id: 'wuxing',
    name: '五星排哨',
    description: '五管呈五角星排列，凑齐五声音阶，鸽群盘高时五管齐鸣最为热闹。',
    tubes: [
      { id: '宫', semitones: 0, aperture: 26, neckLength: 1.5, threshold: 3.3, gain: 1.0 },
      { id: '商', semitones: 2, aperture: 21, neckLength: 1.3, threshold: 3.5, gain: 0.95 },
      { id: '角', semitones: 4, aperture: 17, neckLength: 1.1, threshold: 3.7, gain: 0.9 },
      { id: '徵', semitones: 7, aperture: 13, neckLength: 0.95, threshold: 3.9, gain: 0.82 },
      { id: '羽', semitones: 9, aperture: 10, neckLength: 0.8, threshold: 4.2, gain: 0.75 },
    ].map((s) => buildTube(s, 261.63)),
  },
  {
    id: 'jiuxing',
    name: '九星连环',
    description: '九根细竹管环插在一只大葫芦上，葫芦托底、竹管分层，是老把式才压得住尾的重器。',
    tubes: [
      { id: '底葫芦', semitones: 0, aperture: 32, neckLength: 1.6, threshold: 3.0, gain: 1.0 },
      ...[0, 2, 4, 7, 9, 12, 14, 16].map((st, i) => ({
        id: `星${i + 1}`,
        semitones: st,
        aperture: Math.max(6, 15 - i * 1.2),
        neckLength: Math.max(0.55, 1.1 - i * 0.07),
        threshold: 3.4 + i * 0.18,
        gain: 0.85 - i * 0.04,
      })),
    ].map((s) => buildTube(s, 261.63)),
  },
  {
    id: 'shiyitong',
    name: '十一眼全音',
    description: '十一管覆盖两个八度五声音阶，馆子里给电影配"满天哨音"时专用的大形制。',
    tubes: [
      ...[0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24].map((st, i) => ({
        id: `眼${i + 1}`,
        semitones: st,
        aperture: Math.max(4.5, 22 - i * 1.55),
        neckLength: Math.max(0.5, 1.3 - i * 0.07),
        threshold: 3.2 + i * 0.15,
        gain: i < 3 ? 1.0 - i * 0.08 : 0.78,
      })),
    ].map((s) => buildTube(s, 261.63)),
  },
];

export function getWhistle(id: string): WhistleSpec {
  const w = WHISTLE_PRESETS.find((x) => x.id === id);
  if (!w) throw new Error(`未知鸽哨形制: ${id}`);
  return w;
}

/** 深拷贝一只哨（设计页改参数前用，避免污染预设） */
export function cloneWhistle(w: WhistleSpec): WhistleSpec {
  return { ...w, tubes: w.tubes.map((t) => ({ ...t })) };
}
