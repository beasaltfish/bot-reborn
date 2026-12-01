// A device.write carries the driver's own language, so the bench asks the
// driver's contract before it stores anything (`core/device-writes.js`). A
// payload the contract refuses leaves the previous frame or command exactly
// where it was: the rendering must not show a half-written strip.
//
// These tests drive `benchDeviceWrite`, the same call `sim/main.js` makes, on
// the bench a shipped project actually builds — not a copy of its wiring. The
// resource that names a write (`driver` placed as `drv`) has to resolve here or
// the motor demo quietly stops again.

import test from 'node:test';
import assert from 'node:assert/strict';

import { addPart, emptyBench } from '../../sim/bench.js';
import { planById, planSteps } from '../../sim/plan.js';
import { applyStep, startBench } from '../../sim/recipes.js';
import { loadBenchBodies } from '../../sim/bench-bodies.js';
import { createBenchIo } from '../../sim/bench-io.js';
import { expandCommand } from '../../core/io-program.js';
import { MAX_PIXELS } from '../../core/device-writes.js';
import { DEVICES } from '../../sim/devices/catalog.js';
import { benchDeviceWrite } from '../../sim/devices/device-writes.js';

/** The bench a project's wiring builds, as `sim/main.js` builds it. @param {string} id */
const projectBench = (id) => planSteps(/** @type {any} */ (planById(id))).reduce(applyStep, startBench(emptyBench()));

const { bodies } = loadBenchBodies();
const stripBody = /** @type {any} */ (bodies['status-light-strip']);
const motorBody = /** @type {any} */ (bodies['motor-driver-basics']);
assert.ok(stripBody && motorBody, 'the shipped bodies load');

/** @returns {{ motor: Record<string, any>, strip: Record<string, any> }} */
const freshRuntime = () => ({ motor: {}, strip: {} });

/** The strip project's bench, with one strip wired DIN to GPIO6. */
const stripBench = projectBench('status-light-strip');
/** The motor project's bench: the driver is placed as `drv`. */
const motorBench = projectBench('motor-driver-basics');

test('a valid strip frame is stored on the placed part, as sent', () => {
  const runtime = freshRuntime();
  const pixels = [[255, 0, 0], [0, 255, 0], [1, 2, 3]];
  const write = benchDeviceWrite(stripBench, runtime, 'strip', { pixels }, stripBody);
  assert.deepEqual(write, { id: 'strip', slot: 'strip', state: { pixels } });
  assert.deepEqual(runtime, { motor: {}, strip: { strip: { pixels } } });
});

test('a valid motor command reaches the part its resource names, as sent', () => {
  const runtime = freshRuntime();
  // The body says `driver`; the wiring placed that resource as `drv`.
  const write = benchDeviceWrite(motorBench, runtime, 'driver', { direction: 'forward', speed: 0.6, load: 'idle' }, motorBody);
  assert.deepEqual(write, { id: 'drv', slot: 'motor', state: { direction: 'forward', speed: 0.6, load: 'idle' } });
  assert.deepEqual(runtime.motor, { drv: { direction: 'forward', speed: 0.6, load: 'idle' } });
  // `load` stays optional: nothing is defaulted on the way in.
  const bare = benchDeviceWrite(motorBench, freshRuntime(), 'driver', { direction: 'coast', speed: 1 }, motorBody);
  assert.deepEqual(bare.state, { direction: 'coast', speed: 1, load: undefined });
});

