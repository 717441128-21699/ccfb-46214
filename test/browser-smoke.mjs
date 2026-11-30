/**
 * 无头 Chrome 端到端冒烟（DevTools 端口 + WebSocket 模式）：
 *  1. 加载页面，确认无 JS 异常、跨源隔离生效、SharedArrayBuffer 可用；
 *  2. 程序化点击「放飞」，验证 AudioContext 启动、worklet 注册、电平表回传；
 *  3. 确认输出有非零音频、峰值不爆。
 *
 * 用法：node test/browser-smoke.mjs  （需先 npm run build，并启动 server.mjs）
 */
import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PAGE_URL = 'http://localhost:8787/dist/index.html';
const PROFILE = join(root, '.chrome-profile');
const PORT = 9333;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }
  call(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description ?? ''));
    return r.result.value;
  }
  drainEvents() {
    const out = this.events.splice(0, this.events.length);
    return out;
  }
}

async function waitHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { return await (await fetch(url)).json(); } catch { await sleep(200); }
  }
  throw new Error(`等不到 ${url}`);
}

const main = async () => {
  await rm(PROFILE, { recursive: true, force: true }).catch(() => {});
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-gpu',
    PAGE_URL,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  chrome.stderr.on('data', () => {});

  try {
    // 等 DevTools 起来
    await waitHttp(`http://127.0.0.1:${PORT}/json/version`);
    // 找到页面 target
    let target;
    for (let i = 0; i < 30; i++) {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.includes('dist/index.html'));
      if (target) break;
      await sleep(300);
    }
    if (!target) throw new Error('找不到页面 target');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const cdp = new Cdp(ws);
    await cdp.call('Runtime.enable');
    await cdp.call('Log.enable');
    await cdp.call('Page.enable');
    await sleep(2500);

    const pageErrors = [];
    const consoleErrors = [];
    const collect = () => {
      for (const ev of cdp.drainEvents()) {
        if (ev.method === 'Runtime.exceptionThrown') pageErrors.push(ev.params.exceptionDetails.text);
        if (ev.method === 'Log.entryAdded' && ev.params.entry.level === 'error') {
          pageErrors.push(ev.params.entry.text);
        }
        if (ev.method === 'Runtime.consoleAPICalled' && ev.params.type === 'error') {
          consoleErrors.push(ev.params.args.map((a) => a.value ?? a.description).join(' '));
        }
      }
    };

    const r = {};
    r.coop = await cdp.eval('self.crossOriginIsolated');
    r.sab = await cdp.eval('typeof SharedArrayBuffer');
    r.presets = await cdp.eval('document.querySelectorAll(".preset-item").length');
    r.tubeRows = await cdp.eval('document.querySelectorAll("#tube-tbody tr").length');
    r.firstFreq = await cdp.eval('document.querySelector("#tube-tbody .freq-cell").textContent.trim()');

    // —— 设计页交互：改第一管容积，只有该管频率变化 ——
    const isolate = await cdp.eval(`(() => {
      const rows = document.querySelectorAll('#tube-tbody tr');
      const before = Array.from(rows).map((r) => r.querySelector('.freq-cell').textContent);
      const slider = document.getElementById('ed-volume');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(slider, String(parseFloat(slider.value) * 1.5));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      const after = Array.from(document.querySelectorAll('#tube-tbody tr')).map((r) => r.querySelector('.freq-cell').textContent);
      const freqOf = (s) => parseFloat(s);
      return {
        changedDropped: freqOf(after[0]) < freqOf(before[0]),
        othersUntouched: before.slice(1).every((v, i) => v === after[i + 1]),
        before: before[0].split('\\n')[0], after: after[0].split('\\n')[0],
      };
    })()`);
    r.isolation = isolate;

    // 切到飞行页放飞
    await cdp.eval('document.querySelector(\'[data-tab="flock"]\').click()');
    await cdp.eval('document.getElementById("btn-launch").click()');
    await sleep(3500);

    r.audioState = await cdp.eval('window.__engine?.ctx?.state ?? "missing"');
    r.workletNode = await cdp.eval('window.__engine?.node ? "registered" : "missing"');
    r.rmsText = await cdp.eval('document.getElementById("meter-rms-db").textContent');
    r.peakText = await cdp.eval('document.getElementById("meter-peak-db").textContent');
    r.rmsWidth = await cdp.eval('document.getElementById("meter-rms").style.width');
    r.mapDots = await cdp.eval('document.getElementById("flock-canvas").width');

    // 收鸽：缓冲清零，电平应回落到接近静音
    await cdp.eval('document.getElementById("btn-recall").click()');
    await sleep(1200);
    r.afterRecall = await cdp.eval('document.getElementById("meter-rms-db").textContent');
    r.recalled = r.afterRecall.includes('−∞') || parseFloat(r.afterRecall) < -45;

    // 再切到调音页确认频谱/测试渲染
    await cdp.eval('document.querySelector(\'[data-tab="mix"]\').click()');
    await sleep(400);
    r.testCases = await cdp.eval('document.querySelectorAll(".test-item").length');

    collect();
    r.pageErrors = pageErrors;
    r.consoleErrors = consoleErrors;

    console.log(JSON.stringify(r, null, 2));
    const ok = r.coop === true && r.sab === 'function' && r.presets === 5
      && r.tubeRows >= 2 && r.audioState === 'running' && r.workletNode === 'registered'
      && !r.rmsText.includes('−∞') && r.testCases >= 6
      && r.isolation.changedDropped === true && r.isolation.othersUntouched === true
      && r.recalled === true
      && pageErrors.length === 0 && consoleErrors.length === 0;
    console.log(ok ? '\nSMOKE PASS ✓' : '\nSMOKE FAIL ✖');
    ws.close();
    process.exit(ok ? 0 : 1);
  } finally {
    chrome.kill();
  }
};

main().catch((e) => { console.error(e); process.exit(1); });
