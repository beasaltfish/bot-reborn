import test from 'node:test';
import assert from 'node:assert/strict';

import { createBus } from '../../sim/bus.js';

/** A register file that records every write, so a test can see the bus work. */
/** @param {Record<number, number>} [registers] */
function device(registers = {}) {
  return {
    /** @type {{ reg: number, bytes: number[] }[]} */
    writes: [],
    /** @param {number} reg @param {number} n */
    read(reg, n) {
      return Array.from({ length: n }, (_, offset) => registers[reg + offset] ?? 0);
    },
    /** @param {number} reg @param {number[]} bytes */
    write(reg, bytes) {
      this.writes.push({ reg, bytes });
    },
  };
}

test('a read returns the bytes the device put at that register', () => {
  const env = device({ 0xd0: 0x60, 0xd1: 0x01 });
  const bus = createBus({ devices: { 0x76: env } });
  assert.deepEqual(bus.i2cRead(0x76, 0xd0, 2), [0x60, 0x01]);
  assert.deepEqual(bus.i2cRead(0x76, 0xd1, 1), [0x01]);
});

test('a write hands the register and the bytes after it to the device', () => {
  const env = device();
  const bus = createBus({ devices: { 0x76: env } });
  bus.i2cWrite(0x76, [0x24, 0xe7]);
  assert.deepEqual(env.writes, [{ reg: 0x24, bytes: [0xe7] }]);
});

test('two buses at one address are different devices', () => {
  const first = device({ 0x10: 0x11 });
  const second = device({ 0x10: 0x22 });
  const bus = createBus({
    devices: [
      { sda: 8, scl: 9, address: 0x76, device: first },
      { sda: 10, scl: 11, address: 0x76, device: second },
    ],
  });
  assert.deepEqual(bus.i2cRead({ sda: 8, scl: 9, address: 0x76 }, 0x10, 1), [0x11]);
  assert.deepEqual(bus.i2cRead({ sda: 10, scl: 11, address: 0x76 }, 0x10, 1), [0x22]);
  // An endpoint no device declares is still a refusal.
  assert.throws(() => bus.i2cRead({ sda: 12, scl: 13, address: 0x76 }, 0, 1), /unavailable/);
});

test('an address with no device refuses, it does not answer zeros', () => {
  const bus = createBus({ devices: { 0x76: device() } });
  assert.throws(() => bus.i2cRead(0x77, 0, 1), /unavailable/);
  assert.throws(() => bus.i2cWrite(0x77, [0x00]), /unavailable/);
});

test('an adc input is read by resource name or by gpio', () => {
  const bus = createBus({ adc: { light: 1500, '3': 725 } });
  assert.equal(bus.adcRead('light'), 1500);
  assert.equal(bus.adcRead(3), 725);
  assert.equal(bus.adcRead({ name: 'light', gpio: 3 }), 1500);
});

test('an adc input nobody declared refuses', () => {
  const bus = createBus({ adc: { light: 1500 } });
  assert.throws(() => bus.adcRead(4), /unavailable/);
  assert.throws(() => bus.adcRead('dark'), /unavailable/);
});

test('an adc source that is not millivolts is refused', () => {
  const bus = createBus({ adc: { light: -5, dark: NaN } });
  assert.throws(() => bus.adcRead('light'), /unavailable/);
  assert.throws(() => bus.adcRead('dark'), /unavailable/);
});

test('a malformed address, register, count or byte list is refused', () => {
  const bus = createBus({ devices: { 0x76: device() } });
  assert.throws(() => bus.i2cRead(0x76, -1, 1), /bad-args/);
  assert.throws(() => bus.i2cRead(0x76, 0, 0), /bad-args/);
  assert.throws(() => bus.i2cRead(0x76, 0, 65), /bad-args/);
  assert.throws(() => bus.i2cWrite(0x76, []), /bad-args/);
  assert.throws(() => bus.i2cWrite(0x76, [0x00, 256]), /bad-args/);
  assert.throws(() => bus.i2cWrite(0x76, [0x00, 1.5]), /bad-args/);
});

test('a device that answers something other than n whole bytes is refused', () => {
  const bus = createBus({
    devices: {
      0x50: { read: () => [999], write() {} },
      0x51: { read: () => [1], write() {} },
      0x52: { read: () => /** @type {any} */ ('nope'), write() {} },
    },
  });
  assert.throws(() => bus.i2cRead(0x50, 0, 1), /unavailable/);
  assert.throws(() => bus.i2cRead(0x51, 0, 2), /unavailable/);
  assert.throws(() => bus.i2cRead(0x52, 0, 1), /unavailable/);
});
