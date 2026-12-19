/* 九州バンライフ 台風避難ナビ — Service Worker
 *   アプリ本体・避難場所データ : ネット優先（落ちていればキャッシュ）
 *   地図タイル・ハザードタイル : キャッシュ優先（見た範囲はオフラインでも出る）
 *   気象・標高などのAPI        : ネット優先（落ちていれば前回の値）
 *   キキクル（いまの危険度）   : 常にネットから。古い危険度を出さないため保存しない
 */
const VER = 'v3';
const SHELL = 'kvs-shell-' + VER, TILES = 'kvs-tiles-' + VER, API = 'kvs-api-' + VER;
const PRECACHE = [
  './', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png',
  'data/areas.json', 'data/meta.json', 'data/michinoeki.json', 'data/rivers.json',
  'data/shelters-40.json', 'data/shelters-41.json', 'data/shelters-42.json', 'data/shelters-43.json',
  'data/shelters-44.json', 'data/shelters-45.json', 'data/shelters-46.json',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
];
const TILE_HOSTS = ['cyberjapandata.gsi.go.jp', 'disaportaldata.gsi.go.jp'];
const MAX_TILES = 1500, MAX_API = 300;

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    // 1つ失敗しても全体は止めない
    await Promise.allSettled(PRECACHE.map(u => c.add(new Request(u, u.startsWith('http') ? { mode: 'cors' } : { mode: 'same-origin', cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('kvs-') && ![SHELL, TILES, API].includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function networkFirst(req, cacheName) {
  const c = await caches.open(cacheName);
  try {
    // アプリ本体はブラウザのHTTPキャッシュを素通りさせ、更新がすぐ反映されるようにする
    const res = await (cacheName === SHELL ? fetch(req.url, { cache: 'no-cache' }) : fetch(req));
    if (res.ok) {
      c.put(req, res.clone());
      if (cacheName === API && Math.random() < 0.05) trim(c, MAX_API);
    }
    return res;
  } catch (err) {
    const hit = await c.match(req, { ignoreSearch: cacheName === SHELL });
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req, cacheName) {
  const c = await caches.open(cacheName);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.status === 404) {                    // 404（その場所に指定なし）も覚えておく
    c.put(req, res.clone());
    if (Math.random() < 0.03) trim(c, MAX_TILES);
  }
  return res;
}
async function trim(c, max) {
  const keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await c.delete(k);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) { e.respondWith(networkFirst(req, SHELL)); return; }
  if (url.hostname === 'unpkg.com') { e.respondWith(cacheFirst(req, SHELL)); return; }
  if (TILE_HOSTS.includes(url.hostname) && /\.png$/.test(url.pathname)) { e.respondWith(cacheFirst(req, TILES)); return; }
  if (/(\.|^)jma\.go\.jp$/.test(url.hostname) && url.pathname.includes('/jmatile/data/risk/')) return;
  if (/(\.|^)jma\.go\.jp$|(\.|^)gsi\.go\.jp$|(\.|^)open-meteo\.com$/.test(url.hostname)) { e.respondWith(networkFirst(req, API)); return; }
});
