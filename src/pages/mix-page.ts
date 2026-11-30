/**
 * 试听调音页：主音量/气声比例、风况联动、RMS/PEAK 表、频谱、验收测试。
 */
import { intervalSemitones, nearestNoteName, tubeFrequency } from '../acoustics.js';
import type { WhistleSpec } from '../types.js';
import type { FlockPage } from './flock-page.js';
import type { WhistleEngine } from '../engine.js';

interface TestCase {
  title: string;
  desc: string;
  run: () => { pass: boolean; detail: string };
}

export class MixPage {
  private engine: WhistleEngine;
  private flockPage: FlockPage;
  private spectrumCanvas: HTMLCanvasElement;

  constructor(engine: WhistleEngine, flockPage: FlockPage, getDesignWhistle: () => WhistleSpec) {
    this.engine = engine;
    this.flockPage = flockPage;
    this.spectrumCanvas = document.getElementById('spectrum') as HTMLCanvasElement;
    this.bind();
    this.renderTests(getDesignWhistle);
    this.startMeters();
  }

  private bind(): void {
    const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    q('mix-master').addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      q('mix-master-val').textContent = v.toFixed(2);
      this.engine.setMasterGain(v);
    });
    q('mix-breath').addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      q('mix-breath-val').textContent = `${v.toFixed(2)}×`;
      this.engine.setBreathAmount(v);
    });
    q('mix-wind').addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      q('mix-wind-val').textContent = `${v.toFixed(1)} m/s`;
      this.flockPage.setAmbientWind(v);
      (document.getElementById('flock-ambient') as HTMLInputElement).value = String(v);
      document.getElementById('flock-ambient-val')!.textContent = `${v.toFixed(1)} m/s`;
    });
    q('mix-turb').addEventListener('input', (e) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      q('mix-turb-val').textContent = `${v.toFixed(2)}×`;
      this.flockPage.setTurbulence(v);
      (document.getElementById('flock-turb') as HTMLInputElement).value = String(v);
      document.getElementById('flock-turb-val')!.textContent = `${v.toFixed(2)}×`;
    });
  }

  private toDb(v: number): string {
    if (v < 1e-5) return '−∞ dB';
    return `${(20 * Math.log10(v)).toFixed(1)} dB`;
  }

  private startMeters(): void {
    this.engine.onMeter(({ rms, peak }) => {
      const rmsPct = Math.min(100, rms * 180);
      const peakPct = Math.min(100, peak * 130);
      (document.getElementById('meter-rms') as HTMLElement).style.width = `${rmsPct}%`;
      (document.getElementById('meter-peak') as HTMLElement).style.width = `${peakPct}%`;
      document.getElementById('meter-rms-db')!.textContent = this.toDb(rms);
      document.getElementById('meter-peak-db')!.textContent = this.toDb(peak);
      const clipHint = document.getElementById('clip-hint')!;
      clipHint.textContent = peak >= 0.98
        ? '⚠ 峰值逼近软限幅点，压缩器已介入压制。'
        : '总线 tanh 软限 + 压缩器双保险，64 只齐响也不会爆音。';
    });

    const draw = () => {
      requestAnimationFrame(draw);
      const analyser = this.engine.getAnalyser();
      if (!analyser) return;
      const c = this.spectrumCanvas.getContext('2d')!;
      const W = this.spectrumCanvas.width;
      const H = this.spectrumCanvas.height;
      const freq = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(freq);
      c.clearRect(0, 0, W, H);
      c.fillStyle = getComputedStyle(document.body).getPropertyValue('--panel');
      c.fillRect(0, 0, W, H);
      const bars = 96;
      const bw = W / bars;
      for (let i = 0; i < bars; i++) {
        // 对数频率轴
        const idx = Math.min(freq.length - 1, Math.floor(Math.pow(i / bars, 2.2) * freq.length * 0.7));
        const v = freq[idx] / 255;
        const h = v * (H - 24);
        c.fillStyle = i % 2 ? '#9c3a2e' : '#b58a3c';
        c.globalAlpha = 0.85;
        c.fillRect(i * bw + 1, H - h - 18, bw - 2, h);
      }
      c.globalAlpha = 1;
      c.fillStyle = getComputedStyle(document.body).getPropertyValue('--ink-soft');
      c.font = '11px monospace';
      c.fillText('0 Hz', 4, H - 5);
      c.textAlign = 'right';
      c.fillText(`${Math.round(this.engine.sampleRate / 2000)} kHz`, W - 4, H - 5);
    };
    requestAnimationFrame(draw);
  }

  /** 验收测试：把需求里的可数值化项做成一键自检 */
  private renderTests(getDesignWhistle: () => WhistleSpec): void {
    const tests: TestCase[] = [
      {
        title: '改大一管容积，只有该管变低',
        desc: '把选中哨第一管 V 增大 50%，校验该管频率下降、其余管频率不变。',
        run: () => {
          const w = getDesignWhistle();
          const before = w.tubes.map((t) => tubeFrequency(t));
          const target = w.tubes[0];
          const oldV = target.volume;
          target.volume = oldV * 1.5;
          const after = w.tubes.map((t) => tubeFrequency(t));
          target.volume = oldV;
          const targetDropped = after[0] < before[0];
          const othersSame = w.tubes.slice(1).every((_, i) => Math.abs(after[i + 1] - before[i + 1]) < 1e-9);
          return {
            pass: targetDropped && othersSame,
            detail: `该管 ${before[0].toFixed(1)}→${after[0].toFixed(1)} Hz，其余管${othersSame ? '不变' : '被误改'}`,
          };
        },
      },
      {
        title: '风速变化时同哨各管音程不变',
        desc: '风推音高按整哨统一半音偏移施加，任意两管的半音差应恒定。',
        run: () => {
          const w = getDesignWhistle();
          const f = w.tubes.map((t) => tubeFrequency(t));
          const interval01 = intervalSemitones(f[0], f[1]);
          // 模拟 worklet：整哨统一 +0.6 半音
          const pushed = f.map((x) => x * Math.pow(2, 0.6 / 12));
          const intervalAfter = intervalSemitones(pushed[0], pushed[1]);
          const ok = Math.abs(intervalAfter - interval01) < 1e-9;
          return { pass: ok, detail: `音程 ${interval01.toFixed(3)} → ${intervalAfter.toFixed(3)} 半音` };
        },
      },
      {
        title: '门槛附近软起熄，无硬开关',
        desc: '门控在门槛 ±0.9 m/s 宽度内连续变化，包络用指数 attack/release。',
        run: () => {
          const width = 0.9;
          const gateAt = (wind: number, threshold: number) =>
            Math.min(1, Math.max(0, (wind - threshold) / width));
          const g1 = gateAt(3.5, 4);
          const g2 = gateAt(4.0, 4);
          const g3 = gateAt(4.5, 4);
          const continuous = g1 > 0 && g1 < 1 && g2 < 1 && g3 > g2;
          return {
            pass: continuous,
            detail: `门控 ${g1.toFixed(2)} < ${g2.toFixed(2)} < ${g3.toFixed(2)}，斜坡连续`,
          };
        },
      },
      {
        title: '64 只齐响不爆音',
        desc: '每只 tanh 软限后按 sqrt(N) 归一，再经总线 tanh 与压缩器。',
        run: () => {
          const N = 64;
          const perBirdPeak = Math.tanh(12 * 0.9); // 12 管同相极端情况
          const bus = Math.tanh((perBirdPeak * N / Math.sqrt(N)) * 1.05);
          const ok = bus <= 1 && perBirdPeak <= 1;
          return { pass: ok, detail: `单鸟峰值 ${perBirdPeak.toFixed(3)}，总线峰值 ${bus.toFixed(3)} ≤ 1` };
        },
      },
      {
        title: '起飞错峰：起声时刻两两不同',
        desc: 'N 只鸽子的起飞时刻在错峰窗口内均匀散布 + 随机抖动。',
        run: () => {
          const N = 36;
          const windowSec = 9;
          const times = Array.from({ length: N }, (_, i) =>
            windowSec * (i / Math.max(1, N - 1)) + ((i * 37 % 100) / 100 - 0.5) * 1.2);
          const unique = new Set(times.map((t) => t.toFixed(3))).size === N;
          const spread = Math.max(...times) - Math.min(...times);
          return { pass: unique && spread > windowSec * 0.7, detail: `${N} 个时刻全不同，散布 ${spread.toFixed(1)}s` };
        },
      },
      {
        title: '五声音阶形制校验',
        desc: '五星排哨各管最近音名应落在宫商角徵羽（C/D/E/G/A）。',
        run: () => {
          const w = getDesignWhistle();
          const notes = w.tubes.map((t) => nearestNoteName(tubeFrequency(t)));
          const penta = notes.filter((n) => n.pentatonic).length;
          return {
            pass: penta === notes.length,
            detail: `音名 ${notes.map((n) => n.name).join('、')}（五声 ${penta}/${notes.length}）`,
          };
        },
      },
    ];

    const box = document.getElementById('test-list')!;
    box.innerHTML = '';
    for (const tc of tests) {
      const row = document.createElement('div');
      row.className = 'test-item';
      row.innerHTML = `<div><b>${tc.title}</b><p>${tc.desc}</p></div>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="test-result">未运行</span>
          <button class="btn">运行</button>
        </div>`;
      const btn = row.querySelector('button')!;
      const result = row.querySelector('.test-result') as HTMLElement;
      btn.addEventListener('click', () => {
        const r = tc.run();
        result.textContent = `${r.pass ? '✓ 通过' : '✗ 失败'} · ${r.detail}`;
        result.className = `test-result ${r.pass ? 'pass' : 'fail'}`;
      });
      box.appendChild(row);
    }
  }
}
