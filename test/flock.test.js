import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlockSimulation, makeRng } from '../dist/flock.js';
import { WHISTLE_PRESETS } from '../dist/acoustics.js';

const baseConfig = {
  pigeonCount: 36,
  route: 'spiral',
  speedScale: 1,
  ambientWind: 3,
  turbulenceScale: 1,
  takeoffWindow: 9,
  whistleIds: WHISTLE_PRESETS.map((w) => w.id),
};
const thresholds = WHISTLE_PRESETS.map((w) => w.tubes.map((t) => t.threshold));

test('伪随机数可复现', () => {
  const a = makeRng(42);
  const b = makeRng(42);
  const seqA = Array.from({ length: 8 }, a);
  const seqB = Array.from({ length: 8 }, b);
  assert.deepEqual(seqA, seqB);
});

test('起飞门控随时间由 0 渐入且逐只错开', () => {
  const sim = new FlockSimulation({ ...baseConfig }, thresholds);
  const s0 = sim.step(0.1);
  assert.ok(s0.states.every((s) => s.gate === 0), '初始时刻全部静默');

  // 推进到错峰窗口中段（4 秒）：应只有一部分鸽子起飞
  let snap = s0;
  for (let i = 0; i < 40; i++) snap = sim.step(0.1);
  const gates = snap.takeoffGates;
  const active = gates.filter((g) => g > 0).length;
  assert.ok(active > 0 && active < 36, `窗口中段应有部分起飞，实际 ${active}`);
  // 已起飞的鸽子门控应处于渐入过程中（0 与 1 之间都有）
  assert.ok(gates.some((g) => g > 0 && g < 1), '应有鸽子正在由弱渐强');
  const unique = new Set(Array.from(gates).map((g) => g.toFixed(4))).size;
  assert.ok(unique > 2, '门控值应彼此不同（错峰）');
});

test('全部起飞后门控为 1，且有效风速超过最低门槛', () => {
  const sim = new FlockSimulation({ ...baseConfig }, thresholds);
  let snap;
  for (let i = 0; i < 400; i++) snap = sim.step(0.1);
  assert.ok(snap.states.every((s) => s.gate === 1));
  const avgWind = snap.states.reduce((a, s) => a + s.wind, 0) / snap.states.length;
  assert.ok(avgWind > 4, `平均有效风速 ${avgWind.toFixed(1)} 应能吹响大部分管`);
});

test('四条路线都能持续推进且状态字段在合法范围', () => {
  for (const route of ['spiral', 'figureEight', 'greatCircle', 'homeward']) {
    const sim = new FlockSimulation({ ...baseConfig, route }, thresholds);
    let snap;
    for (let i = 0; i < 200; i++) snap = sim.step(0.05);
    for (const s of snap.states) {
      assert.ok(s.pan >= -1 && s.pan <= 1, `${route} pan 越界`);
      assert.ok(s.depth > 0 && s.depth <= 1, `${route} depth 越界`);
      assert.ok(s.turbulence >= 0 && s.turbulence <= 1.0001, `${route} turbulence 越界`);
      assert.ok(s.alignment >= 0 && s.alignment <= 90.001, `${route} alignment 越界`);
      assert.ok(Math.abs(s.bank) <= 65.001, `${route} bank 越界`);
      assert.ok(s.wind >= 0, `${route} wind 为负`);
      assert.ok(s.gust > 0, `${route} gust 非正`);
    }
  }
});

test('侧身转弯产生非零倾角变化（8 字路线换向处）', () => {
  const sim = new FlockSimulation({ ...baseConfig, route: 'figureEight' }, thresholds);
  let maxAbsBank = 0;
  for (let i = 0; i < 600; i++) {
    const snap = sim.step(0.05);
    for (const s of snap.states) maxAbsBank = Math.max(maxAbsBank, Math.abs(s.bank));
  }
  assert.ok(maxAbsBank > 8, `8 字换向应产生明显倾角，最大仅 ${maxAbsBank.toFixed(1)}°`);
});

test('侧身转弯使有效激励风速按 cos(bank) 衰减（声音一阵强一阵弱）', () => {
  const sim = new FlockSimulation({ ...baseConfig, route: 'figureEight' }, thresholds);
  let minWindAtHighBank = Infinity;
  let maxWindAtLowBank = 0;
  for (let i = 0; i < 600; i++) {
    const snap = sim.step(0.05);
    for (const s of snap.states) {
      if (Math.abs(s.bank) > 45) minWindAtHighBank = Math.min(minWindAtHighBank, s.wind);
      if (Math.abs(s.bank) < 5) maxWindAtLowBank = Math.max(maxWindAtLowBank, s.wind);
    }
  }
  assert.ok(Number.isFinite(minWindAtHighBank), '8 字路线应出现 >45° 的大倾角时刻');
  assert.ok(minWindAtHighBank < maxWindAtLowBank * 0.8,
    `大倾角风速 ${minWindAtHighBank.toFixed(1)} 应明显低于平飞 ${maxWindAtLowBank.toFixed(1)}`);
});

test('环境风速加大时整体激励风速上升（顺风投影占比随航向变化）', () => {
  const low = new FlockSimulation({ ...baseConfig, ambientWind: 0 }, thresholds);
  const high = new FlockSimulation({ ...baseConfig, ambientWind: 9 }, thresholds);
  let a; let b;
  for (let i = 0; i < 300; i++) { a = low.step(0.1); b = high.step(0.1); }
  const avg = (snap) => snap.states.reduce((x, s) => x + s.wind, 0) / snap.states.length;
  // 高风组在部分航向上获得顺风加成，整体平均激励应不低于低风组
  assert.ok(avg(b) >= avg(a) * 0.97, `低风 ${avg(a).toFixed(2)} 高风 ${avg(b).toFixed(2)}`);
  // 且高风组的风速离散度更大（迎风/顺风差异）
  const spread = (snap) => {
    const vals = snap.states.map((s) => s.wind);
    return Math.max(...vals) - Math.min(...vals);
  };
  assert.ok(spread(b) > spread(a), '环境风加大应拉开个体风速差异');
});
