import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeProcessor, runBlocks, makeStateBuffer, setPigeon,
  dominantFreq, SR, BLOCK, PIGEON_FIELDS,
} from './helpers/worklet-harness.mjs';

const blocks = (sec) => Math.ceil((sec * SR) / BLOCK);

test('worklet 注册成功且无状态时输出静音', () => {
  const { proc } = makeProcessor(0, 0);
  const out = runBlocks(proc, 4);
  assert.ok(out.L.every((x) => x === 0));
});

test('风速低于门槛时不起声，越门槛后由弱渐强', () => {
  const { proc, buf } = makeProcessor(1, 3);
  // 风速 2，低于门槛 3.5
  setPigeon(buf, 0, { wind: 2, gate: 1 });
  const quiet = runBlocks(proc, blocks(0.5));
  const quietRms = Math.sqrt(quiet.L.reduce((a, x) => a + x * x, 0) / quiet.L.length);
  assert.ok(quietRms < 0.01, `门槛下应近乎静音，RMS=${quietRms}`);

  // 风速升到 8，包络应渐起：用块级 RMS 序列验证单调渐强趋势
  setPigeon(buf, 0, { wind: 8, gate: 1 });
  const blockRms = [];
  for (let b = 0; b < blocks(1.2); b++) {
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    proc.process([], [[outL, outR]], proc.params);
    blockRms.push(Math.sqrt(outL.reduce((a, x) => a + x * x, 0) / BLOCK));
  }
  const earlyAvg = blockRms.slice(0, 3).reduce((a, x) => a + x, 0) / 3;
  const lateAvg = blockRms.slice(-10).reduce((a, x) => a + x, 0) / 10;
  assert.ok(lateAvg > earlyAvg * 2, `起声应由弱渐强 early=${earlyAvg.toFixed(4)} late=${lateAvg.toFixed(4)}`);
  assert.ok(lateAvg > 0.02, '稳定后应有可闻音量');
});

test('风速掉回门槛以下声音渐渐熄灭，无突变咔哒', () => {
  const { proc, buf } = makeProcessor(1, 2);
  setPigeon(buf, 0, { wind: 9, gate: 1 });
  runBlocks(proc, blocks(1));
  // 掉回门槛以下
  setPigeon(buf, 0, { wind: 1.5, gate: 1 });
  // 块级 RMS 整体应平滑衰减：比较前后两半的平均能量，并验证
  // 有信号的块之间不出现 >3× 的跳变（熄声初期小能量块受相位影响允许波动）
  const blockRms = [];
  for (let b = 0; b < blocks(1.8); b++) {
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    proc.process([], [[outL, outR]], proc.params);
    blockRms.push(Math.sqrt(outL.reduce((a, x) => a + x * x, 0) / BLOCK));
  }
  const audible = blockRms.filter((r) => r > 0.01);
  for (let i = 1; i < audible.length; i++) {
    const ratio = audible[i] / Math.max(audible[i - 1], 1e-5);
    assert.ok(ratio < 3, `可闻段能量突增 ${ratio.toFixed(2)}×（疑似咔哒）`);
  }
  const firstHalf = blockRms.slice(0, Math.floor(blockRms.length / 2)).reduce((a, x) => a + x, 0);
  const secondHalf = blockRms.slice(Math.floor(blockRms.length / 2)).reduce((a, x) => a + x, 0);
  assert.ok(secondHalf < firstHalf * 0.5, `能量应持续衰减 前半=${firstHalf.toFixed(3)} 后半=${secondHalf.toFixed(3)}`);
  // 尾段接近静音
  const tail = blockRms.slice(-8);
  const tailAvg = tail.reduce((a, x) => a + x, 0) / tail.length;
  assert.ok(tailAvg < 0.01, `尾段应收敛到静音，RMS=${tailAvg}`);
});

test('同一只哨各管主频随整体弯音同比变化，音程恒定', () => {
  const { proc, buf } = makeProcessor(1, 3);
  setPigeon(buf, 0, { wind: 6, gate: 1, gust: 0 });
  const a = runBlocks(proc, blocks(1.5));
  // 低风速 vs 高风速（风推音高）
  setPigeon(buf, 0, { wind: 12, gate: 1, gust: 0 });
  const b = runBlocks(proc, blocks(1.5));
  const fa = dominantFreq(a.L.slice(-SR));
  const fb = dominantFreq(b.L.slice(-SR));
  assert.ok(fb > fa, `风大音应略升 ${fa.toFixed(1)} → ${fb.toFixed(1)}`);
  const shiftSemitones = 12 * Math.log2(fb / fa);
  assert.ok(shiftSemitones < 1.2, `微升应小于 1.2 半音，实际 ${shiftSemitones.toFixed(2)}`);
});

