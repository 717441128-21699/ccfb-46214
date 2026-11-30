/**
 * 鸽哨合成 —— 共享类型定义
 *
 * 单位约定：
 *   长度 / 直径 / 颈长：厘米(cm)，界面展示用
 *   容积 V：立方厘米(cm³, 即毫升)
 *   哨口面积 A：平方毫米(mm²)
 *   风速：米/秒(m/s)
 *   角度：度(°)
 *
 * 声学计算内部统一转 SI。
 */

/** 单根共鸣管（竹管或葫芦） */
export interface TubeSpec {
  /** 管的名字，如 "大葫芦"、"二管" */
  id: string;
  /** 共鸣腔容积，cm³ */
  volume: number;
  /** 哨口（吹孔）面积，mm² */
  aperture: number;
  /** 哨口颈长，cm */
  neckLength: number;
  /** 这一管起响所需的最小风速（未考虑迎角），m/s */
  threshold: number;
  /** 基础响度权重 0..1（葫芦低音管通常更响） */
  gain: number;
}

/** 一只鸽哨（多管拼成） */
export interface WhistleSpec {
  id: string;
  name: string;
  /** 形制简介 */
  description: string;
  tubes: TubeSpec[];
}

/** 单只鸽子的实时状态（由飞行模拟算出，喂给 worklet） */
export interface PigeonState {
  /** 0..1 总门控：起飞错峰、路线开关等 */
  gate: number;
  /** 有效风速（含迎角衰减后的），m/s */
  wind: number;
  /** 这只鸽子身上最低门槛管的 threshold，m/s */
  threshold: number;
  /** 乱流强度 0..1，决定沙沙气声多少 */
  turbulence: number;
  /** 哨口与迎风方向的夹角，度，0 = 正对风 */
  alignment: number;
  /** 侧身倾角，度 */
  bank: number;
  /** 立体声声像 -1(左)..1(右) */
  pan: number;
  /** 距离衰减 0..1 */
  depth: number;
  /** 风的慢起伏，给整只哨做统一弯音/颤音，保证同哨各管音程不变 */
  gust: number;
}

/** 飞行路线种类（自编的四种） */
export type RouteKind = 'spiral' | 'figureEight' | 'greatCircle' | 'homeward';

/** 鸽群飞行参数 */
export interface FlockConfig {
  pigeonCount: number;
  route: RouteKind;
  /** 整体飞行速度倍率 0.5..1.6 */
  speedScale: number;
  /** 自然风速（环境横风），m/s */
  ambientWind: number;
  /** 乱流强度倍率 0..2 */
  turbulenceScale: number;
  /** 起飞持续时间（错峰窗口），秒 */
  takeoffWindow: number;
  /** 每只鸽子携带的鸽哨形制 id（按鸽子序号循环取） */
  whistleIds: string[];
}

/** worklet 每只鸽子占用的状态字段数（见 state-buffer.ts 的布局） */
export const PIGEON_FIELDS = 10;

/** 最大鸽子数（worklet 静态分配上限） */
export const MAX_PIGEONS = 64;
