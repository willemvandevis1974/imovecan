import { Adapter, Protocol, telemetry, selectAdapter, text, hex, u16 } from './can.mjs'
import {
  slots,
  fields,
  keys,
  profiles,
  description,
  displayValue,
  values,
  estimate,
  pasSpeedEstimate,
  assistEstimate,
  readBike,
  checksumWarning,
  checksumCode,
  reviewChecksum,
  repairChecksum,
  plan,
  apply,
  ride,
  backup,
  restore,
} from './settings.mjs'
import { demo } from './demo.mjs'

const $ = (id) => document.getElementById(id)
const node = (tag, txt, cls) => {
  const el = document.createElement(tag)
  if (txt !== undefined) el.textContent = txt
  if (cls) el.className = cls
  return el
}
let reference, lastMismatch
let io,
  bus,
  busy = false,
  online = false,
  all = false,
  locked = false
let blocks = demo(),
  base = values(blocks),
  edits = {},
  live = {},
  times = {},
  samples = [],
  seen = 0
let page = 'tune'
const primary = {
  speed: ['Speed', 'km/h'],
  power: ['Input power', 'W'],
  current: ['Current', 'A'],
  voltage: ['Controller voltage', 'V'],
}
const drive = {
  pas: ['Assist level'],
  cadence: ['Cadence', 'rpm'],
  torque: ['Torque sensor', 'mV'],
  controller: ['Controller', '°C'],
  motor: ['Motor', '°C'],
  light: ['Light'],
  range: ['Estimated range', 'km'],
  trip: ['Trip', 'km'],
  odo: ['Odometer', 'km'],
  sleep: ['Auto shutoff', 'min'],
}
const battery = {
  soc: ['Charge', '%'],
  health: ['Health', '%'],
  packV: ['Pack voltage', 'V'],
  packA: ['Pack current', 'A'],
  packTemp: ['Pack temperature', '°C'],
  capacity: ['Full capacity', 'Ah'],
  left: ['Remaining', 'Ah'],
}
function notice(msg, bad = false) {
  $('notice').textContent = msg
  $('notice').classList.toggle('bad', bad)
  if (bad) $('notice').scrollIntoView({ block: 'center' })
}
function download(name, data, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const link = node('a')
  link.download = name
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
function saveBackup(data) {
  download('iMove-' + data.time.replaceAll(':', '-') + '.imove.json', JSON.stringify(data, null, 2))
}
function whenFresh(k) {
  return (
    performance.now() - (times[k] ?? -Infinity) < (k === 'speed' ? 1300 : k === 'levels' ? 1600 : 9000)
  )
}
function guard() {
  if (locked) throw Error('Read the bike again before writing.')
  checkStationary()
}
function checkStationary() {
  if (!io?.active || !online || !whenFresh('speed') || !whenFresh('levels') || live.levels !== 3)
    throw Error('A live three-level iMove display and controller are required. Read the bike again.')
  if (live.speed !== 0 || live.current !== 0 || !whenFresh('cadence') || live.cadence !== 0)
    throw Error('Wait for zero speed, current and cadence before writing.')
}
function received(id, b) {
  const data = telemetry(id, b),
    now = performance.now()
  for (const key of Object.keys(data)) times[key] = now
  Object.assign(live, data)
  seen++
  if ('speed' in data) {
    samples.push({
      time: new Date().toISOString(),
      at: now,
      ...data,
      ...Object.fromEntries(
        ['pas', 'cadence', 'torque', 'soc', 'packV', 'packA'].map((k) => [
          k,
          whenFresh(k) ? live[k] : null,
        ]),
      ),
    })
    if (samples.length > 60000) samples.splice(0, 1000)
  }
}
function changed() {
  return Object.keys(edits).length > 0
}
function canDiscard() {
  return !changed() || confirm('Discard the pending changes?')
}
function hasBikeSignal() {
  return Boolean(io?.active && whenFresh('speed'))
}
function connectionState() {
  const fresh = hasBikeSignal()
  const connected = online && fresh
  const caption = connected ? 'Disconnect' : io?.active ? 'Reconnect' : 'Connect bike'
  if ($('connect').textContent !== caption) $('connect').textContent = caption
  $('state').textContent = busy
    ? 'Working…'
    : !io
      ? 'Offline preview'
      : !fresh
        ? 'No signal'
        : !online
          ? 'Read required'
          : locked
            ? 'Read-only'
            : 'Connected'
  $('state').classList.toggle('on', connected)
}
function state() {
  connectionState()
  $('recovery').hidden = !(online && locked && checksumWarning(blocks))
  $('reviewRepair').disabled = busy || !reference
  $('chooseReference').disabled = busy
  $('connect').disabled = busy
  $('refresh').disabled = busy || !io?.active
  $('export').disabled = !online || busy || locked
  $('import').disabled = !online || busy || locked
  $('previous').disabled = busy || locked || !online
  try {
    $('previous').hidden = !localStorage.getItem('imove.lastBackup')
  } catch {
    $('previous').hidden = true
  }
  $('undo').disabled = !changed() || busy
  $('nine').disabled = busy
  document.querySelectorAll('#tune .control input,#tune .control select').forEach((el) => {
    el.disabled = busy || locked
  })
  $('review').disabled = busy || !changed() || locked
}
let previewSlot = slots[2]
const number = (n) => Number(n.toFixed(2))
const watts = (n) => (n > 0 && n < 1 ? '<1' : Math.round(n)) + ' W'
function model(v, i) {
  return assistEstimate({
    amps: v.amps,
    current: i ? v['current' + i] : 10,
    support: i ? v['ratio' + i] : 500,
    ceiling: i ? v.ceiling : 500,
    rider: $('rider').valueAsNumber,
    volts: $('volts').valueAsNumber,
    efficiency: $('efficiency').valueAsNumber,
  })
}
function drawCurve(result, before, rider) {
  const svg = $('assistCurve')
  svg.replaceChildren()
  if (!result || !svg.clientWidth) return
  const w = svg.clientWidth,
    h = svg.clientHeight
  const maxPedal = Number($('rider').max)
  const peak = (m) => Math.min(m.capW, m.gain * maxPedal)
  const top = Math.max(peak(result), before ? peak(before) : 0)
  const step = [1, 2, 5, 10, 20, 25, 50, 75, 100, 150, 200, 250].find((n) => n * 3 >= top)
  const x = (n) => 32 + (n / maxPedal) * (w - 52)
  const y = (n) => h - 24 - (n / (step * 3)) * (h - 36)
  function add(tag, attrs, txt) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    if (txt !== undefined) el.textContent = txt
    svg.append(el)
  }
  for (let i = 0; i <= 3; i++) {
    const py = y(i * step)
    add('line', { x1: x(0), x2: x(maxPedal), y1: py, y2: py, stroke: '#dce4df' })
    add('text', { x: 25, y: py + 4, 'text-anchor': 'end' }, i * step)
    add('text', { x: x(i * 100), y: h - 5, 'text-anchor': 'middle' }, i * 100 + ' W')
  }
  function line(a, b, c, d, stroke, dash = '', width = 2) {
    add('line', {
      x1: x(a),
      y1: y(b),
      x2: x(c),
      y2: y(d),
      stroke,
      'stroke-width': width,
      'stroke-dasharray': dash,
    })
  }
  const { capW, knee, motorW, limited } = result
  const bend = Math.min(knee, maxPedal)
  const path = 'M' + x(0) + ' ' + y(0) + ' L' + x(bend) + ' ' + y(peak(result)) + ' H' + x(maxPedal)
  add('path', { d: path + ' V' + y(0) + ' Z', fill: '#e5f5ee' })
  if (before) {
    line(0, 0, Math.min(before.knee, maxPedal), peak(before), '#7a8c86', '5 4')
    if (before.knee < maxPedal) line(before.knee, before.capW, maxPedal, before.capW, '#7a8c86', '5 4')
  }
  line(0, 0, bend, peak(result), '#066a50', '', 3)
  if (knee <= maxPedal) {
    line(knee, capW, maxPedal, capW, '#b56315', '', 3)
    add('circle', { cx: x(knee), cy: y(capW), r: 3.5, fill: '#b56315' })
  }
  line(rider, 0, rider, motorW, '#49685d', '3 3', 1.5)
  add('circle', {
    cx: x(rider),
    cy: y(motorW),
    r: 6,
    fill: limited ? '#b56315' : '#066a50',
    stroke: 'white',
    'stroke-width': 2,
  })
}
function preview(v = { ...base, ...edits }) {
  const rider = $('rider').valueAsNumber,
    volts = $('volts').valueAsNumber,
    efficiency = $('efficiency').valueAsNumber
  $('riderW').textContent = rider + ' W'
  $('rider').setAttribute('aria-valuetext', rider + ' watts')
  $('assumptionSummary').textContent =
    'Estimate at ' + volts + ' V and ' + efficiency + '% efficiency · How it works'
  $('volts').setAttribute('aria-valuetext', volts + ' volts')
  $('efficiency').setAttribute('aria-valuetext', efficiency + ' percent')
  $('motorLabel').textContent = 'Est. motor at ' + rider + ' W'
  for (let i = 1; i <= 9; i++) {
    const cell = $('motor' + i)
    if (!cell) continue
    const m = model(v, i)
    cell.dataset.label = $('motorLabel').textContent
    cell.textContent = m ? '≈ ' + watts(m.motorW) : '—'
    cell.classList.toggle('capped', !!m?.limited)
    cell.append(
      node(
        'small',
        m ? (m.limited ? 'Current limit' : rider ? 'Support target' : 'No pedalling') : 'Check values',
      ),
    )
  }
  const i = previewSlot
  for (const button of $('presets').children)
    button.setAttribute('aria-pressed', Number(button.dataset.pas) === i)
  const result = model(v, i),
    original = i ? model(base, i) : null
  const before =
    original && result && (original.gain !== result.gain || original.capW !== result.capW)
      ? original
      : null
  $('beforeKey').hidden = !before
  drawCurve(result, before, rider)
  $('comparison').textContent = ''
  $('assistCurve').setAttribute(
    'aria-label',
    result
      ? 'Estimated motor output versus pedal power. ' +
          watts(result.motorW) +
          ' at ' +
          rider +
          ' W of pedalling.'
      : 'No estimate available',
  )
  $('constraint').classList.toggle('capped', !!result?.limited)
  if (!result) {
    $('scenario').textContent = 'Check settings'
    $('constraint').textContent =
      $('outputW').textContent =
      $('predictionTip').textContent =
      $('math').textContent =
        ''
    $('predictionText').textContent =
      'Check controller current, max current and support. Support must fit within the support ceiling.'
    return
  }
  const { limitA, inputW, capW, targetW, motorW, knee, effective, limited, supportAtLimit } = result
  const support = i ? v['ratio' + i] : 500,
    current = i ? v['current' + i] : 10
  $('scenario').textContent = support + '% support · ' + current + '% current'
  $('constraint').textContent = !limitA
    ? 'No current'
    : limited
      ? 'Current limited'
      : rider
        ? 'Below limit'
        : 'At rest'
  $('outputW').textContent = '≈ ' + watts(motorW)
  $('outputW').append(
    node(
      'span',
      rider ? 'motor · ' + Math.round(effective) + '% effective support' : 'motor · no pedalling',
    ),
  )
  $('predictionText').textContent =
    'At ' +
    rider +
    ' W, you request ' +
    watts(targetW) +
    ' from the motor. The ' +
    number(limitA) +
    ' A limit allows about ' +
    watts(capW) +
    ' of motor output.'
  const insight = !rider
    ? 'Start pedalling to see the effect of support.'
    : !limited
      ? 'More current alone would make no difference at this effort.'
      : supportAtLimit < support
        ? 'At this effort, ' +
          supportAtLimit +
          '% and ' +
          support +
          '% support give the same estimated output.'
        : 'Higher support would reach the same ceiling sooner.'
  $('predictionTip').textContent = !limitA
    ? 'At 0% current, changing support alone has no effect.'
    : 'The curve flattens at about ' + watts(knee) + ' of pedalling. ' + insight
  if (before) {
    const delta = Math.round(motorW) - Math.round(before.motorW)
    $('comparison').textContent =
      'Before edits ≈ ' +
      watts(before.motorW) +
      ' · ' +
      (delta ? (delta > 0 ? '+' : '') + delta + ' W' : 'No change at this effort')
  }
  $('math').textContent =
    v.amps +
    ' A × ' +
    current +
    '% = ' +
    number(limitA) +
    ' A. At ' +
    volts +
    ' V that allows ' +
    number(inputW) +
    ' W electrical input. At ' +
    efficiency +
    '% efficiency, that gives about ' +
    watts(capW) +
    ' of motor output. The estimate uses the lower of this ceiling and your support target.'
}
for (const button of $('presets').children)
  button.onclick = () => {
    previewSlot = Number(button.dataset.pas)
    preview()
  }
