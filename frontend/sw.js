const cachePrefix = 'folio-shell:'
const cacheName = cachePrefix + '__BUILD_HASH__'
const shell = '/index.html'
const precache = new Set([shell, .../* __BUILD_ASSETS__ */ []])

async function cached(request) {
  const cache = await caches.open(cacheName)
  return cache.match(request)
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    await cache.addAll([...precache].map((url) => new Request(url, { cache: 'reload' })))
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter((name) => name.startsWith(cachePrefix) && name !== cacheName).map((name) => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') event.waitUntil(self.skipWaiting())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || /^\/(?:api|mcp|share|s)(?:\/|$)/.test(url.pathname)) return

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await cached(shell)) ?? Response.error()))
  } else if (!url.search && precache.has(url.pathname) && !request.headers.has('Range')) {
    event.respondWith(cached(request).then((response) => response ?? fetch(request)))
  }
})