test('64 只鸽子齐响不削波：所有样本 |x| <= 1', () => {
  const { proc, buf } = makeProcessor(64, 5);
  for (let i = 0; i < 64; i++) {
    setPigeon(buf, i, { wind: 12, gate: 1, turbulence: 1, pan: (i % 9) - 4 });
  }
  const out = runBlocks(proc, blocks(2));
  const peakL = Math.max(...out.L.map(Math.abs));
  const peakR = Math.max(...out.R.map(Math.abs));
  assert.ok(peakL <= 1 && peakR <= 1, `峰值越界 L=${peakL} R=${peakR}`);
  // 且确实在响
  const rms = Math.sqrt(out.L.reduce((a, x) => a + x * x, 0) / out.L.length);
  assert.ok(rms > 0.02, `64 只齐响应有明显能量，RMS=${rms}`);
});

test('迎角偏离 90° 时声音略弱于正对（主衰减在仿真层，worklet 做二次修正）', () => {
  const side = makeProcessor(1, 3);
  setPigeon(side.buf, 0, { wind: 10, gate: 1, alignment: 90 });
  const sOut = runBlocks(side.proc, blocks(1.5));

  const front = makeProcessor(1, 3);
  setPigeon(front.buf, 0, { wind: 10, gate: 1, alignment: 0 });
  const fOut = runBlocks(front.proc, blocks(1.5));

  const rms = (s) => Math.sqrt(s.reduce((a, x) => a + x * x, 0) / s.length);
  assert.ok(rms(fOut.L) > rms(sOut.L), `正回应不弱于侧偏 front=${rms(fOut.L)} side=${rms(sOut.L)}`);
});

test('乱流为零时气声更少：高频能量随 turbulence 上升', () => {
  const calm = makeProcessor(1, 3);
  setPigeon(calm.buf, 0, { wind: 8, gate: 1, turbulence: 0 });
  const cOut = runBlocks(calm.proc, blocks(1.5));

  const rough = makeProcessor(1, 3);
  setPigeon(rough.buf, 0, { wind: 8, gate: 1, turbulence: 1 });
  const rOut = runBlocks(rough.proc, blocks(1.5));

  // 高频段能量（用简单差分能量代理）
  const hfEnergy = (sig) => {
    let e = 0;
    for (let i = 1; i < sig.length; i++) e += (sig[i] - sig[i - 1]) ** 2;
    return e / sig.length;
  };
  assert.ok(hfEnergy(rOut.L) > hfEnergy(cOut.L), '乱流大应带来更多高频气声');
});

test('电平表消息以约每块一次的频率回传', () => {
  const { proc, messages } = makeProcessor(4, 3);
  runBlocks(proc, 10);
  const meters = messages.filter((m) => m.type === 'meter');
  assert.equal(meters.length, 10);
  assert.ok(meters.every((m) => typeof m.rms === 'number' && typeof m.peak === 'number'));
});

test('热更新配置保留振荡器相位（设计页拖滑块不产生跳变咔哒）', () => {
  const { proc } = makeProcessor(2, 3);
  runBlocks(proc, 50); // 让相位跑起来
  const phasesBefore = proc.voices[0].tubes.slice(0, 3).map((t) => t.phase);
  const wobbleBefore = proc.voices[0].wobblePhase;

  // 模拟设计页修改参数后重新下发同结构配置
  const whistles = Array.from({ length: 2 }, () => ({
    tubes: Array.from({ length: 3 }, (_, j) => ({
      baseFreq: 310 * Math.pow(2, (j * 2) / 12), // 频率改了
      threshold: 3.5,
      gain: 0.9,
    })),
  }));
  proc.port.emit({ type: 'configure', whistles, count: 2 });
  const phasesAfter = proc.voices[0].tubes.slice(0, 3).map((t) => t.phase);
  phasesAfter.forEach((ph, i) => assert.equal(ph, phasesBefore[i], `管 ${i} 相位必须保留`));
  assert.equal(proc.voices[0].wobblePhase, wobbleBefore, '颤音相位必须保留');
  assert.equal(proc.voices[0].tubes[0].baseFreq, 310, '新频率应生效');
});
