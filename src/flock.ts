/**
 * 鸽群飞行模拟。
 *
 * 四条自编路线（俯视平面，单位米；y 轴为高度方向的平面投影用 z）：
 *   spiral       盘柱 —— 老北京鸽群最经典的绕圈盘旋，半径与高度缓慢起伏
 *   figureEight  横8字 —— 两个相切的圆，过交点时连续侧身换方向
 *   greatCircle  大回环 —— 绕城楼一圈的椭圆大环线，途中有迎风/背风两段
 *   homeward     归巢直线 —— 远处掠回，先由远及近再掠过头顶远去
 *
 * 每只鸽子有固定的个体差异（相位错开、速度差、空间散布），
 * 起飞时刻在 takeoffWindow 内随机错开，避免齐刷刷同时响起。
 */
import type { FlockConfig, PigeonState, RouteKind } from './types.js';
import { MAX_PIGEONS } from './types.js';

/** 可复现的伪随机数（mulberry32），保证每次同一配置得到同一群鸽子 */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface RoutePoint {
  x: number;
  z: number;
  y: number;
  dx: number;
  dz: number;
  dy: number;
}

interface PigeonParams {
  /** 在路线上的相位 0..1 */
  phase: number;
  /** 各自的速度倍率 */
  speedMul: number;
  /** 空间散布（米） */
  ox: number;
  oz: number;
  oy: number;
  /** 起飞时刻（秒） */
  takeoffAt: number;
  /** 俯仰/偏航抖动幅度 */
  jitter: number;
  /** 颤音相位与速率 */
  wobblePhase: number;
  wobbleRate: number;
  /** 这只鸽子带的哨在 whistleIds 中的下标 */
  whistleIndex: number;
  /** 该哨最低门槛 */
  threshold: number;
  /** 各管门槛（取最低值用于整体状态，worklet 内各管还有自己的门槛） */
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** 路线参数化：输入归一化进度 u(0..1)，返回位置与切线方向 */
function routePoint(route: RouteKind, u: number): RoutePoint {
  const th = 2 * Math.PI * u;
  switch (route) {
    case 'spiral': {
      // 半径 90~130m 缓慢呼吸，高度在 70~110m 起伏
      const breathe = 0.5 + 0.5 * Math.sin(2 * Math.PI * u * 0.5);
      const r = 90 + 40 * breathe;
      const x = r * Math.cos(th);
      const z = r * Math.sin(th);
      const y = 90 + 20 * Math.sin(2 * Math.PI * u * 0.5 + 1.2);
      // 对 u 求导（再乘 2π 不影响方向）
      const dx = -r * Math.sin(th);
      const dz = r * Math.cos(th);
      const dy = 10 * Math.cos(2 * Math.PI * u * 0.5 + 1.2);
      return { x, z, y, dx, dz, dy };
    }
    case 'figureEight': {
      // 双纽线形横 8 字
      const denom = 1 + Math.sin(th) * Math.sin(th);
      const scale = 130;
      const x = scale * Math.sin(th) / denom;
      const z = scale * Math.sin(th) * Math.cos(th) / denom;
      const y = 80 + 12 * Math.sin(th * 2);
      // 数值差分求切线，避免手写导数出错
      const e = 0.0005;
      const p2 = routePointRaw('figureEight', u + e);
      const p1 = routePointRaw('figureEight', u - e);      return {
        x, z, y,
        dx: (p2.x - p1.x) / (2 * e),
        dz: (p2.z - p1.z) / (2 * e),
        dy: 24 * Math.cos(th * 2),
      };
    }
    case 'greatCircle': {
      // 220m × 140m 椭圆环线
      const x = 220 * Math.cos(th);
      const z = 140 * Math.sin(th);
      const y = 75 + 15 * Math.cos(th * 2);
      return {
        x, z, y,
        dx: -220 * Math.sin(th),
        dz: 140 * Math.cos(th),
        dy: -30 * Math.sin(th * 2),
      };
    }
    case 'homeward': {
      // 从 -300m 归巢到 +60m，略微弓起的航线；到达后从远端重新进入
      const span = 360;
      const x = -300 + span * u;
      const z = 40 * Math.sin(th);
      const y = 60 + 45 * Math.sin(Math.PI * u);
      return {
        x, z, y,
        dx: span,
        dz: 40 * 2 * Math.PI * Math.cos(th),
        dy: 45 * Math.PI * Math.cos(Math.PI * u),
      };
    }
  }
}

/** 仅位置（figureEight 差分用） */
function routePointRaw(route: RouteKind, u: number): { x: number; z: number } {
  const th = 2 * Math.PI * u;
  if (route === 'figureEight') {
    const denom = 1 + Math.sin(th) * Math.sin(th);
    return { x: 130 * Math.sin(th) / denom, z: 130 * Math.sin(th) * Math.cos(th) / denom };
  }
  const p = routePoint(route, u);
  return { x: p.x, z: p.z };}

/** 各路线一圈的基准航迹长度（米），用于换算飞行角速度 */
const ROUTE_LENGTH: Record<RouteKind, number> = {
  spiral: 720,
  figureEight: 900,
  greatCircle: 1160,
  homeward: 380,
};

export interface FlockSnapshot {
  states: PigeonState[];
  /** 每只鸽子的世界坐标，供飞行页画俯视小地图 */
  positions: ReadonlyArray<{ x: number; y: number; z: number }>;
  /** 每只鸽子当前的门控（起飞错峰用） */
  takeoffGates: Float32Array;
  time: number;
}

export class FlockSimulation {
  readonly config: FlockConfig;
  private params: PigeonParams[] = [];
  private progress: Float32Array;
  private prevYaw: Float32Array;
  private yawRate: Float32Array;
  private time = 0;
  private frame = 0;

