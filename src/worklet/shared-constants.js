/**
 * worklet 与主线程共享的物理/合成常量（纯 JS，AudioWorklet 可直接 import）。
 * 主线程 TypeScript 通过同名 .d.ts 获取类型。
 */

/** 常温空气中的声速 m/s */
export const SPEED_OF_SOUND = 343;

/**
 * 风速超过门槛后，每 1 m/s 富余风速带来的音高上升（半音）。
 * 老师傅说"风吹得猛，音微微往上走"——系数取小，最多约 +0.7 半音。
 */
export const PITCH_WIND_SEMITONES_PER_MS = 0.12;

/** 风声颤音：慢起伏的深度（半音），同一只哨所有管共用 → 音程不变 */
export const WOBBLE_DEPTH_SEMITONES = 0.18;
/** 风声颤音基频范围 Hz（每只鸽子有相位差） */
export const WOBBLE_RATE_MIN = 4.5;
export const WOBBLE_RATE_MAX = 7.5;

/** 起声时间常数（秒）：风速越门槛后由弱渐强 */
export const ATTACK_TAU = 0.18;
/** 熄声时间常数（秒）：跌回门槛后渐渐熄灭，不咔哒断；约 1 秒可基本散尽 */
export const RELEASE_TAU = 0.28;

/** 门槛附近的软过渡宽度（m/s），起响/熄灭都走平滑斜坡而非硬开关 */
export const GATE_SOFT_WIDTH = 0.9;

/** 气声（乱流噪声）相对哨音主体的最大混合比例 */
export const BREATH_MAX_MIX = 0.32;

/** 单只鸽子的峰值软限制（tanh 拐点输入），多只叠加在总线再压一次 */
export const PER_BIRD_TANH_DRIVE = 0.9;
