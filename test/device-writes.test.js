// A `device.write` payload is the one part of a command the IO vocabulary
// cannot describe with pins and levels: what a strip or a motor driver accepts
// is the driver's own business. This table is that business, in one place, so
// the loader and the simulator refuse the same payload for the same reason.

import test from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_WRITES, deviceWriteProblem } from '../core/device-writes.js';
import { DEVICE_DRIVERS } from '../core/plugin-manifest.js';

/** @param {unknown} pixels */
const strip = (pixels) => deviceWriteProblem('ws2812', { pixels });
/** @param {Record<string, unknown>} payload */
const motor = (payload) => deviceWriteProblem('tb6612fng', payload);

test('the two write drivers have a contract, and every name is a known driver', () => {
  assert.deepEqual(Object.keys(DEVICE_WRITES).sort(), ['tb6612fng', 'ws2812']);
  for (const driver of Object.keys(DEVICE_WRITES)) {
    assert.ok(
      DEVICE_DRIVERS.includes(/** @type {(typeof DEVICE_DRIVERS)[number]} */ (driver)),
      `${driver} is not in DEVICE_DRIVERS`,
    );
  }
  for (const driver of Object.keys(DEVICE_WRITES)) {
    assert.equal(typeof DEVICE_WRITES[/** @type {keyof typeof DEVICE_WRITES} */ (driver)], 'function');
  }
});

test('a strip write is 1..60 whole-number RGB triples', () => {
  assert.equal(strip([[0, 0, 0]]), null);
  assert.equal(strip([[0, 160, 40], [255, 255, 255]]), null);
  assert.equal(strip(Array.from({ length: 60 }, () => [1, 2, 3])), null);
});

test('a malformed strip frame is refused, never clamped', () => {
  const refuse = (/** @type {unknown} */ pixels, /** @type {RegExp} */ pattern) => {
    const problem = strip(pixels);
    assert.ok(problem, JSON.stringify(pixels));
    assert.match(problem, pattern, JSON.stringify(pixels));
  };
  refuse(undefined, /pixels of 1\.\.60/);
  refuse([], /pixels of 1\.\.60/);
  refuse('red', /pixels of 1\.\.60/);
  refuse({ 0: [0, 0, 0] }, /pixels of 1\.\.60/);
  refuse(Array.from({ length: 61 }, () => [0, 0, 0]), /pixels of 1\.\.60/);
  refuse([[1, 2]], /whole numbers 0\.\.255/);
  refuse([[1, 2, 3, 4]], /whole numbers 0\.\.255/);
  refuse([256, 0, 0], /whole numbers 0\.\.255/);
  refuse([[0, -1, 0]], /whole numbers 0\.\.255/);
  refuse([[0, 1.5, 0]], /whole numbers 0\.\.255/);
  refuse([['0', '1', '0']], /whole numbers 0\.\.255/);
});

test('a motor write names a direction and a speed', () => {
  for (const direction of ['forward', 'reverse', 'coast', 'brake']) {
    assert.equal(motor({ direction, speed: 0.6 }), null, direction);
  }
  assert.equal(motor({ direction: 'forward', speed: 0 }), null);
  assert.equal(motor({ direction: 'forward', speed: 1 }), null);
  for (const load of ['idle', 'load', 'stall']) {
    assert.equal(motor({ direction: 'forward', speed: 0.5, load }), null, load);
  }
  // `load` is optional: a driver with no load model still takes a write.
  assert.equal(motor({ direction: 'coast', speed: 0 }), null);
});

test('a malformed motor write is refused by name', () => {
  assert.match(motor({ speed: 0.5 }) ?? '', /direction of forward, reverse, coast or brake/);
  assert.match(motor({ direction: 'sideways', speed: 0.5 }) ?? '', /direction/);
  assert.match(motor({ direction: 'forward' }) ?? '', /speed/);
  assert.match(motor({ direction: 'forward', speed: 1.1 }) ?? '', /speed must be a finite number 0\.\.1/);
  assert.match(motor({ direction: 'forward', speed: -0.1 }) ?? '', /speed must be a finite number 0\.\.1/);
  assert.match(motor({ direction: 'forward', speed: '0.5' }) ?? '', /speed must be a finite number 0\.\.1/);
  assert.match(motor({ direction: 'forward', speed: Number.NaN }) ?? '', /speed must be a finite number 0\.\.1/);
  assert.match(motor({ direction: 'forward', speed: Number.POSITIVE_INFINITY }) ?? '', /speed/);
  assert.match(motor({ direction: 'forward', speed: 0.5, load: 'heavy' }) ?? '', /load must be idle, load or stall/);
});

test('a driver without a write contract is refused, not guessed', () => {
  assert.match(deviceWriteProblem('bme280', {}) ?? '', /driver "bme280" has no device\.write contract/);
  assert.match(deviceWriteProblem('nope', {}) ?? '', /has no device\.write contract/);
  // A name from the prototype chain is not a contract.
  assert.match(deviceWriteProblem('toString', {}) ?? '', /has no device\.write contract/);
});

test('a payload that is not an object is refused before any driver sees it', () => {
  for (const payload of [null, undefined, [], 'pixels', 7]) {
    assert.match(
      deviceWriteProblem('ws2812', /** @type {any} */ (payload)) ?? '',
      /device\.write needs a payload object/,
      String(payload),
    );
  }
});
