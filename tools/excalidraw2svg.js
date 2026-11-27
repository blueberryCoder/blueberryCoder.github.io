#!/usr/bin/env node
/**
 * excalidraw2svg.js —— 用 Excalidraw 官方渲染器把 .excalidraw 转成 SVG
 *
 * 用法：
 *   npm run excalidraw                 # 转换 source/_posts 下所有 .excalidraw
 *   npm run excalidraw -- path/a.excalidraw
 *
 * 原理：起一个无头 Chrome，加载 Excalidraw 官方 UMD bundle，调用它的 exportToSvg()。
 * 所以渲染结果（手绘线条、文字排版、箭头、字体度量）与 Excalidraw 编辑器内一致，
 * 不是自己实现的近似渲染。
 *
 * 产物：
 *   source/images/excalidraw/<name>.svg       （内联到文章里，见 scripts/tag-excalidraw.js）
 *   source/images/excalidraw/Virgil.woff2     （手绘字体，SVG 里的 @font-face 引用它）
 *
 * 依赖：本机 Chrome（可用环境变量 CHROME 指定路径）、首次运行时联网下载字体。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'source', 'images', 'excalidraw');
// 文件里用的是 fontFamily=5（Excalifont，手绘体），0.17.6 的 bundle 不认识这个编号，
// 会退化成 "Segoe UI Emoji"。这里把 Excalifont 注册成同名字体来接管排版，
// 导出后再把 SVG 里的字体名改成 Excalifont。
const FONT_FILE = path.join(OUT_DIR, 'Excalifont.woff2');
const FONT_URL = 'https://unpkg.com/@excalidraw/excalidraw@0.18.1/dist/prod/fonts/Excalifont/Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2';
const FAKE_FAMILY = 'Segoe UI Emoji';
const REAL_FAMILY = 'Excalifont';
// 站点根路径（_config.yml 的 root），SVG 里的字体地址用绝对路径引用
const FONT_HREF = '/images/excalidraw/Excalifont.woff2';

const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

function findChrome() {
  const hit = CHROME_CANDIDATES.find(p => fs.existsSync(p));
  if (!hit) {
    throw new Error('找不到 Chrome，请用环境变量 CHROME 指定可执行文件路径');
  }
  return hit;
}

async function ensureFont() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (fs.existsSync(FONT_FILE)) return;
  console.log('  下载手绘字体 Excalifont.woff2 …');
  const res = await fetch(FONT_URL);
  if (!res.ok) throw new Error(`下载字体失败：HTTP ${res.status}`);
  fs.writeFileSync(FONT_FILE, Buffer.from(await res.arrayBuffer()));
}

function fontFaceCss(fontBytes, family) {
  return `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${fontBytes.toString('base64')}) format("woff2");font-display:block;}`;
}

function buildPage(elements, fontBytes) {
  const scene = JSON.stringify({
    type: 'excalidraw',
    version: 2,
    elements,
    appState: { viewBackgroundColor: '#ffffff', theme: 'light' },
    files: {},
  });
  return `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;padding:0;background:#fff}
${fontFaceCss(fontBytes, FAKE_FAMILY)}
</style>
<script crossorigin src="https://unpkg.com/react@18.2.0/umd/react.production.min.js"></script>
<script crossorigin src="https://unpkg.com/react-dom@18.2.0/umd/react-dom.production.min.js"></script>
<script src="https://unpkg.com/@excalidraw/excalidraw@0.17.6/dist/excalidraw.production.min.js"></script>
</head><body>
<script id="scene" type="application/json">${scene.replace(/<\/script>/g, '<\\/script>')}</script>
<script>
(async () => {
  await document.fonts.ready;
  const data = JSON.parse(document.getElementById('scene').textContent);
  const svg = await window.ExcalidrawLib.exportToSvg({
    elements: data.elements,
    appState: Object.assign({}, data.appState, { exportBackground: true, exportPadding: 20 }),
    files: {}
  });
  document.body.style.margin = '0';
  document.body.appendChild(svg);
  document.title = 'OK ' + svg.getAttribute('width') + 'x' + svg.getAttribute('height');
})();
</script></body></html>`;
}

function renderWithChrome(html) {
  const tmp = path.join(os.tmpdir(), `excalidraw-${process.pid}.html`);
  fs.writeFileSync(tmp, html);
  const chrome = findChrome();
  const res = spawnSync(chrome, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-breakpad',
    '--hide-scrollbars',
    `--user-data-dir=${path.join(os.tmpdir(), 'excalidraw-chrome-profile')}`,
    '--window-size=1200,800',
    '--virtual-time-budget=20000',
    '--dump-dom',
    `file://${tmp}`,
  ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  fs.unlinkSync(tmp);
  const dom = res.stdout || '';
  const start = dom.indexOf('<svg version="1.1"');
  const end = dom.indexOf('</svg>', start);
  if (start < 0 || end < 0) {
    throw new Error('Chrome 没渲染出 SVG（检查网络是否能访问 unpkg.com）');
  }
  return dom.slice(start, end + 6);
}

/** 把导出 SVG 里那个指向 unpkg 的 @font-face 换成本站字体文件，并把字体名改回 Excalifont */
function rewriteFonts(svg) {
  const fontFace = `<style class="style-fonts">@font-face{font-family:"${REAL_FAMILY}";src:url("${FONT_HREF}");}</style>`;
  return svg
    .replace(/<style class="style-fonts">[\s\S]*?<\/style>/, fontFace)
    .replace(new RegExp(`font-family="${FAKE_FAMILY}"`, 'g'), `font-family="${REAL_FAMILY}"`);
}

async function convert(file, fontBytes) {
  const scene = JSON.parse(fs.readFileSync(file, 'utf8'));
  const svg = rewriteFonts(renderWithChrome(buildPage(scene.elements || [], fontBytes)));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const out = path.join(OUT_DIR, path.basename(file, '.excalidraw') + '.svg');
  fs.writeFileSync(out, svg + '\n');
  const dims = (svg.match(/viewBox="([^"]+)"/) || [])[1];
  console.log(`  ${path.relative(ROOT, file)} -> ${path.relative(ROOT, out)}  (${dims})`);
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return walk(p);
    return d.name.endsWith('.excalidraw') ? [p] : [];
  });
}

(async () => {
  const args = process.argv.slice(2);
  const files = args.length ? args.map(a => path.resolve(a)) : walk(path.join(ROOT, 'source', '_posts'));
  await ensureFont();
  const fontBytes = fs.readFileSync(FONT_FILE);
  console.log(`converting ${files.length} file(s) with Excalidraw's own renderer:`);
  for (const f of files) await convert(f, fontBytes);
  console.log('\n提示：SVG 内容不在 Hexo 的依赖图里，转换后先 `npx hexo clean` 再 generate，否则文章仍用旧图。');
})().catch(err => {
  console.error(err.message);
  process.exit(1);
});
