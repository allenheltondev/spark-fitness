/*
 * Spark's service worker: the app shell without a connection, and nothing else. Training data is not
 * its business. Requests to the API, MCP and sign-in pass it by, so no cache here ever holds
 * anything private. The build replaces the two placeholders (see vite.config.ts).
 */
/* global self, caches */
const VERSION = '__VERSION__';
/** Everything a build needs to start: hashed scripts and styles, index.html, manifest and icons. */
const SHELL = ['__SHELL__'];

const SHELL_CACHE = `spark-shell-${VERSION}`;
const SPRITE_CACHE = 'spark-sprites';
/** There are about twenty sprite sheets of up to 130 KB. */
const MAX_SPRITES = 30;

const PRIVATE = /^\/(api|mcp|\.well-known)(\/|$)/;
/** What CloudFront treats as a file. Everything else is an app route. */
const FILE = /\.(js|mjs|css|map|html|json|webmanifest|txt|xml|png|jpe?g|gif|webp|avif|svg|ico|woff2?|mp3|ogg|wav|mp4|webm|wasm|riv)$/i;

// All or nothing, past the HTTP cache. A build with a missing file never takes over.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('spark-') && name !== SHELL_CACHE && name !== SPRITE_CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

// A new build waits, so that it never swaps the app under a workout. The page asks when it is ready.
self.addEventListener('message', (event) => {
  if (event.data === 'activate') event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || request.headers.has('authorization')) return;
  if (url.origin !== self.location.origin || PRIVATE.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    // This build's own index.html, so that it always matches the scripts kept beside it.
    if (!FILE.test(url.pathname)) event.respondWith(fromShell('/index.html', request));
  } else if (SHELL.includes(url.pathname)) {
    event.respondWith(fromShell(url.pathname, request));
  } else if (url.pathname.startsWith('/sprites/')) {
    event.respondWith(sprite(event));
  }
});

async function fromShell(path, request) {
  const cache = await caches.open(SHELL_CACHE);
  return (await cache.match(path)) ?? fetch(request);
}

/** Shows the kept sheet at once and asks the server for a newer one in the background, because its name carries no hash. */
async function sprite(event) {
  const cache = await caches.open(SPRITE_CACHE);
  const kept = await cache.match(event.request.url);
  const fresh = fetch(event.request, { cache: 'no-cache' }).then(async (response) => {
    if (response.status === 200) {
      await cache.put(event.request.url, response.clone());
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_SPRITES)).map((key) => cache.delete(key)));
    }
    return response;
  });
  if (!kept) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  return kept;
}
