// Synthetic, editable offline example. Never written to a device.
import { checksum } from './settings.mjs'
export function demo() {
  const b = {},
    str = (s) => new TextEncoder().encode(s)
  b['2:6002'] = str('CR A101.C')
  b['2:6001'] = str('CRA101C3615-DEMO')
  b['3:6002'] = str('DP E165.CAN')
  b['2:3203'] = new Uint8Array([0xac, 13, 192, 1, 201, 8])
  b['2:62d9'] = new Uint8Array([1, 0])
  b['3:630b'] = new Uint8Array([0, 80, 195, 0, 0, 0, 0, 0])
  const p = (b['2:6011'] = new Uint8Array(64)),
    a = (b['2:6010'] = new Uint8Array(64))
  b['2:6012'] = new Uint8Array(64)
  p.set([36, 15])
  p.set([16, 39], 7)
  p[15] = 32
  p[20] = 6
  p.set([5, 20, 5], 9)
  p.set([70, 5, 140, 11], 22)
  p.set([5, 10, 25, 40, 50, 60, 80, 100, 100], 40)
  p.fill(100, 49, 58)
  p[63] = checksum(p)
  a.fill(1, 1, 10)
  const v = new DataView(a.buffer)
  ;[20, 20, 40, 60, 80, 100, 200, 300, 450, 500].forEach((x, i) => v.setUint16(10 + 2 * i, x, true))
  return b
}
