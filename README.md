# 鸽哨实时合成台（Pigeon Whistle Synth）

按老北京鸽哨的共鸣管物理规律，随鸽群飞行实时合成哨音的网页工具，供电影配音使用。

## 运行

```bash
npm install
npm run build      # tsc 编译 + 拷贝 worklet/静态资源到 dist/
npm start          # 打开 http://localhost:8787/ 会自动跳转到 /dist/index.html
```

服务器带 `Cross-Origin-Opener-Policy: same-origin` 与
`Cross-Origin-Embedder-Policy: require-corp` 头，启用 `SharedArrayBuffer`
做飞行模拟 → AudioWorklet 的零拷贝状态共享。**必须通过 `npm start` 打开，
直接双击 html（file://）无法加载 AudioWorklet。**

## 测试

```bash
npm test                                  # 22 个 Node 单元/Worklet 仿真测试
node test/browser-smoke.mjs               # 无头 Chrome 端到端冒烟（需先 npm start）
```

## 三个页面

| 页面 | 功能 |
| --- | --- |
| 鸽哨设计 | 5 种自编形制（二联葫芦、三音筒、五星排哨、九星连环、十一眼全音）；逐管调容积 V、哨口面积 A、颈长 L、门槛风速；实时显示亥姆霍兹频率与音名；单管/整哨试听 |
| 鸽群飞行 | 4 条自编路线（盘柱、横 8 字、大回环、归巢直线）；鸽子数 4–64、速度、环境风、乱流、起飞错峰窗口；俯视小地图；放飞/收鸽 |
| 试听调音 | 主音量、气声比例、风况联动；RMS/PEAK 电平表、对数轴频谱；6 项一键验收自检 |

## 物理与合成模型

**共鸣管（亥姆霍兹共鸣器）** —— `src/acoustics.ts`

```
f = c/(2π) · √( A / (V·L′) ),   L′ = L + 1.7r
```

容积 V 越大、哨口 A 越小、颈 L 越长 → 音越低。每管独立计算频率，
改任一管参数只替换该管自己的频率，同哨其他管的参数对象不被触碰。

**AudioWorklet 逐样本合成** —— `src/worklet/pigeon-worklet.js`

- 风速越过门槛：`GATE_SOFT_WIDTH` 软斜坡 + 指数 attack(0.18s)/release(0.28s) 包络，
  起声由弱渐强、熄声渐弱，无硬开关、无咔哒；
- 风越大越响，音高按每 m/s 0.12 半音微升；慢颤音与风推音高按**整只哨统一**
  施加 → 同哨各管音程始终不变；
- 乱流 → 白噪声经低通+以管频为中心的带通，按比例混入成沙沙气声；
- 每管 = 基频正弦 + 18% 二次谐波（竹管/葫芦自然泛音）；
- 防爆音：单鸟 tanh 软限 → 按 √N 归一 → 总线 tanh → 主线程 DynamicsCompressor，
  64 只齐响峰值仍 ≤ 1。

**飞行模拟** —— `src/flock.ts`

- 每只鸽子固定个体差异（相位、速度、空间散布），起飞时刻在错峰窗口内均匀
  散布 + 随机抖动，保证不起齐刷刷的齐声；
- 侧身倾角由航向角变化率算出（±65° 封顶），有效激励风速按 `cos(bank)` 衰减，
  转弯压坡度时声音一阵强一阵弱；
- 30Hz  tick 写入 SharedArrayBuffer，worklet 在音频线程逐样本做 20ms 斜坡平滑。

## 目录

```
src/
  acoustics.ts            亥姆霍兹模型 + 五种预设
  flock.ts                鸽群飞行模拟（四条路线）
  state-buffer.ts         SAB 内存布局
  engine.ts               Web Audio 建图、worklet 生命周期、单管试听
  worklet/
    pigeon-worklet.js     AudioWorklet 合成器（纯 JS）
    shared-constants.js   主线程/worklet 共享常量
  pages/                  三个页面的控制器
test/
  acoustics.test.js       物理模型与音程隔离
  flock.test.js           错峰、路线、侧身衰减
  worklet-runtime.test.js worklet 离线 DSP 仿真（起熄、不爆音、气声、电平）
  browser-smoke.mjs       无头 Chrome 端到端
```
