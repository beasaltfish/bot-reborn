import test from 'node:test';
import assert from 'node:assert/strict';

import { createBenchIo } from '../../sim/bench-io.js';
import { createBus } from '../../sim/bus.js';
import { createConfiguredResources } from '../../sim/configured-resources.js';
import { createBoardRuntime } from '../../sim/firmware/runtime.js';
import { emptyBench } from '../../sim/bench.js';
import { IoExecutor } from '../../server/body/executor.js';

/**
 * A bench IO wired the way `sim/main.js` wires it: resources by name, and a
 * bus whose device model is the test's fake.
 */
function bench() {
  const env = {
    /** @type {{ reg: number, bytes: number[] }[]} */
    writes: [],
    /** @param {number} reg @param {number} n */
    read(reg, n) {
      return Array.from({ length: n }, (_, offset) => (reg + offset) & 0xff);
    },
    /** @param {number} reg @param {number[]} bytes */
    write(reg, bytes) {
      this.writes.push({ reg, bytes });
    },
  };
  const bus = createBus({ devices: { 0x76: env }, adc: { '3': 725 } });
  const resources = new Map([
    ['env', { name: 'env', kind: 'i2c', address: 0x76 }],
    ['ghost', { name: 'ghost', kind: 'i2c', address: 0x50 }],
    ['light', { name: 'light', kind: 'adc', gpio: 3 }],
    ['sig', { name: 'sig', kind: 'gpio', gpio: 5, direction: 'output', safe: 0 }],
  ]);
  const io = createBenchIo({
    pins: {},
    resources,
    i2cRead: (/** @type {any} */ resource, /** @type {number} */ reg, /** @type {number} */ n) => bus.i2cRead(resource, reg, n),
    i2cWrite: (/** @type {any} */ resource, /** @type {number[]} */ bytes) => bus.i2cWrite(resource, bytes),
    adcRead: (/** @type {number} */ gpio) => bus.adcRead(gpio),
  });
  return { io, env, bus };
}

test('a declared i2c read returns the fake device bytes', async () => {
  const { io } = bench();
  await io.run({ op: 'i2c.write', args: { target: 'env', write: [0x10, 0xaa] } });
  assert.deepEqual(await io.run({ op: 'i2c.read', args: { target: 'env', read: 3 } }), [0x10, 0x11, 0x12]);
});

test('an i2c write reaches the device with the resource address', async () => {
  const { io, env } = bench();
  await io.run({ op: 'i2c.write', args: { target: 'env', write: [0x24, 0xe7] } });
  assert.deepEqual(env.writes, [{ reg: 0x24, bytes: [0xe7] }]);
});

test('a target the body did not declare is refused', async () => {
  const { io } = bench();
  await assert.rejects(io.run({ op: 'i2c.read', args: { target: 'nope', read: 1 } }), /unavailable/);
  await assert.rejects(io.run({ op: 'i2c.write', args: { target: 'nope', write: [1] } }), /unavailable/);
  await assert.rejects(io.run({ op: 'adc.read', args: { target: 'nope' } }), /unavailable/);
});

test('a declared address no device answers is refused, not zeros', async () => {
  const { io } = bench();
  await assert.rejects(io.run({ op: 'i2c.write', args: { target: 'ghost', write: [0x00] } }), /unavailable/);
  await assert.rejects(io.run({ op: 'i2c.read', args: { target: 'ghost', read: 1 } }), /unavailable/);
});

test('an i2c read with no register written first is refused', async () => {
  const { io } = bench();
  await assert.rejects(io.run({ op: 'i2c.read', args: { target: 'env', read: 1 } }), /unavailable/);
});

test('an op that is not an i2c or adc resource is refused', async () => {
  const { io } = bench();
  await assert.rejects(io.run({ op: 'adc.read', args: { target: 'env' } }), /unavailable/);
  await assert.rejects(io.run({ op: 'i2c.read', args: { target: 'light', read: 1 } }), /unavailable/);
  await assert.rejects(io.run({ op: 'i2c.read', args: { target: 'sig', read: 1 } }), /unavailable/);
});

