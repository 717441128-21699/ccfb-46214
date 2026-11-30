import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tubeFrequency,
  volumeForFrequency,
  semitoneRatio,
  nearestNoteName,
  intervalSemitones,
  WHISTLE_PRESETS,
  cloneWhistle,
} from '../dist/acoustics.js';

test('亥姆霍兹频率正算与反算互逆', () => {
  const tube = { id: 't', volume: 120, aperture: 18, neckLength: 1.1, threshold: 4, gain: 1 };
  const f = tubeFrequency(tube);
  const vBack = volumeForFrequency(f, tube.aperture, tube.neckLength);
  assert.ok(f > 100 && f < 2000, `频率应在合理范围，实际 ${f}`);
  assert.ok(Math.abs(vBack - tube.volume) / tube.volume < 1e-9, '反算容积应回到原值');
});

test('容积越大音越低；哨口越小音越低；颈越长音越低', () => {
  const base = { id: 't', volume: 100, aperture: 20, neckLength: 1, threshold: 4, gain: 1 };
  const f0 = tubeFrequency(base);
  assert.ok(tubeFrequency({ ...base, volume: 200 }) < f0, 'V 翻倍 → 音更低');
  assert.ok(tubeFrequency({ ...base, aperture: 10 }) < f0, 'A 减半 → 音更低');
  assert.ok(tubeFrequency({ ...base, neckLength: 2 }) < f0, 'L 加倍 → 音更低');
  assert.ok(tubeFrequency({ ...base, volume: 50 }) > f0, 'V 减半 → 音更高');
});

test('改一只管的容积不影响同哨其他管', () => {
  const w = cloneWhistle(WHISTLE_PRESETS[2]); // 五星排哨
  const before = w.tubes.map((t) => tubeFrequency(t));
  w.tubes[0].volume *= 1.5;
  const after = w.tubes.map((t) => tubeFrequency(t));
  assert.ok(after[0] < before[0], '被改的管变低');
  for (let i = 1; i < w.tubes.length; i++) {
    assert.equal(after[i], before[i], `第 ${i} 管频率必须完全不变`);
  }
});

test('统一半音偏移下任意两管音程不变', () => {
  const w = WHISTLE_PRESETS[2];
  const f = w.tubes.map((t) => tubeFrequency(t));
  const before = intervalSemitones(f[0], f[3]);
  const mul = semitoneRatio(0.6); // 风把整哨推高 0.6 半音
  const after = intervalSemitones(f[0] * mul, f[3] * mul);
  assert.ok(Math.abs(after - before) < 1e-12);
});

test('预设频率落在鸽哨音域且每只管门槛为正', () => {
  for (const w of WHISTLE_PRESETS) {
    for (const t of w.tubes) {
      const f = tubeFrequency(t);
      assert.ok(f >= 120 && f <= 5000, `${w.id}/${t.id} 频率 ${f} 越界`);
      assert.ok(t.threshold > 0 && t.threshold < 10);
      assert.ok(t.volume > 0 && t.aperture > 0 && t.neckLength > 0);
    }
  }
});

test('五星排哨最近音名全部落在五声音阶', () => {
  const w = WHISTLE_PRESETS.find((x) => x.id === 'wuxing');
  for (const t of w.tubes) {
    assert.equal(nearestNoteName(tubeFrequency(t)).pentatonic, true);
  }
});

test('所有预设管数不超过 worklet 上限 12', () => {
  for (const w of WHISTLE_PRESETS) {
    assert.ok(w.tubes.length <= 12, `${w.name} 管数 ${w.tubes.length} 超限`);
  }
});
