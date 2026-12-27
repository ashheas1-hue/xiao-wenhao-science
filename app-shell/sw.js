/* 小问号科学屋 Service Worker — relative-path routing + anti-poisoning validation */
'use strict';

const SHELL_CACHE = 'shell-__SHELL_HASH__';
const CATALOG_CACHE = 'catalog-v1';
const EPISODE_CACHE = 'episodes-v1';
const COVER_CACHE = 'covers-v1';

const PRECACHE_ICON_PATHS = [
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

function scopeUrl() {
  return new URL('./', self.registration.scope);
}

async function fetchWithTimeout(requestOrUrl, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const opts = Object.assign({}, init || {}, { signal: controller.signal });
    return await fetch(requestOrUrl, opts);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCleanShellHtml() {
  const rootUrl = scopeUrl().href;
  const res = await fetchWithTimeout(rootUrl, { cache: 'no-cache' }, 5000);
  if (!res || !res.ok || res.redirected) {
    throw new Error('Invalid shell response');
  }
  const html = await res.text();
  if (!html.includes('id="xiao-wenhao-shell"')) {
    throw new Error('Captive portal or unexpected shell HTML');
  }
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
}

async function fetchCleanCatalog(canonicalUrl) {
  const res = await fetchWithTimeout(canonicalUrl, { cache: 'no-cache' }, 4000);
  if (!res || !res.ok || res.redirected) {
    throw new Error('Bad catalog status');
  }
  const text = await res.text();
  const parsed = JSON.parse(text);
  if (!parsed || !Array.isArray(parsed.episodes) || parsed.episodes.length === 0) {
    throw new Error('Empty or invalid catalog JSON');
  }
  return new Response(text, {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

async function fetchCleanStaticAsset(url, isManifest) {
  const res = await fetchWithTimeout(url, { cache: 'no-cache' }, 5000);
  if (!res || !res.ok || res.redirected) {
    throw new Error('Bad static asset: ' + url);
  }
  if (isManifest) {
    const text = await res.text();
    const parsed = JSON.parse(text);
    if (!parsed || !parsed.name) throw new Error('Invalid manifest JSON');
    return new Response(text, {
      status: 200,
      headers: { 'Content-Type': 'application/manifest+json; charset=utf-8' }
    });
  }
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!ctype.startsWith('image/')) {
    throw new Error('Non-image icon response: ' + ctype);
  }
  const buf = await res.arrayBuffer();
  return new Response(buf, {
    status: 200,
    headers: { 'Content-Type': ctype }
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      const catalogCache = await caches.open(CATALOG_CACHE);
      const base = scopeUrl();

      // Shell HTML MUST succeed — never silently install an empty shell and wipe the working old one!
      const cleanShell = await fetchCleanShellHtml();
      await shellCache.put(base.href, cleanShell);

      // Precache & validate manifest and PNG icons
      const manifestUrl = new URL('./manifest.webmanifest', base).href;
      const cleanManifest = await fetchCleanStaticAsset(manifestUrl, true);
      await shellCache.put(manifestUrl, cleanManifest);

      await Promise.all(
        PRECACHE_ICON_PATHS.map(async (rel) => {
          const url = new URL(rel, base).href;
          const cleanIcon = await fetchCleanStaticAsset(url, false);
          await shellCache.put(url, cleanIcon);
        })
      );

      // Precache catalog.json into dedicated non-rotated catalog-v1 so Day-1 offline works immediately
      const catalogUrl = new URL('./catalog.json', base).href;
      try {
        const cleanCatalog = await fetchCleanCatalog(catalogUrl);
        await catalogCache.put(catalogUrl, cleanCatalog);
      } catch (e) {
        // Keep install alive if an older valid catalog-v1 already exists
        if (!(await catalogCache.match(catalogUrl))) {
          throw e;
        }
      }

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.map((name) => {
          // Rotate ONLY old shell-* caches; preserve catalog-v1, episodes-v1, covers-v1
          if (name.startsWith('shell-') && name !== SHELL_CACHE) {
            return caches.delete(name);
          }
          return Promise.resolve();
        })
      );
      await self.clients.claim();
    })()
  );
});

async function handleShellRoot() {
  const cache = await caches.open(SHELL_CACHE);
  const key = scopeUrl().href;
  try {
    const cleanRes = await fetchCleanShellHtml();
    await cache.put(key, cleanRes.clone());
    return cleanRes;
  } catch (e) {
    const cached = await cache.match(key);
    if (cached) return cached;
    return new Response(
      '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><body style="font-family:sans-serif;text-align:center;padding:48px;background:#FFF8EC;color:#3A4652"><h2>小问号科学屋</h2><p>暂时离线啦，请连接网络后再打开一次。</p></body></html>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function handleCatalog(canonicalUrl) {
  const cache = await caches.open(CATALOG_CACHE);
  try {
    const cleanRes = await fetchCleanCatalog(canonicalUrl);
    await cache.put(canonicalUrl, cleanRes.clone());
    return cleanRes;
  } catch (e) {
    const cached = await cache.match(canonicalUrl);
    if (cached) {
      const body = await cached.text();
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Catalog-Fallback': '1'
        }
      });
    }
    return new Response(JSON.stringify({ episodes: [], offlineError: true }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}

async function handleEpisode(canonicalUrl) {
  const cache = await caches.open(EPISODE_CACHE);
  const cached = await cache.match(canonicalUrl);
  if (cached) return cached;

  try {
    const res = await fetchWithTimeout(canonicalUrl, { cache: 'no-cache' }, 20000);
    if (!res || !res.ok || res.redirected) {
      return new Response('Episode unavailable', { status: 502 });
    }
    const html = await res.text();
    if (!html.includes('id="episode-meta"')) {
      return new Response('Invalid episode HTML', { status: 502 });
    }
    const cleanRes = new Response(html, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
    await cache.put(canonicalUrl, cleanRes.clone());
    return cleanRes;
  } catch (e) {
    return new Response('Episode offline', { status: 503 });
  }
}

async function handleCover(canonicalUrl, relPath) {
  const cache = await caches.open(COVER_CACHE);
  const cached = await cache.match(canonicalUrl);
  if (cached) return cached;

  try {
    const res = await fetchWithTimeout(canonicalUrl, { cache: 'no-cache' }, 10000);
    if (!res || !res.ok || res.redirected) {
      return new Response('', { status: 502 });
    }
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!ctype.startsWith('image/')) {
      return new Response('', { status: 502 });
    }
    if (relPath.endsWith('.svg')) {
      const svgText = await res.text();
      if (!svgText.includes('<svg')) {
        return new Response('', { status: 502 });
      }
      const cleanSvg = new Response(svgText, {
        status: 200,
        headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' }
      });
      await cache.put(canonicalUrl, cleanSvg.clone());
      return cleanSvg;
    }
    const buf = await res.arrayBuffer();
    const cleanImg = new Response(buf, {
      status: 200,
      headers: { 'Content-Type': ctype }
    });
    await cache.put(canonicalUrl, cleanImg.clone());
    return cleanImg;
  } catch (e) {
    return new Response('', { status: 503 });
  }
}

async function handleStaticAsset(canonicalUrl, isManifest) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(canonicalUrl);
  if (cached) return cached;
  try {
    const cleanRes = await fetchCleanStaticAsset(canonicalUrl, isManifest);
    await cache.put(canonicalUrl, cleanRes.clone());
    return cleanRes;
  } catch (e) {
    return new Response('', { status: 503 });
  }
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const base = scopeUrl();
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== base.origin || !reqUrl.pathname.startsWith(base.pathname)) {
    return;
  }

  const relPath = reqUrl.pathname.slice(base.pathname.length);
  const canonicalUrl = reqUrl.origin + reqUrl.pathname + reqUrl.search;

  if (relPath === '' || relPath === 'index.html') {
    event.respondWith(handleShellRoot());
    return;
  }
  if (relPath === 'catalog.json') {
    event.respondWith(handleCatalog(canonicalUrl));
    return;
  }
  if (relPath.startsWith('episodes/')) {
    event.respondWith(handleEpisode(canonicalUrl));
    return;
  }
  if (relPath.startsWith('covers/')) {
    event.respondWith(handleCover(canonicalUrl, relPath));
    return;
  }
  if (relPath === 'manifest.webmanifest') {
    event.respondWith(handleStaticAsset(canonicalUrl, true));
    return;
  }
  if (relPath.startsWith('icons/')) {
    event.respondWith(handleStaticAsset(canonicalUrl, false));
  }
});
