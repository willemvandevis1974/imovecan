import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from './demo.mjs'
import {
  keys,
  reviewChecksum,
  repairChecksum,
  estimate,
  pasSpeedEstimate,
  assistEstimate,
  values,
  fields,
  ride,
  checksum,
  plan,
  apply,
  restore,
  backup,
  slots,
} from './settings.mjs'
import { hex, packet, writeFrames, telemetry, Protocol } from './can.mjs'

test('PAS estimates match the measured H700 speeds and interpolate between adjacent points', () => {
  const b = demo()
  const v = { ...values(b), limit3: 65, limit5: 75, limit9: 100 }
  assert.deepEqual(
    slots.map((i) => pasSpeedEstimate(b, v, i)),
    [23.5, 26.5, 30].map((kmh) => ({ kmh, source: 'Measured' })),
  )
  for (const [percent, kmh] of [[70, 25], [76, 26.64], [80, 27.2], [90, 28.6]]) {
    assert.deepEqual(pasSpeedEstimate(b, { ...v, limit3: percent }, 3), { kmh, source: 'Interpolated' })
  }
})

test('PAS estimates distinguish low settings, drivetrain changes, top speed caps and invalid inputs', () => {
  const b = demo()
  const v = { ...values(b), limit3: 65, limit5: 75, limit9: 100 }
  const estimateSlot = (i, edits = {}) => pasSpeedEstimate(b, { ...v, ...edits }, i)
  assert.equal(estimateSlot(3, { speed: 25 }).kmh, 23.5)
  assert.deepEqual(estimateSlot(5, { speed: 25 }), { kmh: 25, source: 'Top speed cap' })
  assert.equal(estimateSlot(1, { limit1: 0 }).kmh, 0)
  assert.deepEqual(estimateSlot(3, { limit3: 39 }), { kmh: 14.1, source: 'Below range' })
  assert.deepEqual(estimateSlot(9, { rpm: 1478 }), { kmh: 15, source: 'Scaled estimate' })
  assert.equal(estimateSlot(9, { reduction: 27 }).kmh, 15)
  assert.equal(estimateSlot(9, { circ: 2000 }).kmh.toFixed(1), '26.7')
  for (const edits of [
    { limit3: NaN },
    { limit3: 101 },
    { reduction: 0 },
    { rpm: 0 },
    { speed: NaN },
    { circ: 0 },
  ])
    assert.equal(estimateSlot(3, edits), null)
})

