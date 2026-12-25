// Command-line reader for the same CAN transactions used in the web app.
// Restrict the transport to read requests and their continuation acknowledgements.
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { Protocol, packet, telemetry, wait } from './can.mjs'
import { readBike, values, backup } from './settings.mjs'
import { startAdapter } from './imove.js'
import { writeFileSync } from 'node:fs'
const usb = createRequire(import.meta.url)('usb')
const devices = usb
  .getDeviceList()
  .filter(({ deviceDescriptor: d }) => d.idVendor === 0x1d50 && d.idProduct === 0x606f)
if (devices.length !== 1) throw Error('Connect exactly one CANable')
const [device] = devices
device.open()
const iface = device.interface(0)
iface.claim()
const input = iface.endpoint(0x81),
  output = iface.endpoint(2)
output.timeout = 500
let echo = 0,
  stop
const live = {}
const bus = new Protocol(
  {
    async send(node, op, cmd, b = []) {
      if (![1, 2].includes(op)) throw Error('Read-only')
      echo = (echo + 1) % 10
      if ((await output.transferAsync(packet(node, op, cmd, b, echo))) !== 20)
        throw Error('Short transfer')
    },
  },
  (id, b) => Object.assign(live, telemetry(id, b)),
)
try {
  stop = await startAdapter(promisify(device.controlTransfer).bind(device), 'probe')
  input.on('data', (b) => {
    if (
      b.length !== 20 ||
      b.readUInt32LE(0) !== 0xffffffff ||
      b.readUInt32LE(4) >>> 29 !== 4 ||
      b[8] > 8
    )
      return
    bus.receive(b.readUInt32LE(4) & 0x1fffffff, new Uint8Array(b.subarray(12, 12 + b[8])))
  })
  input.on('error', (e) => console.error(e.message))
  input.startPoll(2, 32)
  await wait(600)
  const blocks = await readBike(bus)
  const v = values(blocks)
  console.table(
    [3, 5, 9].map((slot, i) => ({
      PAS: i + 1,
      slot,
      current: v['current' + slot],
      support: v['ratio' + slot],
      speed: v['limit' + slot],
    })),
  )
  console.log({ kmh: v.speed, mm: v.circ, amps: v.amps, rpm: v.rpm, ratio: v.reduction })
  console.log('Live', live)
  console.log('Blocks', Object.fromEntries(Object.entries(blocks).map(([k, b]) => [k, b.length])))
  if (process.argv[2])
    writeFileSync(process.argv[2], JSON.stringify(backup(blocks), null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
} finally {
  if (input.pollActive) await promisify(input.stopPoll).call(input)
  if (stop) await stop()
  await promisify(iface.release).call(iface)
  device.close()
}
