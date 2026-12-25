'use strict';

// Hardware listen-only by default. Explicit --probe enables normal CAN acknowledgements
// and one fixed ControllerRealtime1 read. No display emulation or configuration writes.
const fs = require('node:fs');
const { promisify } = require('node:util');
const { performance } = require('node:perf_hooks');
const { parseCanFrame, BafangCanControllerParser: drive, BafangCanDisplayParser: display,
    BafangCanBatteryParser: battery, BafangCanSensorParser: sensor } = require('./bafang-parser');

function decode(raw) {
    if (raw.length !== 20 || raw[8] > 8 || raw[9] !== 0) return { kind: 'invalid' };
    if (raw.readUInt32LE(0) !== 0xffffffff) return { kind: 'echo' };
    const flags = raw.readUInt32LE(4);
    if (flags & 0x20000000) return { kind: 'error' };
    if (flags & 0x40000000) return { kind: 'remote' };
    const extended = Boolean(flags & 0x80000000);
    const id = (flags & (extended ? 0x1fffffff : 0x7ff)).toString(16).padStart(extended ? 8 : 3, '0');
    const data = raw.subarray(12, 12 + raw[8]);
    const row = { kind: 'data', id, data: data.toString('hex') };
    if (!extended || (flags >>> 24) > 0x8f) return row;
    const frame = parseCanFrame({ id: [...raw.subarray(4, 8)].reverse(), data: [...data] });
    if (![0, 2].includes(frame.canOperationCode)) return row;
    const cmd = flags & 0xffff;
    if (frame.sourceDeviceCode === 2 && data.length === 8) {
        if (cmd === 0x3200) row.drive = drive.package0(frame);
        if (cmd === 0x3201) {
            row.drive = drive.package1(frame);
            row.inputW = Number((row.drive.voltage * row.drive.current).toFixed(2));
        }
    }
    if (frame.sourceDeviceCode === 2 && cmd === 0x3203 && data.length >= 6)
        row.speedSettings = drive.parameter3(frame);
    if (frame.sourceDeviceCode === 4) {
        if (cmd === 0x3400 && data.length >= 7) row.capacity = battery.capacity(frame);
        if (cmd === 0x3401 && data.length >= 5) row.battery = battery.state(frame);
    }
    if (frame.sourceDeviceCode === 1 && cmd === 0x3100 && data.length >= 3)
        row.sensor = sensor.package0(frame);
    if (frame.sourceDeviceCode === 3 && cmd === 0x6300 && data.length >= 3) {
        row.assistCode = data[1];
        if ([3, 5, 9].includes(data[0] & 15))
            row.assist = display.package0(frame).current_assist_level;
    }
    return row;
}

function controllerRead() {
    // Bafang tool 5 -> drive 2, operation READ (1), 0x3201. No payload.
    const msg = Buffer.alloc(20);
    msg.writeUInt32LE(1, 0);
    msg.writeUInt32LE(0x85113201, 4);
    return msg;
}

async function startAdapter(control, mode = 'silent') {
    if (!['silent', 'probe'].includes(mode)) throw new Error('Unsupported mode');
    const caps = await control(0xc1, 4, 0, 0, 40);
    if (caps.length !== 40 || !(caps.readUInt32LE(0) & 1))
        throw new Error('Hardware listen-only unavailable. Refusing to start.');
    if (caps.readUInt32LE(4) !== 48000000)
        throw new Error('This iMove reader expects the 48 MHz CANable.');
    // Same 250 kbit/s timing as gsusb.js. Mode flag 1 is listen-only.
    async function configure(request, words) {
        const bytes = Buffer.alloc(4 * words.length);
        words.forEach((v, i) => bytes.writeUInt32LE(v, 4 * i));
        if (await control(0x41, request, 0, 0, bytes) !== bytes.length)
            throw new Error('Short USB control transfer');
    }
    await configure(1, [1, 12, 2, 2, 12]);
    const stop = () => configure(2, [0, 0]);
    try {
        await configure(2, [1, mode === 'silent' ? 1 : 0]);
    } catch (error) {
        await stop();
        throw error;
    }
    return stop;
}

async function main(args) {
    const mode = args[0] === '--probe' ? 'probe' : 'silent';
    if (mode === 'probe') args.shift();
    if (args.length > 1) throw new Error('Usage: node imove.js [--probe] [seconds]');
    const seconds = Number(args[0] ?? 30);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('Expected positive duration in seconds');
    const usb = require('usb');
    const devices = usb.getDeviceList().filter(({ deviceDescriptor: d }) =>
        d.idVendor === 0x1d50 && d.idProduct === 0x606f);
    if (devices.length !== 1) throw new Error('Connect exactly one CANable 1d50:606f.');
    const [device] = devices;
    let done = false;
    process.on('SIGINT', () => { done = true; });
    process.on('SIGTERM', () => { done = true; });
    const counts = new Map();
    const seen = new Map();
    const path = 'logs/imove-' + Date.now() + '.jsonl';
    fs.mkdirSync('logs', { recursive: true });
    let claimed, stop, log;
    device.open();
    try {
        log = fs.openSync(path, 'wx', 0o600);
        device.timeout = 1500;
        const iface = device.interface(0);
        iface.claim();
        claimed = iface;
        const input = iface.endpoint(0x81);
        input.timeout = 250;
        stop = await startAdapter(promisify(device.controlTransfer).bind(device), mode);
        console.log('CANable 250 kbit/s • ' + mode + ' • ' + path);
        if (mode === 'probe' && !done) {
            const output = iface.endpoint(0x02);
            output.timeout = 500;
            const request = controllerRead();
            if (await output.transferAsync(request) !== request.length) throw new Error('Incomplete read request');
        }
        const start = performance.now();
        let next = start + 5000;
        while (!done && performance.now() - start < seconds * 1000) {
            if (performance.now() >= next) {
                console.log('Received', Object.fromEntries(counts));
                next += 5000;
            }
            let packet;
            try { packet = await input.transferAsync(32); }
            catch (err) {
                if (err.errno === usb.usb.LIBUSB_TRANSFER_TIMED_OUT) continue;
                throw err;
            }
            const row = decode(packet);
            const key = row.id || row.kind;
            counts.set(key, (counts.get(key) || 0) + 1);
            const line = JSON.stringify({ time: new Date().toISOString(), raw: packet.toString('hex'), ...row });
            fs.writeSync(log, line + '\n');
            if (!seen.has(key) || seen.get(key) !== row.assistCode) console.log(line);
            seen.set(key, row.assistCode);
        }
        console.log('Final counts', Object.fromEntries(counts));
    } finally {
        if (log !== undefined) fs.closeSync(log);
        try { if (stop) await stop(); }
        finally {
            try { if (claimed) await promisify(claimed.release).call(claimed); }
            finally { device.close(); }
        }
    }
}

module.exports = { decode, startAdapter, controllerRead };
if (require.main === module) main(process.argv.slice(2)).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
});
