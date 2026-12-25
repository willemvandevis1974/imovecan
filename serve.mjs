import http from 'node:http'
import fs from 'node:fs'
import { files } from './offline.mjs'
const assets = [...files, 'sw.js', 'offline-files.js']
const types = {
  html: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  svg: 'image/svg+xml',
  png: 'image/png',
  webmanifest: 'application/manifest+json',
}
const server = http.createServer((req, res) => {
  const path = req.url.split('?')[0].slice(1) || 'index.html'
  if (!assets.includes(path) || req.method !== 'GET') return res.writeHead(404).end()
  res.writeHead(200, {
    'Content-Type': types[path.split('.').pop()] + (path.endsWith('.png') ? '' : '; charset=utf-8'),
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  })
  res.end(fs.readFileSync(new URL(path, import.meta.url)))
})
server.listen(Number(process.env.PORT || 8791), '127.0.0.1', () =>
  console.log('iMove CAN • http://127.0.0.1:' + server.address().port),
)