test('three display choices resolve to the slots used by the controller', () => {
  const b = demo(),
    v = values(b)
  assert.deepEqual(
    slots.map((i) => [v['current' + i], v['ratio' + i]]),
    [
      [25, 40],
      [50, 80],
      [100, 450],
    ],
  )
  assert.equal(estimate(b, v).toFixed(2), '29.55')
  assert.equal(v.speed, 35)
  assert.equal(v.circ, 2249)
  b['2:6017'] = new Uint8Array(256)
  b['2:6017'][164] = 80
  assert.deepEqual(ride(b, 3), { km: 0.8, seconds: 0 })
})
test('all mapped fields round trip without disturbing neighbours or mutating the source', () => {
  const b = demo(),
    base = values(b)
  for (const [id, f] of Object.entries(fields)) {
    let x = base[id] + 1 / f.scale
    if (x > f.max) x = base[id] - 1 / f.scale
    if (f.options) x = +Object.keys(f.options).find((k) => +k !== base[id])
    const edits = { [id]: x }
    if (id.endsWith('_4')) edits[id.slice(0, -1) + '3'] = 5
    const { changed } = plan(b, edits)
    assert.equal(values({ ...b, ...changed })[id], x, id)
    assert.deepEqual(Object.keys(changed), [f.block])
    const buf = changed[f.block]
    for (let i = 0; i < buf.length; i++) {
      if (Object.keys(edits).some((k) => i >= fields[k].index && i < fields[k].index + fields[k].size))
        continue
      if (i === 63 && [keys.torque, keys.power].includes(f.block)) assert.equal(buf[63], checksum(buf))
      else assert.equal(buf[i], b[f.block][i], id + ' byte ' + i)
    }
    assert.deepEqual(values(b), base)
  }
})
test('preserves unrecognized bytes and 6010 zero trailer, recalculates valid checksums', () => {
  const b = demo(),
    a = b[keys.support]
  a[37] = 174
  assert.equal(plan(b, { ratio5: 94 }).changed[keys.support][63], 0)
  a[63] = checksum(a)
  const result = plan(b, { ratio5: 94 }).changed[keys.support]
  assert.equal(result[63], checksum(result))
  assert.equal(result[37], 174)
})
test('incompatible blocks, invalid values and identity changes are rejected', () => {
  for (const edits of [
    { amps: 16 },
    { speed: 0 },
    { ratio5: 501 },
    { current9: 101 },
    { accel9: 2 },
    { rpm: NaN },
    { circ: 2000.1 },
    { light: 2 },
    { wheel: 449 },
    { bogus: 42 },
    { low2: 30 },
    { ceiling: 200 },
  ])
    assert.throws(() => plan(demo(), edits))
  const b = demo()
  b[keys.power][10]++
  assert.throws(() => plan(b, { amps: 10 }), /checksum/)
  const f = backup(demo())
  f.blocks['2:6001'] += '31'
  assert.throws(() => restore(f, demo()), /firmware/)
})
test('backup restoration only stages known fields', () => {
  const orig = demo(),
    b = demo()
  b[keys.support][37] = 117
  const edited = { ...b, ...plan(b, { speed: 25, ratio3: 45, limit9: 85 }).changed }
  const { changed } = plan(edited, restore(backup(orig), edited))
  assert.equal(changed[keys.support][37], 117)
  assert.deepEqual(values({ ...edited, ...changed }), values(orig))
})
test('receives real-format motor, battery and display frames', () => {
  assert.equal(telemetry(0x02f83201, [0, 0, 0, 0, 15, 16, 51, 52]).voltage, 41.11)
  assert.equal(telemetry(0x04f83401, [243, 255, 8, 16, 53]).packA, -0.13)
  assert.equal(telemetry(0x03106300, [3, 12, 1, 1]).pas, 1)
  assert.equal(telemetry(0x03106300, [3, 2, 1, 1]).pas, 2)
  assert.equal(telemetry(0x03106300, [3, 3, 1, 1]).pas, 3)
})
test('read assembly ignores unrelated frames and acknowledges its own packets', async () => {
  const sent = []
  const p = new Protocol({ send: async (...a) => sent.push(a) })
  const r = p.read('2:6011')
  p.receive(0x032c6011, [64])
  p.receive(0x022c6011, [64])
  for (let i = 0; i < 8; i++)
    p.receive((i === 7 ? 0x022e0000 : 0x022d0000) + i, new Uint8Array(8).fill(i))
  assert.equal((await r)[63], 7)
  assert.deepEqual(sent[0], [2, 1, 0x6011])
  assert.equal(sent.length, 10)
  assert.deepEqual(sent[9], [2, 2, 0x6011, [0]])
  const bad = p.read('2:6010')
  p.receive(0x022c6010, [64])
  p.receive(0x022d0001, [0])
  await assert.rejects(bad, /Out-of-order/)
})
test('short and long writes match the CANable wire format', () => {
  const speed = plan(demo(), { speed: 25 }).changed[keys.speed]
  assert.equal(hex(packet(2, 0, 0x3203, speed, 1)), '010000000332108506000000c409c001c9080000')
  const b = demo()[keys.power],
    frames = writeFrames(0x6011, b)
  assert.deepEqual(
    frames.map(([op, n]) => [op, n]),
    [
      [0, 0x6011],
      [4, 0x6011],
      [5, 0],
      [5, 1],
      [5, 2],
      [5, 3],
      [5, 4],
      [5, 5],
      [6, 6],
    ],
  )
  assert.deepEqual(
    frames.slice(1).flatMap((f) => [...f[2]]),
    [...b],
  )
})
test('backup precedes writing, stale data and movement prevent writes, mismatch halts later blocks', async () => {
  const b = demo(),
    mock = structuredClone(b),
    log = []
  const bus = {
    read: async (k) => mock[k],
    write: async (k, v) => {
      log.push(k)
      mock[k] = v
    },
  }
  const saved = await apply(
    bus,
    b,
    { current3: 40 },
    () => {},
    () => log.push('backup'),
  )
  assert.deepEqual(log, ['backup', keys.power])
  assert.equal(values(saved).current3, 40)
  await assert.rejects(
    apply(
      bus,
      b,
      { speed: 32 },
      () => {},
      () => {},
    ),
    /data changed/,
  )
  await assert.rejects(
    apply(
      bus,
      saved,
      { speed: 32 },
      () => {
        throw Error('moving')
      },
      () => {},
    ),
    /moving/,
  )
  bus.write = async (k) => log.push(k)
  await assert.rejects(
    apply(
      bus,
      saved,
      { speed: 32, angle: 5 },
      () => {},
      () => {},
    ),
    (error) => {
      assert.match(error.message, /^Top speed — requested 32 km.h, bike returned 35 km.h/)
      assert.match(error.message, /Not sent — Startup angle/)
      return true
    },
  )
  assert.deepEqual(log, ['backup', keys.power, keys.speed])
})
test('controller rejection aborts a long write immediately', async () => {
  let sends = 0
  const p = new Protocol({
    send: async () => {
      sends++
      p.receive(0x022b6011, [1])
    },
  })
  await assert.rejects(
    p.write(keys.power, demo()[keys.power], () => {}),
    /rejected/,
  )
  assert.equal(sends, 1)
})
test('support edits and backup restore always preserve all nine acceleration bytes', () => {
  const b = demo(),
    old = demo()
  b[keys.support].set([0, 8, 7, 6, 5, 4, 3, 2, 1], 1)
  old[keys.support][14] = 70
  for (const edits of [{ ratio5: 92 }, restore(backup(old), b)]) {
    const { changed } = plan(b, edits)
    assert.deepEqual(changed[keys.support].slice(1, 10), b[keys.support].slice(1, 10))
  }
  assert.ok(!Object.keys(fields).some((k) => k.startsWith('accel')))
})