  constructor(config: FlockConfig, thresholds: number[][], seed = 20260601) {
    if (config.pigeonCount > MAX_PIGEONS) {
      throw new Error(`鸽子数不能超过 ${MAX_PIGEONS}`);
    }
    this.config = { ...config };
    const rng = makeRng(seed);
    const n = config.pigeonCount;
    this.progress = new Float32Array(n);
    this.prevYaw = new Float32Array(n);
    this.yawRate = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const whistleIndex = i % Math.max(1, config.whistleIds.length);
      this.params.push({
        phase: rng(),
        speedMul: 0.85 + rng() * 0.3,
        ox: (rng() - 0.5) * 26,
        oz: (rng() - 0.5) * 26,
        oy: (rng() - 0.5) * 14,
        // 起飞时刻在窗口内均匀错开 + 少量随机抖动
        takeoffAt: config.takeoffWindow * (i / Math.max(1, n - 1)) + (rng() - 0.5) * 1.2,
        jitter: 0.5 + rng() * 1.6,
        wobblePhase: rng() * 2 * Math.PI,
        wobbleRate: 4.5 + rng() * 3,
        whistleIndex,
        threshold: Math.min(...thresholds[whistleIndex]),
      });
      this.progress[i] = rng();
      this.prevYaw[i] = 0;
    }
  }

  get count(): number {
    return this.config.pigeonCount;
  }

