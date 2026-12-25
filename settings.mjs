// Fields and byte order adapted from Bafang CANable Pro. The configuration is
// always patched over a fresh, complete bike read. Unknown bytes stay intact.
import { u16, u32, hex, text, wait } from './can.mjs'
export const slots = [3, 5, 9]
export const keys = {
  speed: '2:3203',
  support: '2:6010',
  power: '2:6011',
  torque: '2:6012',
  angle: '2:62d9',
  service: '3:630b',
}
const { speed, support, power, torque, angle, service } = keys
export const lengths = {
  [speed]: 6,
  [support]: 64,
  [power]: 64,
  [torque]: 64,
  [angle]: 2,
  [service]: 8,
}
const required = ['2:6002', '2:6001', speed, power, support]
const optional = [
  angle,
  torque,
  '3:6002',
  service,
  '2:6017',
  '2:6018',
  '4:6400',
  '4:6401',
  '2:6000',
  '2:600f',
]
export const checksum = (b) => b.slice(0, 63).reduce((a, c) => (a + c) & 255, 0)
export async function readBike(bus, progress = () => {}) {
  const blocks = {}
  for (const key of [...required, ...optional]) {
    progress(key)
    try {
      const b = await bus.read(key)
      if (!b.length || (lengths[key] && b.length !== lengths[key]))
        throw Error('Unexpected length for ' + key)
      blocks[key] = b
    } catch (e) {
      if (required.includes(key)) throw e
    }
    await wait(35)
  }
  validate(blocks)
  return blocks
}
export function validate(blocks) {
  for (const k of required) if (!blocks[k]?.length) throw Error('Missing ' + k)
  if (text(blocks['2:6002']) !== 'CR A101.C' || !text(blocks['2:6001']).startsWith('CRA101C3615'))
    throw Error('Expected the iMove CR A101.C 36 V / 15 A controller')
  for (const [k, n] of Object.entries(lengths))
    if (blocks[k] && blocks[k].length !== n) throw Error('Wrong length for ' + k)
  for (const k of [power, torque, support]) {
    const b = blocks[k]
    if (b && b[63] !== checksum(b) && !(k === support && b[63] === 0))
      throw Error('Invalid checksum for ' + k)
  }
  if (blocks[power][0] !== 36 || blocks[power][1] > 15 || !u16(blocks[power], 22))
    throw Error('Unexpected motor configuration')
}
export const wheels = { 416: '26″', 432: '27″', 437: '27.5″', 448: '28″', 464: '29″', 11200: '700 mm' }
export const fields = {}
function field(id, label, block, index, min, max, unit = '', size = 1, scale = 1, options = null) {
  fields[id] = { id, label, block, index, min, max, unit, size, scale, options }
}
field('speed', 'Top speed', speed, 0, 1, 99, 'km/h', 2, 100)
field('wheel', 'Wheel size', speed, 2, 416, 11200, '', 2, 1, wheels)
field('circ', 'Circumference', speed, 4, 1880, 2510, 'mm', 2)
field('amps', 'Controller current', power, 1, 1, 15, 'A')
field('rpm', 'Maximum rotor speed', power, 24, 1, 65535, 'rpm', 2)
field('angle', 'Startup angle', angle, 0, 0, 360, '°', 2)
field('walk', 'Walk assist', power, 60, 0, 6, 'km/h', 2, 100)
field('light', 'Lights always on', power, 59, 0, 1, '', 1, 1, { 0: 'Off', 1: 'On' })
field('start', 'Starting current', power, 37, 0, 100, '%')
field('rise', 'Current rise time', power, 38, 0, 25.5, 's', 1, 10)
field('fall', 'Current fall time', power, 39, 0, 25.5, 's', 1, 10)
field('service', 'Display service reminder', service, 1, 0, 16777215, 'km', 3)
field('capacity', 'Controller capacity', power, 7, 1, 65000, 'mAh', 2)
field('fullRange', 'Full-charge range', power, 12, 0, 255, 'km')
field('reduction', 'Reduction ratio', power, 22, 1, 655.35, '∶1', 2, 100)
field('magnets', 'Speed sensor magnets', power, 20, 1, 255)
field('pulses', 'Cadence pulses per turn', power, 15, 1, 255)
field('lowAmps', 'Low-charge current', power, 9, 0, 15, 'A')
field('low1', 'Low-charge stage 1', power, 10, 0, 100, '%')
field('low2', 'Low-charge stage 2', power, 11, 0, 100, '%')
field('ceiling', 'Support ceiling', support, 28, 1, 500, '%', 2)
for (let i = 1; i <= 9; i++) {
  field('current' + i, 'Max current', power, 39 + i, 0, 100, '%')
  field('ratio' + i, 'Support', support, 8 + i * 2, 1, 500, '%', 2)
  field('limit' + i, 'Speed limit', power, 48 + i, 0, 100, '%')
}
export const profiles = [
  'Start torque',
  'Peak torque',
  'Return torque',
  'Max current',
  'Min current',
  'Start pulse',
  'Current decay',
  'Stop delay',
]
for (let i = 0; i < 6; i++) {
  profiles.forEach((name, j) => {
    const at = [0, 6, 12, 18, 24, 36, 42, 48][j] + i
    field(
      'p' + i + '_' + j,
      name,
      torque,
      at,
      0,
      [255, 255, 255, 100, 100, 48, 255, 255][j],
      ['', '', '', '%', '%', '', '×5 ms', '×2 ms'][j],
    )
  })
}
export function values(blocks) {
  const v = {}
  for (const f of Object.values(fields)) {
    const b = blocks[f.block]
    if (!b) continue
    let x = 0
    for (let i = 0; i < f.size; i++) x += b[f.index + i] * 256 ** i
    v[f.id] = x / f.scale
  }
  return v
}
export function estimate(blocks, v) {
  return (v.rpm * 0.06 * (v.circ / 1000)) / v.reduction
}
export function ride(blocks, slot, trip = false) {
  const b = blocks[trip ? '2:6018' : '2:6017']
  if (b?.length !== 256) return null
  return {
    km: u32(b, (trip ? 36 : 156) + (slot - 1) * 4) / 100,
    seconds: u32(b, (trip ? 0 : 18) + (slot - 1) * 4),
  }
}
export function plan(blocks, edits) {
  validate(blocks)
  const base = values(blocks),
    v = { ...base, ...edits }
  const changed = {},
    changes = []
  for (const [id, value] of Object.entries(edits)) {
    const f = Object.hasOwn(fields, id) ? fields[id] : null
    if (!f || !blocks[f.block]) throw Error('Unsupported setting ' + id)
    if (base[id] === value) continue
    const raw = Math.round(value * f.scale)
    if (
      !Number.isFinite(value) ||
      value < f.min ||
      value > f.max ||
      raw / f.scale !== value ||
      (f.options && !Object.hasOwn(f.options, value))
    )
      throw Error(f.label + ' requires ' + f.min + '–' + f.max + ' ' + f.unit)
    const b = (changed[f.block] ??= blocks[f.block].slice())
    for (let i = 0; i < f.size; i++) b[f.index + i] = (raw >>> (8 * i)) & 255
    changes.push({ id, from: base[id], to: value })
  }
  for (let i = 1; i <= 9; i++)
    if (v['ratio' + i] > v.ceiling) throw Error('Slot ' + i + ' exceeds the support ceiling')
  for (let i = 0; i < 6; i++)
    if (v['p' + i + '_4'] > v['p' + i + '_3'])
      throw Error('Minimum current exceeds maximum in profile ' + (i + 1))
  if (v.lowAmps > v.amps || v.low2 > v.low1)
    throw Error('Check the low-charge thresholds and current limit')
  for (const k of [support, power, torque])
    if (changed[k]) {
      // The A101 returned a zero trailer on 6010 even though its byte sum was 9.
      // Preserve this variant. Recalculate on blocks with a real checksum.
      if (k !== support || blocks[k][63] !== 0 || checksum(blocks[k]) === 0)
        changed[k][63] = checksum(changed[k])
    }
  return { changed, changes }
}
export function backup(blocks) {
  return {
    format: 'imove-1',
    time: new Date().toISOString(),
    blocks: Object.fromEntries(Object.entries(blocks).map(([k, b]) => [k, hex(b)])),
  }
}
export function restore(file, current) {
  if (file?.format !== 'imove-1') throw Error('Choose an iMove backup')
  const b = {}
  for (const k of [...required, ...optional]) {
    const s = file.blocks[k]
    if (typeof s === 'string' && /^(?:[a-f0-9]{2}){1,256}$/i.test(s))
      b[k] = Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16))
  }
  validate(b)
  if (hex(current['2:6001']) !== hex(b['2:6001']))
    throw Error('Backup firmware differs from the connected bike')
  const edits = values(b)
  plan(current, edits)
  return edits
}
export async function apply(bus, blocks, edits, guard, before) {
  const { changed } = plan(blocks, edits)
  const list = Object.keys(changed)
  if (!list.length) throw Error('No changes')
  if (!bus || typeof before !== 'function') throw Error('Backup required')
  guard()
  for (const k of ['2:6002', '2:6001', ...Object.keys(lengths).filter((k) => blocks[k])]) {
    if (hex(await bus.read(k)) !== hex(blocks[k]))
      throw Error('Bike data changed at ' + k + '. Read again.')
  }
  await before(backup(blocks))
  const verified = []
  try {
    for (const k of list) {
      guard()
      await bus.write(k, changed[k], guard)
      if (hex(await bus.read(k)) !== hex(changed[k])) throw Error('Readback mismatch at ' + k)
      verified.push(k)
    }
  } catch (e) {
    throw Error(
      e.message +
        '. Verified blocks: ' +
        (verified.join(', ') || 'none') +
        '. Partial changes possible. Read again.',
    )
  }
  return { ...blocks, ...changed }
}
