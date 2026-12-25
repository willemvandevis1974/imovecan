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
async function readParameter(bus, key) {
  // A lost frame invalidates its whole response. Retry the read once, never a write.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const b = await bus.read(key)
      if (!b.length || (lengths[key] && b.length !== lengths[key]))
        throw Error('Unexpected length for ' + key)
      return b
    } catch (e) {
      if (
        attempt ||
        !required.includes(key) ||
        !/^(No reply|Out-of-order|Short block|Unexpected length)/.test(e.message)
      )
        throw e
      await wait(180)
    }
  }
}
export const checksumCode = (x) => '0x' + x.toString(16).padStart(2, '0').toUpperCase()
export function checksumWarning(blocks) {
  const b = blocks[power]
  if (!b || b.length !== 64 || b[63] === checksum(b)) return ''
  return (
    'Controller block 6011 reports checksum ' +
    checksumCode(b[63]) +
    ' but its data adds up to ' +
    checksumCode(checksum(b)) +
    '.'
  )
}
export async function readBike(bus, progress = () => {}, { inspect = false } = {}) {
  const blocks = {}
  for (const key of [...required, ...optional]) {
    progress(key)
    try {
      blocks[key] = await readParameter(bus, key)
    } catch (e) {
      if (required.includes(key)) throw e
    }
    await wait(35)
  }
  if (inspect && checksumWarning(blocks)) {
    // Surface repeatable data for diagnosis only. All write, plan and restore
    // paths must still pass strict validation with the original bytes.
    const again = await readParameter(bus, power)
    if (hex(again) !== hex(blocks[power])) throw Error('Unstable controller data for 6011.')
    validateSnapshot(blocks, true)
  } else validate(blocks)
  return blocks
}
export function validate(blocks) {
  validateSnapshot(blocks, false)
}
function validateSnapshot(blocks, inspect) {
  for (const k of required) if (!blocks[k]?.length) throw Error('Missing ' + k)
  if (text(blocks['2:6002']) !== 'CR A101.C' || !text(blocks['2:6001']).startsWith('CRA101C3615'))
    throw Error('Expected the iMove CR A101.C 36 V / 15 A controller')
  for (const [k, n] of Object.entries(lengths))
    if (blocks[k] && blocks[k].length !== n) throw Error('Wrong length for ' + k)
  for (const k of [power, torque, support]) {
    const b = blocks[k]
    if (k === power && inspect) continue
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
// H700 road measurements in [speed limit %, km/h], ordered by speed limit.
const pasMeasurements = [
  [65, 23.5],
  [75, 26.5],
  [100, 30],
]
const referenceDrive = { rpm: 2956, reduction: 13.5, circ: 2249 }

export function pasSpeedEstimate(blocks, v, slot) {
  const limit = 'limit' + slot
  for (const id of ['rpm', 'reduction', 'circ', 'speed', limit]) {
    const f = fields[id],
      n = v[id]
    if (!f || !Number.isFinite(n) || n < f.min || n > f.max || Math.round(n * f.scale) / f.scale !== n)
      return null
  }
  const percent = v[limit]
  const i = pasMeasurements.findIndex(([p]) => p >= percent)
  // Below the first measurement, assume zero assist speed at 0%.
  const [lo, a] = pasMeasurements[i - 1] ?? [0, 0]
  const [hi, b] = pasMeasurements[i]
  const roadSpeed = a + ((percent - lo) * (b - a)) / (hi - lo)
  const scale = estimate(blocks, v) / estimate(blocks, referenceDrive)
  const kmh = roadSpeed * scale
  let source = percent === hi ? 'Measured' : 'Interpolated'
  if (scale !== 1) source = 'Scaled estimate'
  if (percent < pasMeasurements[0][0]) source = 'Below range'
  if (kmh > v.speed) source = 'Top speed cap'
  return { kmh: Math.min(kmh, v.speed), source }
}
// BESST Pro §5.2 defines assistance as motor output / rider input.
// The current-to-output conversion is illustrative, not an H700 efficiency map.
export function assistEstimate({ amps, current, support, ceiling, volts, efficiency, rider }) {
  const valid = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
  if (
    !valid(amps, 1, 15) ||
    !valid(current, 0, 100) ||
    !valid(ceiling, 1, 500) ||
    !valid(support, 1, ceiling) ||
    !valid(volts, 30, 42) ||
    !valid(efficiency, 1, 100) ||
    !Number.isFinite(rider) ||
    rider < 0
  )
    return null
  const limitA = (amps * current) / 100
  const inputW = (amps * current * volts) / 100
  const capW = (amps * current * volts * efficiency) / 10000
  const gain = support / 100
  const targetW = (rider * support) / 100
  const motorW = Math.min(targetW, capW)
  return {
    limitA,
    inputW,
    capW,
    gain,
    targetW,
    motorW,
    effective: rider > 0 ? (motorW * 100) / rider : null,
    knee: capW / gain,
    limited: targetW >= capW,
    supportAtLimit: rider > 0 ? Math.ceil((capW * 100) / rider - 1e-9) : null,
  }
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
function parseBackup(file, current) {
  if (file?.format !== 'imove-1' || !file.blocks) throw Error('Choose an iMove backup')
  const b = {}
  for (const k of [...required, ...optional]) {
    const s = file.blocks[k]
    if (typeof s === 'string' && /^(?:[a-f0-9]{2}){1,256}$/i.test(s))
      b[k] = Uint8Array.from(s.match(/../g), (x) => parseInt(x, 16))
  }
  validate(b)
  if (hex(current['2:6001']) !== hex(b['2:6001']))
    throw Error('Backup firmware differs from the connected bike')
  return b
}
export function restore(file, current) {
  const edits = values(parseBackup(file, current))
  plan(current, edits)
  return edits
}
// Account for every data byte using a valid pre-write backup. The only
// permitted differences are reduced limits on the three active PAS levels.
export function reviewChecksum(blocks, file) {
  validateSnapshot(blocks, true)
  if (!checksumWarning(blocks)) throw Error('Block 6011 already has a valid checksum.')
  const previous = parseBackup(file, blocks)
  const current = blocks[power]
  const limits = {}
  for (const i of slots) {
    const value = current[48 + i]
    if (value > previous[power][48 + i]) throw Error('PAS speed limit exceeds the backup value.')
    limits['limit' + i] = value
  }
  const expected = plan(previous, limits).changed[power] ?? previous[power]
  if (hex(current.slice(0, 63)) !== hex(expected.slice(0, 63)))
    throw Error('Other controller settings differ from this backup. Repair is blocked.')
  const corrected = current.slice()
  corrected[63] = checksum(current)
  plan({ ...blocks, [power]: corrected }, {})
  return corrected
}

export async function repairChecksum(bus, blocks, file, guard, saveSnapshot) {
  const corrected = reviewChecksum(blocks, file)
  guard()
  // Require two fresh identical reads as well as a matching review snapshot.
  for (const key of ['2:6002', '2:6001', power, power]) {
    if (hex(await readParameter(bus, key)) !== hex(blocks[key]))
      throw Error('Bike data changed before repair. Read the bike again.')
  }
  await saveSnapshot(backup(blocks))
  guard()
  await bus.write(power, corrected.slice(), guard)
  for (let i = 0; i < 2; i++) {
    await wait(250)
    const actual = await readParameter(bus, power)
    if (hex(actual) !== hex(corrected)) throw mismatch(power, corrected, actual, [])
  }
}
export function description(id) {
  const slot = id.match(/^(?:ratio|current|limit)([1-9])$/)?.[1]
  const profile = id.match(/^p(\d)_/)?.[1]
  const pas = slots.indexOf(Number(slot)) + 1
  const prefix = slot
    ? pas
      ? 'PAS ' + pas
      : 'Slot ' + slot
    : profile
      ? 'Profile ' + (+profile + 1)
      : ''
  return prefix ? prefix + ' · ' + fields[id].label : fields[id].label
}
export function displayValue(id, v) {
  const { options, unit } = fields[id]
  const suffix = !unit || ['%', '°', '∶1'].includes(unit) ? unit : ' ' + unit
  return options?.[v] ?? v.toLocaleString('en-US') + suffix
}
function mismatch(key, expected, actual, changes) {
  const observed = values({ [key]: actual })
  const requested = values({ [key]: expected })
  const failed = [],
    matched = []
  for (const [id, value] of Object.entries(observed)) {
    const change = changes.find((c) => c.id === id)
    const name = description(id)
    const result = displayValue(id, value)
    if (value !== requested[id]) {
      const reason = change ? 'requested ' : 'expected '
      const status = change?.from === value ? ' (unchanged)' : ''
      failed.push(
        name +
          ' — ' +
          reason +
          displayValue(id, requested[id]) +
          ', bike returned ' +
          result +
          status +
          '.',
      )
    } else if (change) matched.push(name + ' ' + result)
  }
  const offsets = []
  for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) offsets.push(i)
  const summary = [
    ...failed,
    matched.length ? 'Matched the request — ' + matched.join(', ') + '.' : '',
    'Readback mismatch in ' + key + ' at byte offsets ' + offsets.join(', ') + '.',
  ]
    .filter(Boolean)
    .join('\n')
  const error = Error([summary, checksumWarning({ [key]: actual })].filter(Boolean).join('\n'))
  error.readback = { key, bytes: hex(actual), summary }
  return error
}
export async function apply(bus, blocks, edits, guard, before) {
  const { changed, changes } = plan(blocks, edits)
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
      let actual = await readParameter(bus, k)
      if (hex(actual) !== hex(changed[k])) {
        await wait(300)
        actual = await readParameter(bus, k)
        if (hex(actual) !== hex(changed[k])) throw mismatch(k, changed[k], actual, changes)
      }
      verified.push(k)
    }
  } catch (e) {
    const names = (keys) =>
      changes
        .filter((c) => keys.includes(fields[c.id].block))
        .map((c) => description(c.id))
        .join(', ')
    const skipped = list.slice(verified.length + 1)
    const current = list[verified.length]
    const message = [
      e.message,
      !e.readback ? 'Could not verify ' + names([current]) + '.' : '',
      verified.length ? 'Already verified — ' + names(verified) + '.' : '',
      skipped.length ? 'Not sent — ' + names(skipped) + '.' : '',
      'Select Read bike to replace the proposed values with the current settings.',
    ]
      .filter(Boolean)
      .join('\n')
    const error = Error(message, { cause: e })
    if (e.readback) error.readback = e.readback
    throw error
  }
  return { ...blocks, ...changed }
}
