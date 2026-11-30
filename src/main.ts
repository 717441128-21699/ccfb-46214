import { WhistleEngine, isCrossOriginIsolated } from './engine.js';
import { DesignPage } from './pages/design-page.js';
import { FlockPage } from './pages/flock-page.js';
import { MixPage } from './pages/mix-page.js';

function initTabs(): void {
  const tabs = document.querySelectorAll('.tab');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const id = (tab as HTMLElement).dataset.tab!;
      document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
      document.getElementById(`page-${id}`)!.classList.add('active');
    });
  });
}

function initCoopStatus(): void {
  const el = document.getElementById('coop-status')!;
  if (isCrossOriginIsolated()) {
    el.textContent = '跨源隔离 ✓ SharedArrayBuffer 可用';
    el.classList.add('ok');
  } else {
    el.textContent = '⚠ 未跨源隔离，请用 npm start 打开';
    el.classList.add('bad');
  }
}

function main(): void {
  initTabs();
  initCoopStatus();

  const engine = new WhistleEngine();
  const flockPage = new FlockPage(engine);
  const designPage = new DesignPage(engine, (w) => flockPage.updateWhistle(w));
  // MixPage 的测试需要当前设计页的形制
  new MixPage(engine, flockPage, () => designPage.whistle);

  // 调试/冒烟测试钩子
  (window as unknown as { __engine: WhistleEngine }).__engine = engine;

  // 页面卸载时收声
  window.addEventListener('beforeunload', () => flockPage.recall());
}

main();
