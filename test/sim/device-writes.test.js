// A device.write carries the driver's own language, so the bench asks the
// driver's contract before it stores anything (`core/device-writes.js`). A
// payload the contract refuses leaves the previous frame or command exactly
// where it was: the rendering must not show a half-written strip.

import test from 'node:test';
import assert from 'node:assert/strict';

import { benchDevicePart, benchDeviceWrite } from '../../sim/devices/device-writes.js';
import { createBenchIo } from '../../sim/bench-io.js';
import { loadBenchBodies } from '../../sim/bench-bodies.js';
import { expandCommand } from '../../core/io-program.js';

/** A placed part, as the bench holds it. @param {string} id @param {string} part */
const placed = (id, part) => ({ id, part, properties: {}, at: { x: 0, z: 0 }, rot: 0, seated: false, burnt: false });

/**
 * The bench's write hook, wired the way `sim/main.js` wires it: the write is
 * resolved to a placed part, the contract runs, and only an accepted payload
 * reaches the runtime map — keyed by the part the wiring placed.
 * @param {{ motor: Record<string, any>, strip: Record<string, any> }} runtime
 * @param {{ id: string, part: string }[]} parts
 * @param {{ name: string, part?: string }[]} resources
 */
const writer = (runtime, parts, resources = []) => (/** @type {string} */ device, /** @type {Record<string, any>} */ payload) => {
  const part = benchDevicePart(parts, device, resources);
  assert.ok(part, `${device} placed`);
  const write = benchDeviceWrite(part, payload);
  runtime[write.slot][part.id] = write.state;
};

test('a valid strip frame is stored as sent, with no clamping', () => {
  const pixels = [[255, 0, 0], [0, 255, 0], [1, 2, 3]];
  const write = benchDeviceWrite(placed('strip', 'ws2812-strip'), { pixels });
  assert.equal(write.slot, 'strip');
  assert.deepEqual(write.state, { pixels });
  // The same array, not a copy that could have been shortened or rounded.
  assert.equal(write.state.pixels, pixels);
});

test('a valid motor command is stored as sent, load optional and never defaulted', () => {
  const forward = benchDeviceWrite(placed('drv', 'tb6612fng'), { direction: 'forward', speed: 0.6, load: 'idle' });
  assert.equal(forward.slot, 'motor');
  assert.deepEqual(forward.state, { direction: 'forward', speed: 0.6, load: 'idle' });
  const bare = benchDeviceWrite(placed('drv', 'tb6612fng'), { direction: 'coast', speed: 1 });
  assert.deepEqual(bare.state, { direction: 'coast', speed: 1, load: undefined });
  assert.equal(Object.hasOwn(bare.state, 'load'), true);
});

test('a strip frame the contract refuses is a bad-args sentence', () => {
  const part = placed('strip', 'ws2812-strip');
  const tooMany = Array.from({ length: 61 }, () => [0, 0, 0]);
  assert.throws(() => benchDeviceWrite(part, { pixels: tooMany }), /^Error: bad-args: ws2812 needs pixels of 1\.\.60/);
  assert.throws(() => benchDeviceWrite(part, { pixels: [[0, 0, 256]] }), /^Error: bad-args: ws2812 pixels must be whole numbers/);
  assert.throws(() => benchDeviceWrite(part, { pixels: [[0, 0, 0.5]] }), /^Error: bad-args: ws2812 pixels must be whole numbers/);
  assert.throws(() => benchDeviceWrite(part, { pixels: [] }), /^Error: bad-args: ws2812 needs pixels/);
  assert.throws(() => benchDeviceWrite(part, /** @type {any} */ ([])), /^Error: bad-args: device\.write needs a payload object/);
});

test('a motor command the contract refuses is a bad-args sentence', () => {
  const part = placed('drv', 'tb6612fng');
  assert.throws(() => benchDeviceWrite(part, { direction: 'forward', speed: 1.1 }), /^Error: bad-args: tb6612fng speed must be a finite number 0\.\.1/);
  assert.throws(() => benchDeviceWrite(part, { direction: 'sideways', speed: 0.5 }), /^Error: bad-args: tb6612fng needs a direction/);
  assert.throws(() => benchDeviceWrite(part, { direction: 'forward', speed: 0.5, load: 'heavy' }), /^Error: bad-args: tb6612fng load must be idle, load or stall/);
});