test('a strip frame the contract refuses is a bad-args sentence', () => {
  const tooMany = Array.from({ length: 61 }, () => [0, 0, 0]);
  assert.throws(() => benchDeviceWrite(stripBench, freshRuntime(), 'strip', { pixels: tooMany }, stripBody), /^Error: bad-args: ws2812 needs pixels of 1\.\.60/);
  assert.throws(() => benchDeviceWrite(stripBench, freshRuntime(), 'strip', { pixels: [[0, 0, 256]] }, stripBody), /^Error: bad-args: ws2812 pixels must be whole numbers/);
  assert.throws(() => benchDeviceWrite(stripBench, freshRuntime(), 'strip', { pixels: [[0, 0, 0.5]] }, stripBody), /^Error: bad-args: ws2812 pixels must be whole numbers/);
  assert.throws(() => benchDeviceWrite(stripBench, freshRuntime(), 'strip', { pixels: [] }, stripBody), /^Error: bad-args: ws2812 needs pixels/);
  assert.throws(() => benchDeviceWrite(stripBench, freshRuntime(), 'strip', /** @type {any} */ ([]), stripBody), /^Error: bad-args: device\.write needs a payload object/);
});

test('a motor command the contract refuses is a bad-args sentence', () => {
  assert.throws(() => benchDeviceWrite(motorBench, freshRuntime(), 'driver', { direction: 'forward', speed: 1.1 }, motorBody), /^Error: bad-args: tb6612fng speed must be a finite number 0\.\.1/);
  assert.throws(() => benchDeviceWrite(motorBench, freshRuntime(), 'driver', { direction: 'sideways', speed: 0.5 }, motorBody), /^Error: bad-args: tb6612fng needs a direction/);
  assert.throws(() => benchDeviceWrite(motorBench, freshRuntime(), 'driver', { direction: 'forward', speed: 0.5, load: 'heavy' }, motorBody), /^Error: bad-args: tb6612fng load must be idle, load or stall/);
});

test('a name with no placed part, or a part with no write model, is refused by that name', () => {
  assert.throws(() => benchDeviceWrite(stripBench, freshRuntime(), 'nope', {}, null), /^Error: no write model for nope$/);
  const servo = { resources: [{ name: 'servo1', part: 'sg90' }] };
  assert.throws(() => benchDeviceWrite(stripBench, freshRuntime(), 'servo1', { angle: 90 }, servo), /^Error: no write model for servo1$/);
});

test('a resource-named write is refused when the body does not carry its resource', () => {
  // The regression a hand-copied hook hid: `driver` only resolves through the
  // body's resource table, so a caller that forgets it must be refused, not
  // quietly write the first tb6612fng it finds.
  const runtime = freshRuntime();
  const payload = { direction: 'forward', speed: 0.6 };
  assert.throws(() => benchDeviceWrite(motorBench, runtime, 'driver', payload, null), /^Error: no write model for driver$/);
  assert.throws(
    () => benchDeviceWrite(motorBench, runtime, 'driver', payload, { resources: [{ name: 'driver', part: 'ws2812-strip' }] }),
    /^Error: no write model for driver$/,
  );
  assert.deepEqual(runtime, freshRuntime(), 'a refused write stored nothing');
});

test('two parts of one type are told apart by the resource pin, or refused', () => {
  // Motor: the body names `driver`; two bridges are placed, only `drv` has
  // PWMA on the resource's GPIO6.
  const extraDriver = addPart(motorBench, 'tb6612fng', { x: 40, z: 40 });
  const twoMotor = extraDriver.bench;
  const runtime = freshRuntime();
  const write = benchDeviceWrite(twoMotor, runtime, 'driver', { direction: 'forward', speed: 0.6 }, motorBody);
  assert.equal(write.id, 'drv');
  assert.deepEqual(Object.keys(runtime.motor), ['drv']);
  const { pwma: _pwma, ...noPin } = /** @type {any} */ (motorBody.resources[0]);
  assert.throws(
    () => benchDeviceWrite(twoMotor, freshRuntime(), 'driver', { direction: 'forward', speed: 0.6 }, { resources: [noPin] }),
    /^Error: unavailable: driver names 2 tb6612fng parts and no pwma pin chooses one$/,
  );

  // Strip: a resource name that is not the wiring id, two strips placed, only
  // `strip` has DIN on GPIO6.
  const extraStrip = addPart(stripBench, 'ws2812-strip', { x: 40, z: 40 });
  const twoStrip = extraStrip.bench;
  const light = { resources: [{ name: 'light', part: 'ws2812-strip', driver: 'ws2812', din: 6 }] };
  const pixels = [[0, 160, 40]];
  assert.equal(benchDeviceWrite(twoStrip, freshRuntime(), 'light', { pixels }, light).id, 'strip');
  const { din: _din, ...noDin } = /** @type {any} */ (light.resources[0]);
  assert.throws(
    () => benchDeviceWrite(twoStrip, freshRuntime(), 'light', { pixels }, { resources: [noDin] }),
    /^Error: unavailable: light names 2 ws2812-strip parts and no din pin chooses one$/,
  );
});

