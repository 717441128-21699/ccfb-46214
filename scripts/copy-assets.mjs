/**
 * tsc 只编译 .ts；worklet 的 .js / .d.ts、html、css 需要原样拷到 dist。
 * 注意：不能 rm -rf 整个 dist，否则会把 tsc 刚编译出的 .js 一并删掉。
 */
import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(root, '..');

// 只清理静态资源自己的落点
await rm(join(projectRoot, 'dist', 'worklet'), { recursive: true, force: true });
await mkdir(join(projectRoot, 'dist'), { recursive: true });

const copies = [
  ['src/worklet', 'dist/worklet'],
  ['styles.css', 'dist/styles.css'],
];

for (const [from, to] of copies) {
  await cp(join(projectRoot, from), join(projectRoot, to), { recursive: true });
}

// dist/index.html 需要把 TS 入口改写为编译后的 JS
let html = await readFile(join(projectRoot, 'index.html'), 'utf8');
html = html.replace('./src/main.ts', './main.js');
await writeFile(join(projectRoot, 'dist', 'index.html'), html);
console.log('静态资源已拷贝到 dist/（入口已改写为 main.js）');
