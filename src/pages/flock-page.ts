/**
 * 鸽群飞行页：参数设置、路线选择、放飞/收鸽、俯视小地图，
 * 并以 30Hz 把 FlockSimulation 的状态写进共享内存供 worklet 读取。
 */
import { FlockSimulation, type FlockSnapshot } from '../flock.js';
import { WHISTLE_PRESETS } from '../acoustics.js';
import type { FlockConfig, RouteKind, WhistleSpec } from '../types.js';
import type { WhistleEngine } from '../engine.js';

const TICK_HZ = 30;

export class FlockPage {
  private engine: WhistleEngine;
  private config: FlockConfig = {
    pigeonCount: 36,
    route: 'spiral',
    speedScale: 1,
    ambientWind: 3,
    turbulenceScale: 1,
    takeoffWindow: 9,
    whistleIds: WHISTLE_PRESETS.map((w) => w.id),
  };
  private activeWhistles: WhistleSpec[] = WHISTLE_PRESETS.map((w) => w);
  private sim: FlockSimulation | null = null;
  private timer: number | null = null;
  private canvas: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D;
  private latest: FlockSnapshot | null = null;
  private flying = false;

  constructor(engine: WhistleEngine) {
    this.engine = engine;
    this.canvas = document.getElementById('flock-canvas') as HTMLCanvasElement;
    this.ctx2d = this.canvas.getContext('2d')!;
    this.bind();
    this.renderAssignChips();
    this.drawIdle();
  }

  get isFlying(): boolean {
    return this.flying;
  }

  /** 调音页改风况时调用 */
  setAmbientWind(v: number): void {
    this.config.ambientWind = v;
  }
  setTurbulence(v: number): void {
    this.config.turbulenceScale = v;
  }