test('the bench IO reports the sentence and leaves the previous strip frame', async () => {
  const runtime = freshRuntime();
  const io = createBenchIo({ writeDevice: (device, payload) => benchDeviceWrite(stripBench, runtime, device, payload, stripBody) });
  await io.run({ op: 'device.write', args: { device: 'strip', pixels: [[0, 160, 40]] } });
  assert.deepEqual(runtime.strip, { strip: { pixels: [[0, 160, 40]] } });
  await assert.rejects(
    io.run({ op: 'device.write', args: { device: 'strip', pixels: [[0, 160, 40], [9, 9, 300]] } }),
    /bad-args: ws2812 pixels must be whole numbers/,
  );
  assert.deepEqual(runtime.strip, { strip: { pixels: [[0, 160, 40]] } }, 'the refused frame did not land');
});

test('the bench IO leaves the previous motor command when the next is refused', async () => {
  const runtime = freshRuntime();
  const io = createBenchIo({ writeDevice: (device, payload) => benchDeviceWrite(motorBench, runtime, device, payload, motorBody) });
  await io.run({ op: 'device.write', args: { device: 'driver', direction: 'reverse', speed: 0.25 } });
  await assert.rejects(
    io.run({ op: 'device.write', args: { device: 'driver', direction: 'reverse', speed: 4 } }),
    /bad-args: tb6612fng speed must be a finite number 0\.\.1/,
  );
  assert.deepEqual(runtime.motor, { drv: { direction: 'reverse', speed: 0.25, load: undefined } });
});

test('a resource that declares one driver but is placed as another is refused', () => {
  // The loader validates the resource's declared driver; the bench must speak
  // that driver or say why it cannot, never apply the placed part's contract.
  const light = { resources: [{ name: 'light', driver: 'tb6612fng', part: 'ws2812-strip', din: 6 }] };
  assert.throws(
    () => benchDeviceWrite(stripBench, freshRuntime(), 'light', { pixels: [[0, 160, 40]] }, light),
    /^Error: unavailable: light declares driver tb6612fng but is placed as ws2812$/,
  );
});

test('the frame limit is the length of the strip the bench models', () => {
  const pixels = DEVICES['ws2812-strip'].properties.pixels;
  if (pixels.kind !== 'number') assert.fail('the strip models a numeric pixel count');
  assert.equal(MAX_PIXELS, pixels.max);
  assert.equal(pixels.min, 1);
});

test('the shipped status-light-strip and motor-driver-basics still write', async () => {
  for (const id of ['status-light-strip', 'motor-driver-basics']) {
    const body = /** @type {any} */ (bodies[id]);
    assert.ok(body, id);
    const command = body.commands?.[0];
    const { ops, drop } = expandCommand(command, {}, body.resources ?? []);
    assert.equal(drop, undefined, `${id}: ${drop}`);
    const bench = projectBench(id);
    const runtime = freshRuntime();
    const io = createBenchIo({ writeDevice: (device, payload) => benchDeviceWrite(bench, runtime, device, payload, body) });
    for (const op of ops) await io.run(op);
    if (id === 'status-light-strip') {
      assert.deepEqual(runtime.strip, { strip: { pixels: [[0, 160, 40], [0, 160, 40], [0, 160, 40], [0, 160, 40]] } });
    } else {
      // The body names its resource `driver`; the wiring placed it as `drv`.
      assert.deepEqual(runtime.motor, { drv: { direction: 'forward', speed: 0.6, load: 'idle' } });
    }
  }
});