test('an i2c read count that is not 1..64 is refused', async () => {
  const { io } = bench();
  await io.run({ op: 'i2c.write', args: { target: 'env', write: [0x00] } });
  await assert.rejects(io.run({ op: 'i2c.read', args: { target: 'env', read: 0 } }), /bad-args/);
  await assert.rejects(io.run({ op: 'i2c.read', args: { target: 'env', read: 65 } }), /bad-args/);
  await assert.rejects(io.run({ op: 'i2c.read', args: { target: 'env', read: '2' } }), /bad-args/);
  await assert.rejects(io.run({ op: 'i2c.write', args: { target: 'env', write: ['1'] } }), /bad-args/);
});

test('adc.read returns the configured millivolts of the declared input', async () => {
  const { io } = bench();
  assert.equal(await io.run({ op: 'adc.read', args: { target: 'light' } }), 725);
});

test('disconnect releases nothing a read touched: the bus still answers', async () => {
  const { io } = bench();
  await io.run({ op: 'i2c.write', args: { target: 'env', write: [0x20] } });
  const before = await io.run({ op: 'i2c.read', args: { target: 'env', read: 2 } });
  await io.disconnect();
  assert.deepEqual(await io.run({ op: 'i2c.read', args: { target: 'env', read: 2 } }), before);
});

test('a Record resource table filled after wiring still resolves a target', async () => {
  // The live bench hands the bench IO a Record and mutates it when `configure`
  // arrives; the bus tests use a Map, so this is the shape that could drift.
  const bus = createBus({ devices: { 0x76: { read: (reg) => [reg], write() {} } } });
  const configured = createConfiguredResources();
  const io = createBenchIo({
    pins: {},
    resources: configured.table,
    i2cRead: (resource, reg, n) => bus.i2cRead(resource, reg, n),
    i2cWrite: (resource, bytes) => bus.i2cWrite(resource, bytes),
  });
  // Nothing declared yet: the op has no resource to resolve.
  await assert.rejects(io.run({ op: 'i2c.write', args: { target: 'env', write: [0x00] } }), /unavailable/);
  // What the runtime's onConfigure path does, after the bench was built.
  configured.set([{ name: 'env', kind: 'i2c', address: 0x76 }]);
  await io.run({ op: 'i2c.write', args: { target: 'env', write: [0x10] } });
  assert.deepEqual(await io.run({ op: 'i2c.read', args: { target: 'env', read: 1 } }), [0x10]);
});

test('a configure table cannot be polluted through a resource name', () => {
  const configured = createConfiguredResources();
  configured.set([
    { name: '__proto__', kind: 'gpio', gpio: 1 },
    { name: 'constructor', kind: 'gpio', gpio: 2 },
    { name: 'ok', kind: 'gpio', gpio: 3 },
  ]);
  assert.equal(Object.hasOwn(configured.table, '__proto__'), false);
  assert.equal(Object.hasOwn(configured.table, 'constructor'), false);
  assert.equal(configured.table.ok.gpio, 3);
  assert.equal(/** @type {any} */ ({}).gpio, undefined, 'the prototype was untouched');
});

test('an adc answer that is not millivolts is refused', async () => {
  const io = createBenchIo({
    pins: {},
    resources: new Map([['light', { name: 'light', kind: 'adc', gpio: 3 }]]),
    adcRead: () => -1,
  });
  await assert.rejects(io.run({ op: 'adc.read', args: { target: 'light' } }), /unavailable/);
});

