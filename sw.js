/* 离线缓存：页面走网络优先，静态资源走缓存优先 + 后台更新
   注意：ASSETS 必须覆盖 js/ 下全部模块与 css/ 全部分片，
   改完请跑 node _tools/test6.mjs —— 它会扫描静态 import 与本清单对比。 */
const CACHE = 'study-tracker-v45';
const CACHE_PREFIX = 'study-tracker-';
/* 应用外壳的绝对地址：以 scope 为准，子目录部署也能算对 */
const SHELL_URL = new URL('index.html', self.registration ? self.registration.scope : self.location.href);
const SHELL_DIR = new URL('./', SHELL_URL);
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './css/styles.css',
  './css/parts/log.css',
  './css/parts/stats.css',
  './css/parts/sheets.css',
  './css/parts/me.css',
  './css/parts/achievements.css',
  './css/parts/calendar.css',
  './css/parts/plan.css',
  './css/parts/memory.css',
  './css/parts/goals.css',
  './css/parts/monthly.css',
  './css/parts/insights.css',
  './css/parts/weekly.css',
  './css/parts/templates.css',
  './css/parts/todos.css',
  './js/app.js',
  './js/util.js',
  './js/store.js',
  './js/csv.js',
  './js/timer.js',
  './js/sheets.js',
  './js/report.js',
  './js/install.js',
  './js/views/home.js',
  './js/views/log.js',
  './js/views/subjects.js',
  './js/views/timer.js',
  './js/views/stats.js',
  './js/views/me.js',
  './js/views/review.js',
  './js/views/achievements.js',
  './js/views/calendar.js',
  './js/views/plan.js',
  './js/views/memory.js',
  './js/views/goals.js',
  './js/views/monthly.js',
  './js/views/insights.js',
  './js/views/weekly.js',
  './js/views/templates.js',
  './js/views/todos.js',
];

/* 离线兜底页：连应用外壳都没缓存住时，给用户一个能看懂的页面，而不是断网白屏 */
const OFFLINE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>离线 · 学习记录</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6fb;color:#111421;
    font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",system-ui,sans-serif}
  .box{max-width:320px;padding:28px 24px;text-align:center}
  h1{margin:0 0 8px;font-size:19px}
  p{margin:0 0 18px;color:#5b6377}
  a{display:inline-block;padding:10px 22px;border-radius:12px;background:#4f6df5;color:#fff;
    font-weight:600;text-decoration:none}
</style>
</head>
<body>
  <div class="box">
    <h1>现在没有网络</h1>
    <p>学习记录已经缓存到本机，联网后重新打开就能继续使用。</p>
    <a href="./">重新加载</a>
  </div>
</body>
</html>`;

/* 只缓存真正可用的响应：2xx，且不是 opaque / opaqueredirect
   （no-cors 跨域响应拿不到状态码，缓存下来会变成永远“成功”的坏数据） */
function cacheable(res) {
  return Boolean(res && res.ok && res.type !== 'opaque' && res.type !== 'opaqueredirect');
}

/* 写缓存失败（配额满 / 隐私模式）只影响离线能力，不该打断当前这次请求 */
function putInCache(req, res) {
  if (!cacheable(res)) return;
  const copy = res.clone();
  caches.open(CACHE)
    .then((c) => c.put(req, copy))
    .catch((err) => console.warn('[sw] 写入缓存失败', req.url, err));
}

function isShellRequest(url) {
  return url.pathname === SHELL_DIR.pathname || url.pathname === SHELL_URL.pathname;
}

/* 深层路径交给外壳路由。页面里的 ./js/app.js 是按文档地址解析的，
   深层地址下会变成 /deep/js/app.js，所以补一个 <base> 指回 scope 根目录。
   不用 302 是因为离线时重定向后的请求拿不到缓存，页面会白屏。 */
function withBase(html) {
  if (!html || /<base[\s>]/i.test(html)) return html;
  return html.replace(/<head(\s[^>]*)?>/i, (tag) => `${tag}<base href="${SHELL_DIR.href}">`);
}

function htmlResponse(html) {
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

let shellHtmlPromise = null;

function shellHtml() {
  if (!shellHtmlPromise) {
    shellHtmlPromise = (async () => {
      const res = (await caches.match(SHELL_URL.href)) || (await caches.match('./'));
      return res ? res.text() : null;
    })().catch(() => {
      shellHtmlPromise = null;
      return null;
    });
  }
  return shellHtmlPromise;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 应用外壳必须装进缓存，否则宁可保留旧版本；其余分片允许个别失败
    const REQUIRED = new Set(['./', './index.html', './manifest.webmanifest']);
    await Promise.all(ASSETS.map(async (url) => {
      try {
        // cache: 'reload' 绕过 HTTP 缓存，保证新版本装进来的是新文件
        await cache.add(new Request(url, { cache: 'reload' }));
      } catch (err) {
        if (REQUIRED.has(url)) throw err;
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    shellHtmlPromise = null;
    // 只清理本应用的旧版本缓存，不误删同源下其它应用的 Cache Storage
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k !== CACHE && k.startsWith(CACHE_PREFIX))
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // 带 Range 的请求（音视频拖动）交给网络，避免把 206 分片写进缓存
  if (req.headers.has('range')) return;

  // 页面导航：先网络，失败再用缓存（保证能拿到最新版本）
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const src = new URL(req.url);
      const needsBase = !isShellRequest(src);
      let res = null;
      try {
        res = await fetch(req);
      } catch (err) {
        res = null;
      }
      if (res && res.ok) {
        if (!needsBase) {
          putInCache(req, res);
          return res;
        }
        // 服务器可能有 SPA 重写；同样补 <base>，否则深层地址下模块加载不出来
        const type = res.headers.get('content-type') || '';
        if (type.includes('text/html')) {
          return htmlResponse(withBase(await res.clone().text()));
        }
        return res;
      }
      // 离线 / 深层链接 404：本次导航的缓存 → 应用外壳 → 内置离线页
      const exact = await caches.match(req);
      if (exact) return exact;
      const shell = await shellHtml();
      if (shell) return htmlResponse(needsBase ? withBase(shell) : shell);
      return htmlResponse(withBase(OFFLINE_HTML));
    })());
    return;
  }

  // 静态资源：缓存优先 + 后台静默更新
  e.respondWith((async () => {
    const hit = await caches.match(req);
    const network = fetch(req)
      .then((res) => {
        putInCache(req, res);
        return res;
      })
      .catch(() => {
        if (hit) return hit;
        // 既没缓存又没网：明确返回失败，别让页面拿到半截内容
        return new Response('', { status: 504, statusText: 'Offline' });
      });
    return hit || network;
  })());
});