test('Connect chooses the first paired CANable and uses the native picker for first use or manual selection', async () => {
  const { selectAdapter, filters } = await import('./can.mjs')
  const first = { ...filters[0] },
    second = { ...filters[0] },
    other = { vendorId: 0, productId: 0x606f }
  let paired = [other, first, second],
    prompts = 0
  const usb = {
    getDevices: async () => paired,
    requestDevice: async (opts) => {
      assert.deepEqual(opts, { filters })
      prompts++
      return second
    },
  }
  assert.equal(await selectAdapter(usb), first)
  assert.equal(prompts, 0)
  assert.equal(await selectAdapter(usb, true), second)
  paired = [other]
  assert.equal(await selectAdapter(usb), second)
  assert.equal(prompts, 2)
})
test('partial 6011 write reports actual values, retries reads only and refuses writes to inconsistent bytes', async () => {
  const { readBike, checksumWarning } = await import('./settings.mjs')
  const b = demo(),
    snapshot = structuredClone(b)
  let writes = 0,
    reads = 0
  const bus = {
    read: async (k) => {
      if (k === keys.power) reads++
      return snapshot[k] || new Uint8Array()
    },
    write: async (k, v) => {
      writes++
      snapshot[k] = v.slice()
      snapshot[k].set(b[k].slice(24, 26), 24)
    },
  }
  await assert.rejects(
    apply(
      bus,
      b,
      { limit3: 80, limit5: 90, rpm: 3500 },
      () => {},
      () => {},
    ),
    (e) => {
      assert.match(e.message, /PAS 1 · Speed limit 80%/)
      assert.match(e.message, /PAS 2 · Speed limit 90%/)
      assert.match(
        e.message,
        /^Maximum rotor speed — requested 3,500 rpm, bike returned 2,956 rpm \(unchanged\)/,
      )
      assert.equal(e.readback.bytes, hex(snapshot[keys.power]))
      assert.equal(e.readback.key, keys.power)
      assert.match(e.message, /24, 25/)
      assert.match(e.message, /checksum/)
      return true
    },
  )
  assert.equal(writes, 1)
  assert.equal(reads, 3)
  const observed = await readBike(bus, () => {}, { inspect: true })
  assert.equal(reads, 5)
  assert.ok(checksumWarning(observed))
  assert.equal(values(observed).rpm, 2956)
  assert.equal(values(observed).limit3, 80)
  assert.throws(() => plan(observed, { speed: 32 }), /checksum/)
  await assert.rejects(readBike(bus), /checksum/)
})
test('required read can recover from dropped frames and refuses unstable checksum data', async () => {
  const { readBike } = await import('./settings.mjs')
  const b = demo()
  let calls = 0,
    reads = 0
  await assert.rejects(
    readBike(
      {
        read: async (k) => {
          if (calls++ === 0) throw Error('Out-of-order data for ' + k)
          if (k === keys.power) {
            const bad = b[k].slice()
            bad[63] += ++reads
            return bad
          }
          return b[k] || new Uint8Array()
        },
      },
      () => {},
      { inspect: true },
    ),
    /Unstable/,
  )
  assert.equal(reads, 2)
})

