/**
 * 鸽哨设计页：形制选择、逐管物理参数编辑、单管/整哨试听。
 *
 * 关键保证：编辑任一管只替换该管的 V/A/L，重算该管自己的频率，
 * 同哨其他管的参数对象完全不触碰 → 其他管音高不变、音程关系不变。
 */
import { cloneWhistle, nearestNoteName, tubeFrequency, WHISTLE_PRESETS } from '../acoustics.js';
import type { TubeSpec, WhistleSpec } from '../types.js';
import type { WhistleEngine } from '../engine.js';

export class DesignPage {
  private current: WhistleSpec = cloneWhistle(WHISTLE_PRESETS[0]);
  private selectedTube = 0;
  private engine: WhistleEngine;
  private onChanged: (w: WhistleSpec) => void;

  constructor(engine: WhistleEngine, onChanged: (w: WhistleSpec) => void) {
    this.engine = engine;
    this.onChanged = onChanged;
    this.bind();
    this.renderPresets();
    this.selectWhistle(WHISTLE_PRESETS[0].id);
  }

  get whistle(): WhistleSpec {
    return this.current;
  }

  private bind(): void {
    const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

    q('btn-preview-all').addEventListener('click', () => {
      const wind = parseFloat((q('preview-wind') as HTMLInputElement).value);
      void this.engine.previewTube(this.current, null, wind);
    });
    q('btn-stop-preview').addEventListener('click', () => this.engine.stopPreviews());
    q('preview-wind').addEventListener('input', (e) => {
      q('preview-wind-val').textContent = `${(e.target as HTMLInputElement).value} m/s`;
    });

    const sliders: [string, keyof TubeSpec & ('volume' | 'aperture' | 'neckLength' | 'threshold'), string][] = [
      ['ed-volume', 'volume', ' cm³'],
      ['ed-aperture', 'aperture', ' mm²'],
      ['ed-neck', 'neckLength', ' cm'],
      ['ed-threshold', 'threshold', ' m/s'],
    ];
    for (const [id, key, unit] of sliders) {
      q(id).addEventListener('input', (e) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        q(`${id}-val`).textContent = `${val}${unit}`;
        // 只改选中的这一根管
        const tube = this.current.tubes[this.selectedTube];
        tube[key] = val;
        this.renderTable();
        this.renderEditorFreq();
        this.onChanged(this.current);
      });
      q(id).addEventListener('change', () => {
        const wind = parseFloat((q('preview-wind') as HTMLInputElement).value);
        void this.engine.previewTube(this.current, this.current.tubes[this.selectedTube].id, wind, 1.8);
      });
    }
  }

  private renderPresets(): void {
    const list = document.getElementById('preset-list')!;
    list.innerHTML = '';
    for (const w of WHISTLE_PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'preset-item';
      btn.dataset.id = w.id;
      btn.innerHTML = `<b>${w.name}</b><span class="tag">${w.tubes.length} 管</span>
        <p>${w.description}</p>`;
      btn.addEventListener('click', () => this.selectWhistle(w.id));
      list.appendChild(btn);
    }
  }

  private selectWhistle(id: string): void {
    const preset = WHISTLE_PRESETS.find((w) => w.id === id)!;
    this.current = cloneWhistle(preset);
    this.selectedTube = 0;
    document.querySelectorAll('.preset-item').forEach((el) =>
      el.classList.toggle('active', (el as HTMLElement).dataset.id === id));
    document.getElementById('design-title')!.textContent = preset.name;
    document.getElementById('design-desc')!.textContent = preset.description;
    this.renderTable();
    this.renderEditor();
    this.onChanged(this.current);
  }

  private renderTable(): void {
    const tbody = document.getElementById('tube-tbody')!;
    tbody.innerHTML = '';
    this.current.tubes.forEach((tube, i) => {
      const f = tubeFrequency(tube);
      const note = nearestNoteName(f);
      const tr = document.createElement('tr');
      if (i === this.selectedTube) tr.classList.add('sel');
      tr.innerHTML = `
        <td>${tube.id}</td>
        <td>${tube.volume.toFixed(1)}</td>
        <td>${tube.aperture.toFixed(1)}</td>
        <td>${tube.neckLength.toFixed(2)}</td>
        <td>${tube.threshold.toFixed(1)}</td>
        <td class="freq-cell">${f.toFixed(1)} Hz
          <span class="note-badge ${note.pentatonic ? 'penta' : ''}">${note.name}${note.pentatonic ? ' · 五声' : ''}</span>
        </td>
        <td><button class="btn ghost" data-play="${i}">试听</button></td>`;
      tr.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).dataset.play !== undefined) return;
        this.selectedTube = i;
        this.renderTable();
        this.renderEditor();
      });
      tr.querySelector('[data-play]')!.addEventListener('click', (e) => {
        e.stopPropagation();
        const wind = parseFloat((document.getElementById('preview-wind') as HTMLInputElement).value);
        void this.engine.previewTube(this.current, tube.id, wind);
      });
      tbody.appendChild(tr);
    });
  }

  private renderEditor(): void {
    const tube = this.current.tubes[this.selectedTube];
    document.getElementById('tube-editor')!.hidden = false;
    document.getElementById('editor-tube-name')!.textContent = `「${tube.id}」`;
    const set = (id: string, val: number) => {
      const el = document.getElementById(id) as HTMLInputElement;
      el.value = String(val);
      document.getElementById(`${id}-val`)!.textContent =
        `${val}${id === 'ed-volume' ? ' cm³' : id === 'ed-aperture' ? ' mm²' : id === 'ed-neck' ? ' cm' : ' m/s'}`;
    };
    set('ed-volume', tube.volume);
    set('ed-aperture', tube.aperture);
    set('ed-neck', tube.neckLength);
    set('ed-threshold', tube.threshold);
    this.renderEditorFreq();
  }

  private renderEditorFreq(): void {
    const tube = this.current.tubes[this.selectedTube];
    const f = tubeFrequency(tube);
    const note = nearestNoteName(f);
    document.getElementById('ed-freq')!.textContent = `${f.toFixed(1)} Hz`;
    const badge = document.getElementById('ed-note')!;
    badge.textContent = note.name;
    badge.className = `note-badge ${note.pentatonic ? 'penta' : ''}`;
    document.getElementById('ed-law')!.textContent =
      'V 越大音越低 · A 越小音越低 · L 越长音越低（仅作用于此管）';
  }
}