  private bind(): void {
    const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const bindSlider = (id: string, valId: string, fmt: (v: number) => string, apply: (v: number) => void) => {
      q(id).addEventListener('input', (e) => {
        const v = parseFloat((e.target as HTMLInputElement).value);
        q(valId).textContent = fmt(v);
        apply(v);
      });
    };
    bindSlider('flock-count', 'flock-count-val', (v) => `${v} 只`, (v) => this.config.pigeonCount = v);
    bindSlider('flock-speed', 'flock-speed-val', (v) => `${v.toFixed(2)}×`, (v) => this.config.speedScale = v);
    bindSlider('flock-ambient', 'flock-ambient-val', (v) => `${v.toFixed(1)} m/s`, (v) => {
      this.config.ambientWind = v;
      (document.getElementById('mix-wind') as HTMLInputElement).value = String(v);
      document.getElementById('mix-wind-val')!.textContent = `${v.toFixed(1)} m/s`;
    });
    bindSlider('flock-turb', 'flock-turb-val', (v) => `${v.toFixed(2)}×`, (v) => {
      this.config.turbulenceScale = v;
      (document.getElementById('mix-turb') as HTMLInputElement).value = String(v);
      document.getElementById('mix-turb-val')!.textContent = `${v.toFixed(2)}×`;
    });
    bindSlider('flock-takeoff', 'flock-takeoff-val', (v) => `${v.toFixed(1)} s`, (v) => this.config.takeoffWindow = v);

    document.querySelectorAll('.route-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.route-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.config.route = (btn as HTMLElement).dataset.route as RouteKind;
        document.getElementById('map-route-label')!.textContent = (btn.querySelector('b') as HTMLElement).textContent!;
        if (this.flying) this.rebuildSim();
      });
    });

    q('btn-launch').addEventListener('click', () => void this.launch());
    q('btn-recall').addEventListener('click', () => this.recall());
  }

  private renderAssignChips(): void {
    const box = document.getElementById('whistle-assign')!;
    box.innerHTML = '';
    for (const w of WHISTLE_PRESETS) {
      const chip = document.createElement('button');
      chip.className = 'chip active';
      chip.textContent = w.name;
      chip.dataset.id = w.id;
      chip.addEventListener('click', () => {
        chip.classList.toggle('active');
        const ids = [...box.querySelectorAll('.chip.active')].map((c) => (c as HTMLElement).dataset.id!);
        this.config.whistleIds = ids.length ? ids : [WHISTLE_PRESETS[0].id];
        this.activeWhistles = this.config.whistleIds
          .map((id) => WHISTLE_PRESETS.find((w) => w.id === id)!)
          // 设计页改过的自定义形制若同名则替换进来
          .map((preset) => this.designOverride.get(preset.id) ?? preset);
      });
      box.appendChild(chip);
    }
  }

  /** 设计页编辑后，把同名形制的最新版本同步进来 */
  private designOverride = new Map<string, WhistleSpec>();
  updateWhistle(w: WhistleSpec): void {
    this.designOverride.set(w.id, w);
    this.activeWhistles = this.config.whistleIds.map((id) => this.designOverride.get(id)
      ?? WHISTLE_PRESETS.find((p) => p.id === id)!);
    if (this.flying) this.engine.configureFlock(this.activeWhistles, this.config.pigeonCount);
  }

  private buildThresholds(): number[][] {
    return this.activeWhistles.map((w) => w.tubes.map((t) => t.threshold));
  }

  private rebuildSim(): void {
    this.sim = new FlockSimulation({ ...this.config }, this.buildThresholds());
    this.engine.configureFlock(this.activeWhistles, this.config.pigeonCount);
  }

  async launch(): Promise<void> {
    if (this.flying) return;
    await this.engine.ensureStarted();
    this.flying = true;
    this.rebuildSim();
    const dt = 1 / TICK_HZ;
    this.timer = window.setInterval(() => {
      if (!this.sim) return;
      const snap = this.sim.step(dt);
      this.latest = snap;
      this.engine.publishStates(snap.states);
      this.draw(snap);
    }, 1000 / TICK_HZ);
  }

  recall(): void {
    if (!this.flying) return;
    this.flying = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.engine.silence();
    this.drawIdle();
  }

  /** 调音页需要的实时分析数据 */
  getSnapshot(): FlockSnapshot | null {
    return this.latest;
  }

  private drawIdle(): void {
    const c = this.ctx2d;
    const { width, height } = this.canvas;
    c.clearRect(0, 0, width, height);
    c.fillStyle = getComputedStyle(document.body).getPropertyValue('--ink-soft');
    c.font = '15px sans-serif';
    c.textAlign = 'center';
    c.fillText('点击「放飞」开始合成', width / 2, height / 2);
  }

  private draw(snap: FlockSnapshot): void {
    const c = this.ctx2d;
    const W = this.canvas.width;
    const H = this.canvas.height;
    c.clearRect(0, 0, W, H);

    // 世界坐标 → 画布（路线范围约 ±230m）
    const scale = Math.min(W, H) / 520;
    const toX = (x: number) => W / 2 + x * scale;
    const toY = (z: number) => W / 2 - z * scale;

    // 观察点
    c.fillStyle = '#b58a3c';
    c.beginPath();
    c.arc(toX(0), toY(0), 5, 0, Math.PI * 2);
    c.fill();
    c.font = '12px sans-serif';
    c.textAlign = 'left';
    c.fillText('观察点', toX(0) + 9, toY(0) + 4);

    // 每只鸽子：颜色深浅表示门控（起声进度），半径表示距离
    for (let i = 0; i < snap.positions.length; i++) {
      const p = snap.positions[i];
      const s = snap.states[i];
      const x = toX(p.x);
      const y = toY(p.z);
      const sounding = s.gate > 0.05 && s.wind > s.threshold * 0.9;
      const alpha = 0.25 + 0.75 * s.gate;
      const r = 3 + 4 * s.depth;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      if (sounding) {
        c.fillStyle = `rgba(156, 58, 46, ${alpha})`;
      } else {
        c.fillStyle = `rgba(140, 130, 115, ${alpha * 0.7})`;
      }
      c.fill();
      // 侧身倾角小线
      const bankRad = (s.bank * Math.PI) / 180;
      c.strokeStyle = c.fillStyle;
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(x - Math.cos(bankRad) * 6, y);
      c.lineTo(x + Math.cos(bankRad) * 6, y);
      c.stroke();
    }

    // 角标统计
    c.fillStyle = getComputedStyle(document.body).getPropertyValue('--ink-soft');
    c.font = '12px monospace';
    c.textAlign = 'left';
    const soundingCount = snap.states.filter((s) => s.gate > 0.05 && s.wind > s.threshold).length;
    c.fillText(`t=${snap.time.toFixed(1)}s  鸣响 ${soundingCount}/${snap.states.length}`, 12, 20);
  }
}
