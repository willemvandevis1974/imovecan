// Adapted from mdi-9/bafang_canable_pro (4eaa737), GPL-3.0-or-later.
// Only one multi-frame transaction can be in flight on the tool address.
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const hex = (data) => Array.from(data, (b) => b.toString(16).padStart(2, '0')).join('')
export const u16 = (b, i = 0) => b[i] | (b[i + 1] << 8)
export const u32 = (b, i = 0) => u16(b, i) + 65536 * u16(b, i + 2)
export const text = (bytes) => new TextDecoder().decode(bytes).replaceAll('\0', '').trim()
export const filters = [{ vendorId: 0x1d50, productId: 0x606f }]
// The browser owns initial pairing. Only previously granted adapters can be
// selected without opening the native picker.
export async function selectAdapter(usb, choose = false) {
  if (!choose && usb.getDevices) {
    const devices = await usb.getDevices()
    const first = devices.find((d) =>
      filters.some((f) => f.vendorId === d.vendorId && f.productId === d.productId),
    )
    if (first) return first
  }
  return usb.requestDevice({ filters })
}
const words = (...list) => {
  const b = new Uint8Array(list.length * 4)
  list.forEach((v, i) => new DataView(b.buffer).setUint32(i * 4, v, true))
  return b
}
export function packet(node, op, cmd, bytes, echo) {
  const b = new Uint8Array(20)
  b.set(words(echo, 0x85000000 | (node << 19) | (op << 16) | cmd))
  b[8] = bytes.length
  b.set(bytes, 12)
  return b
}
const req = (request) => ({
  requestType: 'vendor',
  recipient: 'interface',
  request,
  value: 0,
  index: 0,
})
export class Adapter {
  constructor(device) {
    this.device = device
    this.echo = 0
  }
  async setup(code, ...data) {
    const b = words(...data)
    const result = await this.device.controlTransferOut(req(code), b)
    if (result.status !== 'ok' || result.bytesWritten !== b.length) throw Error('CANable setup failed')
  }
  async open(receive, failed) {
    const d = this.device
    await d.open()
    if (!d.configuration) await d.selectConfiguration(1)
    await d.claimInterface(0)
    this.claimed = true
    let cap
    try {
      cap = await d.controlTransferIn(req(4), 40)
    } catch {
      cap = null
    }
    if (cap?.status !== 'ok') {
      // Some CANables stall EP0 after first enumeration on macOS.
      await d.releaseInterface(0)
      this.claimed = false
      await d.reset()
      if (!d.configuration) await d.selectConfiguration(1)
      await d.claimInterface(0)
      this.claimed = true
      cap = await d.controlTransferIn(req(4), 40)
    }
    if (cap.status !== 'ok' || cap.data.byteLength !== 40 || cap.data.getUint32(4, true) !== 48000000)
      throw Error('Expected the 48 MHz CANable. Reconnect USB and close other CAN software.')
    await this.setup(2, 0, 0)
    await this.setup(1, 1, 12, 2, 2, 12)
    await this.setup(2, 1, 0)
    this.active = true
    this.pump(receive).catch((e) => {
      if (this.active) failed(e)
    })
  }
  async pump(receive) {
    while (this.active) {
      const r = await this.device.transferIn(1, 32)
      if (!this.active) return
      if (r.status !== 'ok' || r.data.byteLength !== 20) throw Error('Malformed USB packet')
      const v = r.data,
        id = v.getUint32(4, true),
        n = v.getUint8(8)
      if (v.getUint32(0, true) !== 0xffffffff || id >>> 29 !== 4 || n > 8 || v.getUint8(9) !== 0)
        continue
      receive(id & 0x1fffffff, new Uint8Array(v.buffer, v.byteOffset + 12, n).slice())
    }
  }
  async send(node, op, cmd, data = []) {
    if (!this.active) throw Error('Adapter disconnected')
    this.echo = (this.echo + 1) % 10
    const r = await this.device.transferOut(2, packet(node, op, cmd, data, this.echo))
    if (r.status !== 'ok' || r.bytesWritten !== 20) throw Error('USB transfer failed')
  }
  async close() {
    this.active = false
    try {
      if (this.claimed) await this.setup(2, 0, 0)
    } finally {
      this.claimed = false
      await this.device.close()
    }
  }
}