test('a later rejection identifies verified, uncertain and unsent settings', async () => {
  const b = demo(),
    snapshot = structuredClone(b)
  const bus = {
    read: async (k) => snapshot[k],
    write: async (k, bytes) => {
      if (k === keys.torque) throw new DOMException('Bike rejected ' + k)
      snapshot[k] = bytes
    },
  }
  await assert.rejects(
    apply(
      bus,
      b,
      { current3: 40, p0_0: 5, angle: 6 },
      () => {},
      () => {},
    ),
    (error) => {
      assert.match(error.message, /Could not verify Profile 1 · Start torque/)
      assert.match(error.message, /Already verified — PAS 1 · Max current/)
      assert.match(error.message, /Not sent — Startup angle/)
      return true
    },
  )
})
function inconsistentPower() {
  const b = demo()
  const file = backup(b)
  const requested = plan(b, { limit3: 80, limit5: 90, rpm: 3500 }).changed[keys.power]
  requested.set(b[keys.power].slice(24, 26), 24)
  b[keys.power] = requested
  return { b, file }
}
test('repair saves a diagnostic copy, changes only the checksum and verifies twice', async () => {
  const { b, file } = inconsistentPower()
  const before = b[keys.power].slice()
  const next = structuredClone(b)
  const log = []
  const bus = {
    read: async (k) => {
      log.push(k)
      return next[k]
    },
    write: async (k, bytes, guard) => {
      guard()
      assert.equal(k, keys.power)
      log.push('write')
      next[k] = bytes
    },
  }
  await repairChecksum(
    bus,
    b,
    file,
    () => {},
    (data) => {
      assert.equal(data.blocks[keys.power], hex(before))
      log.push('backup')
    },
  )
  assert.deepEqual(log, [
    '2:6002',
    '2:6001',
    keys.power,
    keys.power,
    'backup',
    'write',
    keys.power,
    keys.power,
  ])
  assert.deepEqual(b[keys.power], before)
  assert.deepEqual(next[keys.power].slice(0, 63), before.slice(0, 63))
  assert.equal(next[keys.power][63], checksum(before))
  assert.throws(() => reviewChecksum(next, file), /already/)
  assert.equal(values(next).rpm, 2956)
})
test('repair blocks unrelated data changes, unknown bytes, raised limits, bad backups and stale reads', async () => {
  const { b, file } = inconsistentPower()
  for (const index of [1, 24, 49, 57, 62]) {
    const bad = structuredClone(b)
    bad[keys.power][index]++
    assert.throws(() => reviewChecksum(bad, file))
  }
  assert.throws(() => reviewChecksum(b, backup(b)), /checksum/)
  assert.throws(() => reviewChecksum(b, null), /backup/)
  let writes = 0,
    reads = 0
  const bus = {
    read: async (k) => (k === keys.power && ++reads === 2 ? demo()[k] : b[k]),
    write: async () => writes++,
  }
  await assert.rejects(
    repairChecksum(
      bus,
      b,
      file,
      () => {},
      () => {},
    ),
    /data changed/,
  )
  await assert.rejects(
    repairChecksum(
      bus,
      b,
      file,
      () => {
        throw Error('moving')
      },
      () => {},
    ),
    /moving/,
  )
  await assert.rejects(
    repairChecksum(
      bus,
      b,
      file,
      () => {},
      () => {
        throw Error('storage')
      },
    ),
    /storage/,
  )
  assert.equal(writes, 0)
  await assert.rejects(
    repairChecksum(
      bus,
      b,
      file,
      () => {},
      () => {},
    ),
    /mismatch/,
  )
  assert.equal(writes, 1)
})

