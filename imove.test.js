'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { decode, startAdapter, controllerRead } = require('./imove');

function frame(id, data) {
    const raw = Buffer.alloc(20);
    raw.writeUInt32LE(0xffffffff);
    raw.writeUInt32LE(id, 4);
    raw[8] = raw.write(data, 12, 'hex');
    return raw;
}

test('retains the controller broadcasts normally filtered by the upstream sniffer', () => {
    const row = decode(frame(0x82f83201, 'b80be803100effff'));
    assert.equal(row.id, '02f83201');
    assert.equal(row.drive.speed, 30);
    assert.equal(row.drive.current, 10);
    assert.equal(row.drive.voltage, 36);
    assert.equal(row.inputW, 360);
    assert.equal(decode(frame(0x82f83200, '550000500000ffff')).drive.cadence, 80);
});

test('three-level display keeps the original assist code', () => {
    for (const [code, level] of [[12, 1], [2, 2], [3, 3]]) {
        const row = decode(frame(0x83106300, Buffer.from([3, code, 0]).toString('hex')));
        assert.equal(row.assistCode, code);
        assert.equal(row.assist, level);
    }
    assert.equal(decode(frame(0x83106300, '070c00')).assist, undefined);
});

test('echoes, errors, remote frames and malformed records are not telemetry', () => {
    assert.equal(decode(Buffer.alloc(20)).kind, 'echo');
    assert.equal(decode(frame(0x20000001, '')).kind, 'error');
    assert.equal(decode(frame(0xc2f83201, '')).kind, 'remote');
    assert.equal(decode(Buffer.alloc(8)).kind, 'invalid');
    assert.equal(decode(frame(0x82f83201, '20')).drive, undefined);
    assert.equal(decode(frame(0x123, 'ff')).id, '123');
});

test('fail closed before any configuration if hardware lacks silent mode', async () => {
    const caps = Buffer.alloc(40);
    caps.writeUInt32LE(48000000, 4);
    await assert.rejects(startAdapter(async type => {
        assert.equal(type, 0xc1);
        return caps;
    }), /listen-only/);
});

test('only configures the 250 kbit/s timing, silent start and stop', async () => {
    const calls = [];
    const caps = Buffer.alloc(40);
    caps.writeUInt32LE(243);
    caps.writeUInt32LE(48000000, 4);
    const stop = await startAdapter(async (type, request, channel, index, payload) => {
        if (type === 0xc1) return caps;
        calls.push([type, request, channel, index, ...Array.from({ length: payload.length / 4 },
            (_, i) => payload.readUInt32LE(4 * i))]);
        return payload.length;
    });
    await stop();
    assert.deepEqual(calls, [
        [0x41, 1, 0, 0, 1, 12, 2, 2, 12],
        [0x41, 2, 0, 0, 1, 1],
        [0x41, 2, 0, 0, 0, 0]
    ]);
});

test('iMove battery frames captured with the display disconnected', () => {
    const state = decode(Buffer.from('ffffffff0134f884050000000000081035000000', 'hex'));
    assert.equal(state.id, '04f83401');
    assert.deepEqual(state.battery, { current: 0, voltage: 41.04, temperature: 13 });
    const cap = decode(Buffer.from('ffffffff0034f88407000000b036b03664646400', 'hex'));
    assert.equal(cap.capacity.rsoc, 100);
    assert.equal(cap.capacity.capacity_left, 14000);
    assert.equal(cap.drive, undefined);
});

test('explicit probe is a payload-free read and its echo cannot be counted as a reply', () => {
    const request = controllerRead();
    assert.equal(request.toString('hex'), '0100000001321185000000000000000000000000');
    assert.equal(decode(request).kind, 'echo');
});

test('live H700 speed parameters are distinct from measured stationary speed', () => {
    const settings = decode(Buffer.from('ffffffff0332f88206000000ac0dc001c9080000', 'hex'));
    assert.equal(settings.speedSettings.speed_limit, 35);
    assert.equal(settings.speedSettings.circumference, 2249);
    const state = decode(Buffer.from('ffffffff0132f88208000000000000000f103334', 'hex'));
    assert.equal(state.drive.speed, 0);
    assert.equal(state.drive.voltage, 41.11);
    assert.equal(state.inputW, 0);
});