for (const id of ['rider', 'volts', 'efficiency']) $(id).oninput = () => preview()
$('resetModel').onclick = () => {
  $('volts').value = 36
  $('efficiency').value = 80
  preview()
}
new ResizeObserver(() => preview()).observe($('assistCurve'))

function update() {
  const v = { ...base, ...edits }
  const rpmSpeed = estimate(blocks, v)
  const valid = Number.isFinite(rpmSpeed) && Number.isFinite(v.speed) && rpmSpeed > 0 && v.speed > 0
  $('estimate').textContent = valid ? rpmSpeed.toFixed(1) : '—'
  $('gear').textContent = (Number.isFinite(v.reduction) ? v.reduction : 0).toFixed(2) + '∶1 reduction'
  const scale = valid ? Math.max(40, Math.ceil(Math.max(v.speed, rpmSpeed) / 5) * 5) : 40
  $('fill').style.width = (valid ? (100 * rpmSpeed) / scale : 0) + '%'
  $('mark').style.left = (valid ? (100 * v.speed) / scale : 0) + '%'
  $('top').textContent = valid ? 'White marker · ' + v.speed + ' km/h setting' : 'Check values'
  $('calc').textContent = valid
    ? v.rpm.toLocaleString('en-US') + ' rotor rpm · ' + v.circ + ' mm per wheel revolution'
    : ''
  for (let i = 1; i <= 9; i++) {
    const amp = $('amp' + i),
      n = (v.amps * v['current' + i]) / 100
    if (amp) amp.textContent = Number.isFinite(n) ? Number(n.toFixed(2)) + ' A' : '—'
    const cell = $('pasSpeed' + i)
    if (!cell) continue
    const speed = pasSpeedEstimate(blocks, v, i)
    cell.textContent = speed ? speed.kmh.toFixed(1) + ' km/h' : '—'
    cell.append(node('small', speed?.source ?? 'Check values'))
  }
  preview(v)
  const n = Object.keys(edits).length
  $('count').textContent = n ? n + ' pending change' + (n > 1 ? 's' : '') : 'No changes'
  state()
}
function control(id) {
  const f = fields[id],
    label = node('label'),
    box = node('span', undefined, 'control')
  const el = node(f.options ? 'select' : 'input')
  if (f.options) {
    for (const [k, name] of Object.entries(f.options)) el.add(new Option(name, k))
    if (!Object.hasOwn(f.options, base[id])) el.add(new Option('Code ' + base[id], base[id]))
  } else {
    el.type = 'number'
    el.min = f.min
    el.max = f.max
    el.step = 1 / f.scale
    el.title = f.min + '–' + f.max + ' ' + f.unit
  }
  el.id = 'field-' + id
  el.value = Object.hasOwn(edits, id) ? edits[id] : base[id]
  el.setAttribute('aria-label', description(id))
  box.classList.toggle('changed', Object.hasOwn(edits, id))
  el.oninput = () => {
    const slot = Number(id.match(/^(?:current|ratio)([1-9])$/)?.[1])
    if (slots.includes(slot)) previewSlot = slot
    const x = el.value === '' ? NaN : Number(el.value)
    if (x === base[id]) delete edits[id]
    else edits[id] = x
    box.classList.toggle('changed', Object.hasOwn(edits, id))
    update()
  }
  box.append(el, node('span', f.unit))
  label.append(node('span', f.label), box)
  return label
}
function renderLevels() {
  const labels = node('div', undefined, 'line labels')
  for (const s of ['Level', 'Max current', 'Support', 'Speed limit', 'Est. max speed', 'Amps'])
    labels.append(node('span', s))
  const motorLabel = node('span')
  motorLabel.id = 'motorLabel'
  labels.append(motorLabel)
  $('levels').replaceChildren(labels)
  for (const i of all ? [1, 2, 3, 4, 5, 6, 7, 8, 9] : slots) {
    const n = slots.indexOf(i) + 1
    const row = node('div', undefined, 'line')
    const badge = node('div', undefined, 'badge'),
      name = node('b', n ? 'PAS ' + n : 'Unused')
    name.append(node('small', 'Slot ' + i))
    badge.append(node('span', n || '–', 'num n' + n), name)
    const amps = node('div', undefined, 'amp')
    amps.id = 'amp' + i
    const speed = node('div', undefined, 'pas-speed')
    speed.id = 'pasSpeed' + i
    speed.dataset.label = 'Est. max speed'
    speed.setAttribute('aria-label', (n ? 'PAS ' + n : 'Slot ' + i) + ' estimated maximum assist speed')
    const motor = node('div', undefined, 'motor-estimate')
    motor.id = 'motor' + i
    row.append(badge, ...['current', 'ratio', 'limit'].map((id) => control(id + i)), speed, amps, motor)
    $('levels').append(row)
  }
  $('nine').textContent = all ? 'Show 3 levels' : 'Show all 9 slots'
}
function group(id, list) {
  $(id).replaceChildren(...list.filter((k) => base[k] !== undefined).map(control))
}
function render() {
  $('model').textContent = 'BAFANG H700  /  ' + text(blocks['2:6002'])
  renderLevels()
  group('speedFields', ['speed', 'circ', 'wheel', 'amps'])
  group('motorFields', ['rpm', 'angle', 'ceiling', 'walk', 'start', 'rise', 'fall'])
  group('calFields', ['reduction', 'magnets', 'pulses'])
  group('auxFields', ['capacity', 'fullRange', 'lowAmps', 'low1', 'low2', 'light', 'service'])
  $('torqueFields').replaceChildren()
  $('profiles').hidden = !blocks[keys.torque]
  if (blocks[keys.torque])
    for (let i = 0; i < 6; i++) {
      const d = node('details'),
        g = node('div', undefined, 'grid')
      g.append(...profiles.map((_, j) => control('p' + i + '_' + j)))
      d.append(node('summary', 'Profile ' + (i + 1)), g)
      $('torqueFields').append(d)
    }
  details()
  update()
}
function stats(id, list) {
  const panel = $(id)
  panel.replaceChildren()
  for (const [name, value, unit] of list) {
    const box = node('div', name),
      b = node('b', value ?? '—')
    if (unit && value != null) b.append(node('small', ' ' + unit))
    box.append(b)
    panel.append(box)
  }
}
function row(table, items, head = false) {
  const tr = node('tr')
  tr.append(...items.map((s) => node(head ? 'th' : 'td', s)))
  table.append(tr)
}
function details() {
  const p = blocks[keys.power]
  stats('identity', [
    ['Controller', text(blocks['2:6002'])],
    ['Hardware', text(blocks['2:6000'])],
    ['Firmware', text(blocks['2:6001'])],
    ['Display', text(blocks['3:6002'])],
    ['System voltage', p[0], 'V'],
    ['Reduction ratio', (u16(p, 22) / 100).toFixed(2) + '∶1'],
    ['Rotor speed', base.rpm, 'rpm'],
    ['Speed sensor magnets', p[20]],
    ['Motor pole pairs', p[19]],
    ['Battery cycles', blocks['4:6401'] ? u16(blocks['4:6401']) : null],
    ['Rated battery capacity', blocks['4:6400'] ? u16(blocks['4:6400'], 2) / 1000 : null, 'Ah'],
    ['Controller capacity field', u16(p, 7) / 1000 || null, 'Ah'],
    ['Voltage cutoff under load', u16(p, 3) / 1000 || null, 'V'],
    ['Idle voltage cutoff', u16(p, 5) / 1000 || null, 'V'],
    [
      'Lamp rating',
      blocks['2:600f']?.length === 64
        ? blocks['2:600f'][37] + ' V · ' + blocks['2:600f'][38] / 10 + ' A'
        : null,
    ],
  ])
  const t = node('table')
  row(t, ['Slot', 'Display', 'Total km', 'Total hours', 'Trip km', 'Trip hours'], true)
  for (let i = 1; i <= 9; i++) {
    const dist = ride(blocks, i),
      trip = ride(blocks, i, true)
    row(t, [
      i,
      slots.includes(i) ? 'PAS ' + (slots.indexOf(i) + 1) : '—',
      ...[dist, trip].flatMap((x) =>
        x ? [x.km.toFixed(2), (x.seconds / 3600).toFixed(2)] : ['—', '—'],
      ),
    ])
  }
  $('history').replaceChildren(t)
  $('raw').replaceChildren()
  for (const [k, b] of Object.entries(blocks))
    $('raw').append(node('b', k + ' · ' + b.length + ' bytes'), node('code', hex(b)))
}
function chart() {
  const c = $('chart'),
    w = c.clientWidth,
    h = c.clientHeight,
    d = window.devicePixelRatio || 1
  c.width = w * d
  c.height = h * d
  const ctx = c.getContext('2d')
  ctx.scale(d, d)
  const now = performance.now(),
    recent = samples.slice(-1200).filter((s) => s.at > now - 60000)
  const maxima = [
    Math.max(40, ...recent.map((s) => Math.ceil(s.speed / 10) * 10)),
    Math.max(500, ...recent.map((s) => Math.ceil(s.power / 100) * 100)),
  ]
  ctx.font = '12px system-ui'
  for (let i = 0; i <= 4; i++) {
    const y = 10 + ((h - 20) * i) / 4
    ctx.strokeStyle = '#e2ebe7'
    ctx.beginPath()
    ctx.moveTo(32, y)
    ctx.lineTo(w - 40, y)
    ctx.stroke()
    ctx.fillStyle = '#09684d'
    ctx.fillText(String((maxima[0] * (4 - i)) / 4), 0, y + 4)
    ctx.fillStyle = '#a96019'
    ctx.fillText(String((maxima[1] * (4 - i)) / 4), w - 32, y + 4)
  }
  if (!recent.length) {
    ctx.fillStyle = '#586863'
    ctx.textAlign = 'center'
    ctx.fillText('Waiting for controller data', w / 2, h / 2 - 9)
  }
  for (const [i, key] of ['speed', 'power'].entries()) {
    ctx.strokeStyle = i ? '#bf701b' : '#09684d'
    ctx.lineWidth = 2
    ctx.beginPath()
    let last = -Infinity
    for (const s of recent) {
      const x = w - 40 - ((now - s.at) / 60000) * (w - 72),
        y = h - 10 - (s[key] / maxima[i]) * (h - 20)
      if (s.at - last > 1300) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
      last = s.at
    }
    ctx.stroke()
  }
}
function refreshLive() {
  if (page !== 'live') return
  for (const [id, map] of [
    ['primaryStats', primary],
    ['driveStats', drive],
    ['batteryStats', battery],
  ]) {
    stats(
      id,
      Object.entries(map).map(([k, [name, unit]]) => {
        let value = whenFresh(k) ? live[k] : null
        if (typeof value === 'number') value = Number(value.toFixed(k === 'power' ? 1 : 3))
        return [name, value, unit]
      }),
    )
  }
  $('samples').textContent = seen ? seen.toLocaleString() + ' frames · 60 s view' : 'Waiting for data'
  $('csv').disabled = !samples.length
  $('cells').replaceChildren()
  for (let i = 0; i < 10; i++)
    if (whenFresh('cell' + i))
      $('cells').append(node('span', 'Cell ' + (i + 1) + ' · ' + live['cell' + i].toFixed(3) + ' V'))
  chart()
}
function show(next) {
  page = next
  $('title').textContent = { tune: 'Ride settings', live: 'Live data', bike: 'Bike details' }[page]
  document.querySelectorAll('nav button').forEach((b) => {
    const active = b.dataset.page === page
    b.classList.toggle('selected', active)
    $(b.dataset.page).hidden = !active
  })
  refreshLive()
}
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => show(b.dataset.page)))
$('nine').onclick = () => {
  all = !all
  renderLevels()
  update()
}
$('csv').onclick = () => {
  const keys = [
    'time',
    'speed',
    'power',
    'current',
    'voltage',
    'cadence',
    'torque',
    'pas',
    'soc',
    'packV',
    'packA',
    'controller',
    'motor',
  ]
  const rows = samples.map((s) => keys.map((k) => s[k] ?? '').join(','))
  download(
    'iMove-' + Date.now() + '.csv',
    ['UTC,km/h,W,A,V,rpm,torque_mV,PAS,SOC_pct,pack_V,pack_A,controller_C,motor_C', ...rows].join('\n'),
    'text/csv',
  )
}

