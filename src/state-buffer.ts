/**
 * 主线程 → AudioWorklet 的共享状态缓冲布局。
 * 一块 Float32Array，每帧（约 30Hz）由飞行模拟写入，worklet 按音频块读取并做斜坡平滑。
 */
import { MAX_PIGEONS, PIGEON_FIELDS } from './types.js';

export const FIELD = {
  GATE: 0,
  WIND: 1,
  THRESHOLD: 2,
  TURBULENCE: 3,
  ALIGNMENT: 4,
  BANK: 5,
  PAN: 6,
  DEPTH: 7,
  GUST: 8,
  TAKEOFF: 9,
} as const;

/** 全局字段位于所有鸽子槽位之后 */
export const GLOBAL_OFFSET = MAX_PIGEONS * PIGEON_FIELDS;
export const GLOBAL = {
  /** 当前实际鸽子数 */
  COUNT: GLOBAL_OFFSET,
  /** 帧序号（worklet 用它判断是否有新数据） */
  FRAME: GLOBAL_OFFSET + 1,
};

export const STATE_BUFFER_SIZE = GLOBAL_OFFSET + 2;

export function createStateBuffer(): Float32Array {
  const buf = new Float32Array(STATE_BUFFER_SIZE);
  return buf;
}

export function writePigeon(buf: Float32Array, index: number, s: {
  gate: number; wind: number; threshold: number; turbulence: number;
  alignment: number; bank: number; pan: number; depth: number;
  gust: number; takeoff: number;
}): void {
  const o = index * PIGEON_FIELDS;
  buf[o + FIELD.GATE] = s.gate;
  buf[o + FIELD.WIND] = s.wind;
  buf[o + FIELD.THRESHOLD] = s.threshold;
  buf[o + FIELD.ALIGNMENT] = s.alignment;
  buf[o + FIELD.TURBULENCE] = s.turbulence;
  buf[o + FIELD.BANK] = s.bank;
  buf[o + FIELD.PAN] = s.pan;
  buf[o + FIELD.DEPTH] = s.depth;
  buf[o + FIELD.GUST] = s.gust;
  buf[o + FIELD.TAKEOFF] = s.takeoff;
}

export function stampFrame(buf: Float32Array, count: number, frame: number): void {
  buf[GLOBAL.COUNT] = count;
  buf[GLOBAL.FRAME] = frame;
}
