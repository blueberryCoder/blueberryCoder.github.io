/* global hexo */

'use strict';

// 站点 UI 语言固定跟随 _config.yml 的 language（本文站是 en），
// 但每篇文章可以用 front-matter 的 `lang:` 声明正文语言，
// 从而让 <html lang="..."> 和 og:locale 跟着文章走。
//
// Hexo 自带的 i18n 过滤器会用 page.lang 去切 UI 文案（见
// node_modules/hexo/dist/plugins/filter/template_locals/i18n.js），
// 那样中文文章会把侧栏/菜单也切成中文；这里在它之后（priority 20）
// 把 i18n 重新绑回站点语言，只保留 page.lang 给模板用。

hexo.extend.filter.register('template_locals', locals => {
  const { page, config } = locals;
  const i18n = hexo.theme.i18n;
  const languages = [].concat(config.language);

  // UI 文案：始终使用站点语言（config.language），失败时回退到主题自带的语言表
  locals.__ = i18n.__(languages);
  locals._p = i18n._p(languages);

  // 正文语言：front-matter 没写就跟随站点语言
  page.lang = page.lang || page.content_lang || languages[0];
}, 20);