async function run(task) {
  if (busy) return
  busy = true
  state()
  try {
    await task()
  } catch (e) {
    notice(e.message, true)
  } finally {
    busy = false
    state()
  }
}
async function releaseConnection() {
  lastMismatch = undefined
  reference = undefined
  $('dialog').close()
  $('repairDialog').close()
  const prior = io
  io = null
  bus = null
  online = false
  live = {}
  times = {}
  state()
  await prior?.close().catch(() => {})
}
async function disconnect() {
  await releaseConnection()
  locked = false
  edits = {}
  blocks = demo()
  previewSlot = slots[2]
  base = values(blocks)
  render()
  notice('Disconnected. Showing example values only.')
}
async function connectionFailed(adapter, error) {
  if (io !== adapter) return
  // Keep the last screen for reference, but never let it authorize a write.
  locked = true
  await releaseConnection()
  if (!io)
    notice(error.message + ' Connect again to read the bike. Displayed values are unverified.', true)
}
async function read() {
  reference = undefined
  locked = true
  online = false
  const next = await readBike(bus, (k) => notice('Reading ' + k + '…'), { inspect: true })
  if (!io?.active) throw Error('Connection lost')
  if (live.levels !== undefined && live.levels !== 3)
    throw Error('This editor requires the three-level display.')
  blocks = next
  previewSlot = slots[2]
  base = values(blocks)
  edits = {}
  online = true
  const warning = checksumWarning(blocks)
  locked = Boolean(warning)
  if (warning) {
    let previous
    try {
      previous = JSON.parse(localStorage.getItem('imove.lastBackup'))
    } catch {}
    checkReference(previous)
  }
  render()
  if (
    lastMismatch &&
    (!blocks[lastMismatch.key] || hex(blocks[lastMismatch.key]) !== lastMismatch.bytes)
  )
    lastMismatch = undefined
  if (warning || lastMismatch)
    return notice(
      [
        lastMismatch?.summary,
        warning,
        warning
          ? 'Read-only. Two reads agreed. Normal edits are blocked until the checksum is valid.'
          : '',
        'The fields now show the values read from the bike.',
      ]
        .filter(Boolean)
        .join('\n'),
      true,
    )
  notice('Bike settings loaded. Edits stay here until you review and write them.')
}
function checkReference(file) {
  reference = undefined
  try {
    reviewChecksum(blocks, file)
    reference = file
    $('recoveryInfo').textContent =
      'All 63 data bytes match the backup after accounting for the current PAS speed limits. Review the repair to keep these settings.'
  } catch (e) {
    $('recoveryInfo').textContent =
      (file ? e.message + ' ' : '') + 'Choose the valid backup saved before the failed write.'
  }
}
$('chooseReference').onclick = () => $('reference').click()
$('reference').onchange = (event) => {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  run(async () => {
    reference = undefined
    if (file.size > 50000) throw Error('Not an iMove settings backup')
    checkReference(JSON.parse(await file.text()))
  })
}
$('reviewRepair').onclick = () => {
  const corrected = reviewChecksum(blocks, reference)
  const limits = slots.map((i) => displayValue('limit' + i, base['limit' + i])).join(' / ')
  $('repairSummary').textContent =
    'Change the checksum from ' +
    checksumCode(blocks[keys.power][63]) +
    ' to ' +
    checksumCode(corrected[63]) +
    '. Keep maximum rotor speed at ' +
    displayValue('rpm', base.rpm) +
    ' and PAS speed limits at ' +
    limits +
    '. All other data stays the same.'
  $('repairDialog').showModal()
}
$('cancelRepair').onclick = () => $('repairDialog').close()
$('repair').onclick = () => {
  $('repairDialog').close()
  run(async () => {
    const file = reference
    const adapter = io
    const snapshot = blocks
    function repairGuard() {
      if (!file || file !== reference || !locked || blocks !== snapshot || adapter !== io || changed())
        throw Error('Read the bike again before reviewing a repair.')
      checkStationary()
    }
    repairGuard()
    notice('Checking the bike against the backup and verifying the checksum repair…')
    try {
      await repairChecksum(bus, snapshot, file, repairGuard, (data) => {
        // Preserve the last valid restore point. An inconsistent snapshot is diagnostic only.
        const json = JSON.stringify({ ...data, format: 'imove-diagnostic-1' })
        localStorage.setItem('imove.beforeRepair', json)
        download('iMove-before-repair-' + Date.now() + '.json', json)
      })
    } catch (e) {
      reference = undefined
      $('recoveryInfo').textContent = 'Select Read bike to check the controller before another review.'
      throw Error('Repair unverified. ' + e.message + ' Read the bike again.')
    }
    lastMismatch = undefined
    try {
      await read()
    } catch (e) {
      return connectionFailed(adapter, e)
    }
    if (!locked && hex(blocks[keys.power].slice(0, 63)) === hex(snapshot[keys.power].slice(0, 63)))
      notice('Checksum repaired and verified. All 63 settings bytes are unchanged.')
    else if (!locked) {
      locked = true
      notice('Controller settings changed after verification. Read the bike again.', true)
    }
  })
}
async function reread() {
  const adapter = io
  try {
    await read()
  } catch (e) {
    await connectionFailed(adapter, e)
  }
}
$('connect').title = 'Use the first paired CANable. Shift-click to choose another adapter.'
$('connect').onclick = (event) =>
  run(async () => {
    if (!canDiscard()) return
    if (io?.active) {
      if (online && hasBikeSignal()) return disconnect()
      if (!event.shiftKey) return reread()
      await releaseConnection()
    }
    if (!navigator.usb)
      throw Error('Open this app on localhost or HTTPS in Chrome or Edge to use WebUSB.')
    const device = await selectAdapter(navigator.usb, event.shiftKey)
    const adapter = new Adapter(device)
    io = adapter
    live = {}
    times = {}
    bus = new Protocol(adapter, received)
    const connection = bus
    try {
      await adapter.open(
        (id, b) => connection.receive(id, b),
        (e) => {
          if (io !== adapter) return
          adapter.active = false
          connection.pending?.fail(e)
          void connectionFailed(adapter, e)
        },
      )
      samples = []
      seen = 0
      await read()
    } catch (e) {
      await connectionFailed(adapter, e)
    }
  })
