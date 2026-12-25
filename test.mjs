import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from './demo.mjs'
import {
  keys,
  estimate,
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
    /mismatch/,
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