  /** 推进一步，dt 秒 */
  step(dt: number): FlockSnapshot {
    this.time += dt;
    this.frame++;
    const t = this.time;
    const n = this.count;
    const states: PigeonState[] = [];
    const positions: { x: number; y: number; z: number }[] = [];
    const gates = new Float32Array(n);
    const baseSpeed = 16 * this.config.speedScale; // 鸽子典型巡航 16 m/s
    const routeLen = ROUTE_LENGTH[this.config.route];

    for (let i = 0; i < n; i++) {
      const p = this.params[i];
      // 起飞错峰门控：未到时刻为 0，到后用 1.2s 斜坡渐入
      let gate = 0;
      if (t >= p.takeoffAt) {
        gate = Math.min(1, (t - p.takeoffAt) / 1.2);
      }
      gates[i] = gate;

      // 沿路线推进（未起飞的鸽子也慢慢滑，但门控为 0 听不见）
      const speed = baseSpeed * p.speedMul * (0.25 + 0.75 * gate);
      this.progress[i] = (this.progress[i] + (speed * dt) / routeLen) % 1;

      const rp = routePoint(this.config.route, this.progress[i]);
      const x = rp.x + p.ox;
      const z = rp.z + p.oz;
      const y = Math.max(8, rp.y + p.oy);
      positions.push({ x, y, z });

      // 航向角及其变化率（→ 侧身倾角）
      const yaw = Math.atan2(rp.dz, rp.dx);
      const rate = wrapAngle(yaw - this.prevYaw[i]) / dt;
      // 一阶平滑，抑制差分毛刺
      this.yawRate[i] = this.yawRate[i] * 0.8 + rate * 0.2;
      this.prevYaw[i] = yaw;
      // 鸽子转弯时压坡度：yawRate 越大倾角越大，±65° 封顶
      const jitter = p.jitter * Math.sin(t * 2.3 + i * 1.7);
      const bank = Math.max(-65, Math.min(65, -this.yawRate[i] * 9 + jitter));

      // 飞行速度（含竖直分量）：水平速率即 speed，按切线方向比例还原合速度
      const horizTangent = Math.hypot(rp.dx, rp.dz);
      const flightSpeed = speed * Math.hypot(horizTangent, rp.dy) / Math.max(1e-6, horizTangent);

      // 环境风取固定来向（东北风）的风速矢量
      const windDir = Math.PI * 0.25;
      const amb = this.config.ambientWind;
      const ambX = amb * Math.cos(windDir);
      const ambZ = amb * Math.sin(windDir);

      /**
       * 哨口激励模型：鸽哨靠穿过哨口的气流工作，
       * 有效激励风速 = 飞行自身速度（始终有效）
       *   + 环境风在航向（前后）方向的投影（顺风加分、迎风减分）
       * 侧身转弯时哨口平面偏离气流方向，按 cos(bank) 衰减——
       * 压坡度越大声音越弱，改平后恢复，形成"一阵强一阵弱"。
       */
      const headWind = ambX * Math.cos(yaw) + ambZ * Math.sin(yaw);
      const bankRad = (bank * Math.PI) / 180;
      const bankFactor = Math.cos(bankRad); // 0°→1，65°→0.42
      const effectiveWind = Math.max(0, (flightSpeed + headWind) * bankFactor);

      // 等效迎角（展示与 worklet 二次修正用）：侧身角为主，环境侧风带来小偏角
      const sideWind = -ambX * Math.sin(yaw) + ambZ * Math.cos(yaw);
      const sideAngle = Math.abs(Math.atan2(sideWind, Math.max(1, flightSpeed))) * 180 / Math.PI;
      const alignment = Math.min(90, Math.abs(bank) * 0.7 + sideAngle * 0.3);

      // 乱流：环境扰动 + 每只鸽子独立的快起伏
      const turbulence = Math.min(1,
        this.config.turbulenceScale * (0.25 + 0.45 * (0.5 + 0.5 * Math.sin(t * 3.7 + i * 2.1))));

      // 慢风起伏：整只哨统一的弯音/颤音源
      const gust = 0.6 + 0.4 * Math.sin(t * p.wobbleRate + p.wobblePhase)
        + 0.15 * Math.sin(t * 1.3 + i);

      // 距离与声像（观察点在原点）
      const dist = Math.hypot(x, z, y * 0.6);
      const depth = Math.max(0.06, 1 / (1 + dist / 150));
      const pan = Math.max(-1, Math.min(1, x / 180));

      states.push({
        gate,
        wind: effectiveWind * gate,
        threshold: p.threshold,
        turbulence,
        alignment,
        bank,
        pan,
        depth,
        gust: Math.max(0.1, gust),
      });
    }

    return { states, positions, takeoffGates: gates, time: this.time };
  }
}