$('refresh').onclick = () => {
  if (canDiscard()) run(reread)
}
$('export').onclick = () => saveBackup(backup(blocks))
$('import').onclick = () => {
  if (canDiscard()) $('file').click()
}
function stageBackup(data) {
  const restored = restore(data, blocks)
  edits = Object.fromEntries(Object.entries(restored).filter(([k, v]) => v !== base[k]))
  show('tune')
  render()
  notice('Backup staged for review. Only editable fields can be restored.')
}
$('previous').onclick = () => {
  if (canDiscard()) run(async () => stageBackup(JSON.parse(localStorage.getItem('imove.lastBackup'))))
}
$('file').onchange = async (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  await run(async () => {
    if (file.size > 50000) throw Error('Not an iMove settings backup')
    stageBackup(JSON.parse(await file.text()))
  })
}
$('undo').onclick = () => {
  edits = {}
  render()
  if (!locked)
    notice(online ? 'Changes discarded.' : 'Example values only. Connect the bike to load settings.')
}
$('review').onclick = () => {
  try {
    const { changes } = plan(blocks, edits)
    const t = node('table')
    row(t, ['Setting', 'Current', 'Proposed'], true)
    for (const { id, from, to } of changes)
      row(t, [description(id), displayValue(id, from), displayValue(id, to)])
    $('changes').replaceChildren(t)
    $('warning').textContent = online
      ? 'Keep the bike stationary and powered. A backup will download before writing. Each changed block is read back. If a write fails, earlier blocks may already have changed.'
      : 'Offline preview. Connect your bike and read its settings before making real changes.'
    if (changes.some((c) => c.id === 'rpm'))
      $('warning').textContent +=
        ' This controller may ignore the rotor speed change and leave an invalid checksum. That would make the editor read-only.'
    if (changes.some((c) => fields[c.id].block === keys.support || fields[c.id].block === keys.torque))
      $('warning').textContent += ' Support and torque writes have only been tested in simulation.'
    $('apply').disabled = !online || locked
    $('dialog').showModal()
  } catch (e) {
    notice(e.message, true)
    $('notice').scrollIntoView({ block: 'center' })
  }
}
$('cancel').onclick = () => $('dialog').close()
$('apply').onclick = () => {
  $('dialog').close()
  run(async () => {
    guard()
    lastMismatch = undefined
    notice('Checking the connected bike and verifying changes…')
    try {
      const updated = await apply(bus, blocks, { ...edits }, guard, (data) => {
        localStorage.setItem('imove.lastBackup', JSON.stringify(data))
        saveBackup(data)
      })
      blocks = updated
      base = values(blocks)
      edits = {}
      render()
      notice('Saved. All changed blocks match the bike readback.')
    } catch (e) {
      locked = true
      lastMismatch = e.readback
      throw e
    }
  })
}
setInterval(() => {
  if (!busy && io) {
    if (online && !hasBikeSignal()) {
      // USB can stay open while the bike sleeps. Returning telemetry alone
      // cannot confirm that the displayed settings still match the bike.
      online = false
      locked = true
      $('dialog').close()
      $('repairDialog').close()
      state()
      notice('Controller signal lost. Switch on the display and select Reconnect to read the bike.', true)
    } else connectionState()
  }
  refreshLive()
}, 500)
render()

// Keep normal localhost development uncached. Use ?pwa for an offline test.
if (typeof location !== 'undefined' && (location.protocol === 'https:' || new URLSearchParams(location.search).has('pwa'))) {
  import('./install.mjs')
}
