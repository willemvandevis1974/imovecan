// The browser waits for all open clients to close before activating an update.
// Never force a reload or replace code during an active USB session.
importScripts('./offline-files.js')
const prefix = 'imovecan-' + self.registration.scope + '-'
const cacheName = prefix + revision
const root = new URL('./', self.location.href)
const files = new Map(
  Object.entries(assets).map(([file, integrity]) => [new URL(file, root).href, integrity]),
)

self.addEventListener('install', (event) => {
  // A stale or incomplete deployment must not replace the working copy.
  const requests = Array.from(
    files,
    ([url, integrity]) => new Request(url, { cache: 'reload', integrity }),
  )
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(requests)))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(prefix) && key !== cacheName)
            .map((key) => caches.delete(key)),
        ),
      ),
  )
})

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return
  const url = new URL(event.request.url)
  url.search = ''
  if (url.href === root.href) url.pathname += 'index.html'
  if (!files.has(url.href)) return
  event.respondWith(
    caches.open(cacheName).then(async (cache) => {
      const saved = await cache.match(url.href)
      if (saved) return saved
      const response = await fetch(url.href, { integrity: files.get(url.href) })
      if (response.ok) await cache.put(url.href, response.clone()).catch(() => {})
      return response
    }),
  )
})