test('a part with no write model is refused by name', () => {
  assert.throws(() => benchDeviceWrite(placed('servo1', 'sg90'), { angle: 90 }), /no write model for servo1/);
});

test('the bench IO reports the sentence and leaves the previous state', async () => {
  /** @type {{ motor: Record<string, any>, strip: Record<string, any> }} */
  const runtime = { motor: {}, strip: {} };
  const parts = [placed('strip', 'ws2812-strip')];
  const io = createBenchIo({ writeDevice: writer(runtime, parts) });
  await io.run({ op: 'device.write', args: { device: 'strip', pixels: [[0, 160, 40]] } });
  assert.deepEqual(runtime.strip.strip, { pixels: [[0, 160, 40]] });
  await assert.rejects(
    io.run({ op: 'device.write', args: { device: 'strip', pixels: [[0, 160, 40], [9, 9, 300]] } }),
    /bad-args: ws2812 pixels must be whole numbers/,
  );
  assert.deepEqual(runtime.strip.strip, { pixels: [[0, 160, 40]] }, 'the refused frame did not land');
});

test('the bench IO leaves the previous motor command when the next is refused', async () => {
  /** @type {{ motor: Record<string, any>, strip: Record<string, any> }} */
  const runtime = { motor: {}, strip: {} };
  const parts = [placed('drv', 'tb6612fng')];
  const io = createBenchIo({ writeDevice: writer(runtime, parts) });
  await io.run({ op: 'device.write', args: { device: 'drv', direction: 'reverse', speed: 0.25 } });
  await assert.rejects(
    io.run({ op: 'device.write', args: { device: 'drv', direction: 'reverse', speed: 4 } }),
    /bad-args: tb6612fng speed must be a finite number 0\.\.1/,
  );
  assert.deepEqual(runtime.motor.drv, { direction: 'reverse', speed: 0.25, load: undefined });
});

test('a body resource resolves to the part the wiring placed', () => {
  const parts = [placed('esp', 'esp32'), placed('drv', 'tb6612fng'), placed('motor', 'dc-motor-small')];
  // The wiring id wins when it is the name.
  assert.equal(benchDevicePart(parts, 'drv')?.id, 'drv');
  // A resource name that differs from the wiring id resolves through `part`.
  assert.equal(benchDevicePart(parts, 'driver', [{ name: 'driver', part: 'tb6612fng' }])?.id, 'drv');
  // A resource with no part (a pin, a bus) and an unknown name resolve to nothing.
  assert.equal(benchDevicePart(parts, 'led', /** @type {any} */ ([{ name: 'led', gpio: 5 }])), undefined);
  assert.equal(benchDevicePart(parts, 'nope', []), undefined);
});

test('the shipped status-light-strip and motor-driver-basics still write', async () => {
  const { bodies, problems } = loadBenchBodies();
  assert.deepEqual(problems, []);
  for (const id of ['status-light-strip', 'motor-driver-basics']) {
    const body = bodies[id];
    assert.ok(body, id);
    const command = /** @type {any} */ (body.commands?.[0]);
    const { ops, drop } = expandCommand(command, {}, body.resources ?? []);
    assert.equal(drop, undefined, `${id}: ${drop}`);
    const parts = (body.wiring?.parts ?? []).map((part) => placed(part.id, part.part));
    /** @type {{ motor: Record<string, any>, strip: Record<string, any> }} */
    const runtime = { motor: {}, strip: {} };
    const io = createBenchIo({ writeDevice: writer(runtime, parts, body.resources ?? []) });
    for (const op of ops) await io.run(op);
    if (id === 'status-light-strip') {
      assert.deepEqual(runtime.strip, { strip: { pixels: [[0, 160, 40], [0, 160, 40], [0, 160, 40], [0, 160, 40]] } });
    } else {
      // The body names its resource `driver`; the wiring placed it as `drv`.
      assert.deepEqual(runtime.motor, { drv: { direction: 'forward', speed: 0.6, load: 'idle' } });
    }
  }
});
