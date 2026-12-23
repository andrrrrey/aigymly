// Service worker: lets the installed app open without a connection.
//
//  - /_next/static/* never changes under the same name: cache first.
//  - App screens: network first, stored copy after 3 s or on failure.
//  - /api/* and router data are never touched, let alone cached. User data is
//    stored by the app itself (see src/lib/localCache.ts).
//
// Bump VERSION to drop every cache. To remove the worker from all phones, build
// with NEXT_PUBLIC_DISABLE_SW=1.
const VERSION = 'v1';
const PAGES = `aigymly-pages-${VERSION}`;
const ASSETS = `aigymly-assets-${VERSION}`;
const NAV_TIMEOUT_MS = 3000;
const MAX_ASSETS = 150;

// These pages contain no user data, so their HTML is safe to store.
const SHELL = ['/', '/programs', '/stats', '/profile', '/workout/new'];
// Always live: admin panel, payments, e-mail links.
const BYPASS = /^\/(api|admin|auth|subscribe)(\/|$)/;

const pageKey = (path) => new URL(path, self.location.origin).href;

function assetUrls(html) {
  const found = html.match(/\/_next\/static\/[^"'\\\s)<>]+/g) || [];
  return Array.from(new Set(found));
}

// Stores the screens together with every script and style they need.
async function warm() {
  const pages = await caches.open(PAGES);
  const assets = await caches.open(ASSETS);
  const needed = new Set();

  await Promise.all(
    SHELL.map(async (path) => {
      const res = await fetch(path, { cache: 'reload', credentials: 'same-origin' });
      if (!res.ok || res.redirected) return;
      const urls = assetUrls(await res.clone().text());
      // Assets first: a stored page must never point at missing files.
      await Promise.all(
        urls.map(async (url) => {
          needed.add(pageKey(url));
          if (await assets.match(url)) return;
          const asset = await fetch(url);
          if (!asset.ok) throw new Error(`asset ${asset.status}`);
          await assets.put(url, asset);
        })
      );
      await pages.put(pageKey(path), res);
    })
  );

  // Files of earlier releases pile up; drop them once there are too many.
  const keys = await assets.keys();
  if (keys.length > MAX_ASSETS) {
    await Promise.all(
      keys.filter((r) => r.url.includes('/_next/static/') && !needed.has(r.url)).map((r) => assets.delete(r))
    );
  }
}

self.addEventListener('install', (event) => {
  // A failed warm-up must not block installation: it is repeated on launch.
  event.waitUntil(warm().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const old = keys.filter((k) => k !== PAGES && k !== ASSETS);
      await Promise.all(old.map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'WARM') event.waitUntil(warm().catch(() => {}));
});

async function cacheFirst(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) await cache.put(request, res.clone()).catch(() => {});
  return res;
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(event.request);
  const update = fetch(event.request).then(async (res) => {
    if (res.ok) await cache.put(event.request, res.clone()).catch(() => {});
    return res;
  });
  if (!hit) return update;
  event.waitUntil(update.catch(() => {}));
  return hit;
}

function offlinePage() {
  return new Response(
    '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Нет связи</title><body style="font-family:system-ui;display:grid;place-content:center;min-height:90vh;text-align:center;padding:24px"><h1 style="font-size:18px">Нет соединения</h1><p style="color:#6b7280">Проверьте интернет и попробуйте ещё раз.</p><a href="">Обновить</a></body></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

async function storedPage(path) {
  const cache = await caches.open(PAGES);
  // Any workout opens from the same page: it reads the id from the address.
  const key = path.startsWith('/workout/') ? '/workout/new' : path;
  const hit = await cache.match(pageKey(key));
  if (hit) return hit;
  // A screen we don't keep: the calendar is more useful than an error.
  return (await cache.match(pageKey('/'))) ? Response.redirect('/', 302) : null;
}

async function navigate(event, path) {
  const network = fetch(event.request);
  network.catch(() => {});
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), NAV_TIMEOUT_MS);
  });
  try {
    const first = await Promise.race([network, timeout]);
    // 5xx: typically the server restarting during a deployment.
    if (first !== 'timeout' && first.status < 500) return first;
    return (await storedPage(path)) || (await network);
  } catch {
    return (await storedPage(path)) || offlinePage();
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || BYPASS.test(url.pathname)) return;

  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(request));
  } else if (/^\/(img|icons)\//.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(event));
  } else if (request.mode === 'navigate') {
    event.respondWith(navigate(event, url.pathname));
  }
});