const example = {
  amps: 15,
  current: 10,
  support: 500,
  ceiling: 500,
  rider: 100,
  volts: 36,
  efficiency: 80,
}
test('500% support, 10% current distinguishes mechanical output from battery input', () => {
  const m = assistEstimate(example)
  assert.equal(m.targetW, 500)
  assert.equal(m.limitA, 1.5)
  assert.equal(m.inputW, 54)
  assert.equal(m.capW, 43.2)
  assert.equal(m.motorW, 43.2)
  assert.equal(m.effective, 43.2)
  assert.equal(m.knee, 8.64)
  assert.equal(m.supportAtLimit, 44)
  assert.equal(assistEstimate({ ...example, support: 44 }).motorW, m.motorW)
  assert.equal(assistEstimate({ ...example, support: 43 }).motorW, 43)
})
test('support sets the slope while current limits the plateau', () => {
  const output = (overrides) => assistEstimate({ ...example, ...overrides })
  assert.equal(output({ rider: 5 }).motorW, 25)
  assert.equal(output({ rider: 5, current: 100 }).motorW, 25)
  assert.equal(output({ rider: 5, support: 200 }).motorW, 10)
  assert.equal(output({ current: 20 }).motorW, 86.4)
  assert.equal(output({ volts: 40 }).motorW, 48)
  assert.equal(output({ efficiency: 70 }).motorW, 37.8)
  assert.equal(output({ amps: 10 }).motorW, 28.8)
  assert.equal(output({ rider: 0 }).effective, null)
  assert.equal(output({ current: 0 }).motorW, 0)
  assert.equal(output({ rider: 8.64 }).limited, true)
  assert.equal(output({ current: 100, support: 450 }).supportAtLimit, 432)
})
test('preview respects support ceiling, invalid edits and original active slot values', () => {
  for (const invalid of [
    { amps: NaN },
    { support: 501 },
    { current: 101 },
    { current: -1 },
    { ceiling: 400 },
    { rider: -1 },
    { efficiency: 0 },
    { volts: 0 },
  ])
    assert.equal(assistEstimate({ ...example, ...invalid }), null)
  const v = values(demo())
  assert.deepEqual(
    slots.map(
      (i) =>
        assistEstimate({ ...example, amps: v.amps, current: v['current' + i], support: v['ratio' + i] })
          .motorW,
    ),
    [40, 80, 432],
  )
})
