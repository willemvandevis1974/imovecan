import http from 'node:http'
import fs from 'node:fs'
const assets = ['index.html', 'app.mjs', 'can.mjs', 'settings.mjs', 'style.css', 'icon.svg', 'demo.mjs']
const server = http.createServer((req, res) => {
  const path = req.url.split('?')[0].slice(1) || 'index.html'
  if (!assets.includes(path) || req.method !== 'GET') return res.writeHead(404).end()
  res.writeHead(200, {
    'Content-Type':
      (path.endsWith('.svg')
        ? 'image/svg+xml'
        : path.endsWith('.mjs')
          ? 'text/javascript'
          : path.endsWith('.css')
            ? 'text/css'
            : 'text/html') + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'self'; connect-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  })
  res.end(fs.readFileSync(new URL(path, import.meta.url)))
})
server.listen(Number(process.env.PORT || 8791), '127.0.0.1', () =>
  console.log('iMove CAN • http://127.0.0.1:' + server.address().port),
)
