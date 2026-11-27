/* global hexo */

'use strict';

const fs = require('fs');
const path = require('path');

/**
 * {% excalidraw plt_call %}
 *
 * 把 source/images/excalidraw/plt_call.svg 内联到正文里（矢量、可缩放、文字可选中），
 * 而不是用 PNG。
 *
 * 工作流：
 *   1. 用 Excalidraw 画图，保存成 source/_posts/xxx/xxx.excalidraw；
 *   2. npm run excalidraw  （= node tools/excalidraw2svg.js，生成 source/images/excalidraw/*.svg）
 *   3. 正文里写 {% excalidraw xxx %}
 *
 * 内联的好处：不额外发请求、跟随主题缩放；缺点是同一张图在多个页面出现会重复输出。
 */

hexo.extend.tag.register('excalidraw', function (args) {
  const name = (args[0] || '').trim();
  if (!name) {
    throw new Error('[excalidraw] 用法：{% excalidraw <文件名，不含 .svg> %}');
  }

  const file = path.join(hexo.source_dir, 'images', 'excalidraw', `${name}.svg`);
  if (!fs.existsSync(file)) {
    throw new Error(`[excalidraw] 找不到 ${file}，先执行 npm run excalidraw`);
  }

  const svg = fs.readFileSync(file, 'utf8')
    .replace(/<\?xml[^>]*\?>\s*/, '')
    .replace(/\s+width="[^"]*"/, '')
    .replace(/\s+height="[^"]*"/, '');

  return `<figure class="excalidraw-figure">${svg.trim()}</figure>`;
});
