import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { files, offlineList } from './offline.mjs'

test('offline asset hashes are current, run npm run offline after editing app files', () => {
  assert.equal(readFileSync('offline-files.js', 'utf8'), offlineList())
})

test('installed app starts inside the Pages project with both Android icon sizes', () => {
  const manifest = JSON.parse(readFileSync('manifest.webmanifest', 'utf8'))
  const root = 'https://example.github.io/imovecan/'
  for (const key of ['scope', 'id', 'start_url']) assert.equal(new URL(manifest[key], root).href, root)
  assert.equal(manifest.display, 'standalone')
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((i) => i.sizes === size + 'x' + size && !i.purpose)
    assert.ok(files.includes(icon.src))
    const png = readFileSync(icon.src)
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
  }
})