export function writeFrames(cmd, data) {
  if (data.length <= 8) return [[0, cmd, data]]
  if (data.length !== 64) throw Error('Unexpected block size')
  const frames = [
    [0, cmd, [64]],
    [4, cmd, data.slice(0, 8)],
  ]
  for (let i = 8; i < 64; i += 8) frames.push([i === 56 ? 6 : 5, i / 8 - 1, data.slice(i, i + 8)])
  return frames
}
export class Protocol {
  constructor(adapter, onData = () => {}) {
    this.io = adapter
    this.onData = onData
  }
  receive(id, b) {
    const node = id >>> 24,
      target = (id >>> 19) & 31,
      op = (id >>> 16) & 7,
      cmd = id & 65535
    if (target !== 5) {
      this.onData(id, b)
      return
    }
    const p = this.pending
    if (!p || node !== p.node) return
    if (op === 3 && (cmd === p.cmd || p.buf || p.writing))
      return p.fail(Error('Bike rejected ' + p.key))
    if (p.writing) return
    if (op === 2 && cmd === p.cmd && !p.buf) return p.ok(b)
    if (op === 4 && cmd === p.cmd && !p.buf) {
      const n = u16(b)
      if (n < 1 || n > 256) return p.fail(Error('Bad length for ' + p.key))
      p.buf = new Uint8Array(n)
      p.pos = 0
    } else if ((op === 5 || op === 6) && p.buf) {
      if ((cmd & 255) !== p.pos / 8 || b.length !== Math.min(8, p.buf.length - p.pos))
        return p.fail(Error('Out-of-order data for ' + p.key))
      p.buf.set(b, p.pos)
      p.pos += b.length
      if (op === 6 && p.pos !== p.buf.length) return p.fail(Error('Short block ' + p.key))
    } else return
    const complete = p.pos === p.buf.length
    this.io.send(node, 2, p.cmd, [0]).then(() => {
      if (complete) p.ok(p.buf)
    }, p.fail)
  }
  read(key) {
    if (this.pending) throw Error('CAN bus busy')
    const [node, cmd] = address(key)
    return new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        if (this.pending !== p) return
        clearTimeout(timer)
        this.pending = null
        fn(value)
      }
      const p = { node, cmd, key, ok: (v) => finish(resolve, v), fail: (e) => finish(reject, e) }
      this.pending = p
      const timer = setTimeout(
        () => p.fail(Error('No reply for ' + key + '. Check the display power.')),
        1300,
      )
      this.io.send(node, 1, cmd).catch(p.fail)
    })
  }
  async write(key, bytes, guard) {
    if (this.pending) throw Error('CAN bus busy')
    if (!['2:3203', '2:6010', '2:6011', '2:6012', '2:62d9', '3:630b'].includes(key))
      throw Error('Read-only command')
    const [node, cmd] = address(key)
    const data = node === 3 ? bytes.slice(0, 4) : bytes
    const p = {
      node,
      cmd,
      key,
      writing: true,
      fail: (e) => {
        p.error = e
      },
    }
    this.pending = p
    try {
      for (const [op, code, part] of writeFrames(cmd, data)) {
        guard()
        if (p.error) throw p.error
        await this.io.send(node, op, code, part)
        await wait(20)
      }
      await wait(220)
      if (p.error) throw p.error
    } finally {
      this.pending = null
    }
  }
}
function address(key) {
  const [node, cmd] = key.split(':')
  return [Number(node), parseInt(cmd, 16)]
}

export function telemetry(id, b) {
  const node = id >>> 24,
    cmd = id & 65535
  if (node === 2) {
    if (cmd === 0x3201 && b.length === 8)
      return {
        speed: u16(b) / 100,
        current: u16(b, 2) / 100,
        voltage: u16(b, 4) / 100,
        power: (u16(b, 2) * u16(b, 4)) / 1e4,
        controller: b[6] === 255 ? null : b[6] - 40,
        motor: b[7] === 255 ? null : b[7] - 40,
      }
    if (cmd === 0x3200 && b.length === 8)
      return { cadence: b[3], torque: u16(b, 4), range: u16(b, 6) === 65535 ? null : u16(b, 6) / 100 }
    if (cmd === 0x320e && b.length === 8) return { odo: u32(b) / 100, trip: u32(b, 4) / 100 }
  }
  if (node === 3 && cmd === 0x6300 && b.length >= 3)
    return {
      levels: b[0] & 15,
      pas: { 0: 0, 12: 1, 2: 2, 3: 3, 6: 'Walk' }[b[1]] ?? '?',
      light: b[2] & 1 ? 'On' : 'Off',
    }
  if (node === 3 && cmd === 0x6303 && b.length) return { sleep: b[0] === 255 ? 'Off' : b[0] }
  if (node === 4) {
    if (cmd === 0x3401 && b.length >= 5)
      return { packV: u16(b, 2) / 100, packA: ((u16(b) << 16) >> 16) / 100, packTemp: b[4] - 40 }
    if (cmd === 0x3400 && b.length >= 7)
      return { soc: b[4], health: b[6], capacity: u16(b) / 1000, left: u16(b, 2) / 1000 }
    if (cmd >= 0x3410 && cmd <= 0x3412 && b.length === 8) {
      const cells = {}
      for (let i = 0; i < 4; i++) {
        const k = (cmd - 0x3410) * 4 + i
        if (k < 10) cells['cell' + k] = u16(b, i * 2) / 1000
      }
      return cells
    }
  }
  return {}
}