test('a declared gpio pin obeys its direction and safe value', async () => {
  /** @type {Record<number, number>} */
  const pins = { 4: 0, 5: 0 };
  const io = createBenchIo({
    pins,
    resources: new Map([
      ['button', { name: 'button', kind: 'gpio', gpio: 4, direction: 'input' }],
      ['led', { name: 'led', kind: 'gpio', gpio: 5, direction: 'output', safe: 0 }],
    ]),
  });
  // A declared input reads; a declared output writes with its own safe.
  assert.equal(await io.run({ op: 'pin.read', args: { pin: 4 } }), 0);
  await io.run({ op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0 });
  assert.equal(io.level(5), 1);

  // Wrong direction is refused before the pin moves.
  await assert.rejects(io.run({ op: 'pin.write', args: { pin: 4, level: 1 }, safe: 0 }),
    /pin 4 is not a gpio output/);
  await assert.rejects(io.run({ op: 'pin.read', args: { pin: 5 } }), /pin 5 is not a gpio input/);
  // A safe that is not the resource's is refused, not trusted from the wire.
  await assert.rejects(io.run({ op: 'pin.write', args: { pin: 5, level: 0 }, safe: 1 }),
    /safe does not match the declared output/);
  assert.equal(io.level(5), 1);
});

test('a pin no resource declares is refused on the bridge path', async () => {
  const io = createBenchIo({
    pins: { 9: 0 },
    resources: new Map([['led', { name: 'led', kind: 'gpio', gpio: 5, direction: 'output', safe: 0 }]]),
  });
  await assert.rejects(io.run({ op: 'pin.write', args: { pin: 9, level: 1 }, safe: 0 }),
    /pin 9 is not declared/);
  await assert.rejects(io.run({ op: 'pin.read', args: { pin: 9 } }), /pin 9 is not declared/);
  assert.equal(io.level(9), 0);
});

test('without a table, the local bench still reads and writes raw pins', async () => {
  const io = createBenchIo({ pins: { 5: 0 } });
  await io.run({ op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0 });
  assert.equal(await io.run({ op: 'pin.read', args: { pin: 5 } }), 1);
});

const benchState = emptyBench();
const board = { ...benchState.board, settings: { ...benchState.board.settings, token: 'a'.repeat(32) } };
const OUTCOME = { esp: 'ok', mic: 'ok', amp: 'ok', screenModel: null, parts: {} };

test('a sim body acks configure and its op then proceeds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {any} */ let link;
  /** @type {any[]} */ const sent = [];
  /** @type {IoExecutor | undefined} */ let executor;
  const io = createBenchIo({ pins: { 5: 1 } });
  const runtime = createBoardRuntime({
    board,
    bench: benchState,
    outcome: OUTCOME,
    profile: {},
    brainUrl: 'ws://brain/body',
    connect: (/** @type {any} */ opts) => {
      link = opts;
      return {
        close() {},
        send: (/** @type {any} */ msg) => {
          sent.push(msg);
          // The gate's half of the wire, as server/robot.js does it.
          if (msg.type === 'result') executor?.onResult(msg);
        },
        sendAudio() {},
      };
    },
    onLine: () => {},
    onLed: () => {},
    onIo: (/** @type {any} */ op) => io.run(op),
  });
  runtime.start();
  t.mock.timers.tick(1000);

  executor = new IoExecutor({ send: (msg) => link.onMessage(msg) }, { configured: false });
  const op = { op: 'pin.read', args: { pin: 5 }, timeoutMs: 500 };
  // Before the ack the bridge carries nothing.
  await assert.rejects(executor.io(op), /not configured/);

  link.onMessage({ type: 'configure', capabilities: [], channels: [], resources: [] });
  await new Promise((done) => setImmediate(done));
  const ack = sent.find((msg) => msg.type === 'configured');
  assert.deepEqual(ack, { type: 'configured', ok: true });
  // Robot.js flips the gate from the ack; the op is the same op as before.
  executor.configured = ack.ok;
  const pending = executor.io(op);
  await new Promise((done) => setImmediate(done));
  assert.equal(await pending, 1);
  assert.equal(sent.find((msg) => msg.type === 'result')?.ok, true);
  runtime.stop();
});
