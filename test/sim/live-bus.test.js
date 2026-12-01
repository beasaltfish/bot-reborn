import test from 'node:test';
import assert from 'node:assert/strict';

import { addPart, addWire, emptyBench } from '../../sim/bench.js';
import { createLiveBus } from '../../sim/live-bus.js';
import { createBenchIo } from '../../sim/bench-io.js';
import { expandCommand } from '../../core/io-program.js';
import { decode } from '../../core/drivers/index.js';

/** A powered BME280 wired to the pins the manifest resource names. */
function sensorBench() {
  let bench = { ...addPart(emptyBench(), 'bme280-i2c', { x: 0, z: 30 }).bench, usb: true };
  for (const [a, b] of [
    ['env:VIN', 'esp:3V3'],
    ['env:GND', 'esp:GND'],
    ['env:SDI', 'esp:GPIO8'],
    ['env:SCK', 'esp:GPIO9'],
  ]) bench = addWire(bench, a, b, 'yellow');
  return bench;
}

/** The documented BME280 program: 26 calibration, 7 humidity, 8 data. */
/** @type {import('../../core/io-program.js').Command} */
const COMMAND = {
  name: 'read_environment',
  timeoutMs: 500,
  returns: true,
  run: [
    { op: 'i2c.write', args: { target: 'env', write: [136] } },
    { op: 'i2c.read', args: { target: 'env', read: 26 } },
    { op: 'i2c.write', args: { target: 'env', write: [225] } },
    { op: 'i2c.read', args: { target: 'env', read: 7 } },
    { op: 'i2c.write', args: { target: 'env', write: [247] } },
    { op: 'i2c.read', args: { target: 'env', read: 8 } },
  ],
};

const ENV = { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 0x77, driver: 'bme280' };

/** @param {import('../../sim/bench.js').Bench} bench @param {any[]} resources */
function benchIo(bench, resources) {
  const bus = createLiveBus({ bench, resources });
  return createBenchIo({
    pins: {},
    resources: new Map(resources.map((resource) => [resource.name, resource])),
    i2cRead: (resource, reg, n) => bus.i2cRead(resource, reg, n),
    i2cWrite: (resource, bytes) => bus.i2cWrite(resource, bytes),
    adcRead: (gpio) => bus.adcRead(gpio),
  });
}

test('a placed BME280 on a declared i2c resource returns an engineering reading', async () => {
  const bench = sensorBench();
  const io = benchIo(bench, [ENV]);
  const { ops, drop, decode: driver } = expandCommand(COMMAND, {}, [ENV]);
  assert.equal(drop, undefined);
  assert.equal(driver, 'bme280');

  /** @type {unknown[]} */
  const values = [];
  for (const op of ops) {
    const value = await io.run(op);
    if (op.op === 'i2c.read') values.push(value);
  }
  const reading = /** @type {{ temperatureC: number, pressureHpa: number, humidityPct: number }} */ (
    decode('bme280', values)
  );
  assert.ok(reading.temperatureC > 20 && reading.temperatureC < 30, `temperature ${reading.temperatureC}`);
  assert.ok(reading.pressureHpa > 950 && reading.pressureHpa < 1050, `pressure ${reading.pressureHpa}`);
  assert.ok(reading.humidityPct >= 0 && reading.humidityPct <= 100, `humidity ${reading.humidityPct}`);
});

test('a placed but unpowered BME280 has no device', async () => {
  // The bus is wired, the board is on, but VIN and GND are not connected.
  let bench = { ...addPart(emptyBench(), 'bme280-i2c', { x: 0, z: 30 }).bench, usb: true };
  for (const [a, b] of [
    ['env:SDI', 'esp:GPIO8'],
    ['env:SCK', 'esp:GPIO9'],
  ]) bench = addWire(bench, a, b, 'yellow');
  const io = benchIo(bench, [ENV]);
  await assert.rejects(io.run({ op: 'i2c.write', args: { target: 'env', write: [136] } }), /unavailable/);
});

test('the documented 0x76 resource finds the breakout the bench seats', async () => {
  const bench = sensorBench();
  const at76 = { ...ENV, address: 0x76 };
  const io = benchIo(bench, [at76]);
  await io.run({ op: 'i2c.write', args: { target: 'env', write: [136] } });
  const bytes = /** @type {number[]} */ (await io.run({ op: 'i2c.read', args: { target: 'env', read: 26 } }));
  assert.equal(bytes.length, 26);
});

test('a declared adc input answers its constant millivolts', async () => {
  const light = { kind: 'adc', name: 'light', gpio: 34 };
  const io = benchIo(emptyBench(), [light]);
  assert.equal(await io.run({ op: 'adc.read', args: { target: 'light' } }), 1500);
});

test('an undeclared target or an absent device still refuses', async () => {
  const bench = sensorBench();
  const declared = benchIo(bench, [ENV]);
  await assert.rejects(declared.run({ op: 'i2c.read', args: { target: 'ghost', read: 1 } }), /unavailable/);

  // The same resource, with no placed sensor: the bus has no device to answer.
  const empty = benchIo(emptyBench(), [ENV]);
  await assert.rejects(empty.run({ op: 'i2c.write', args: { target: 'env', write: [136] } }), /unavailable/);
});

test('a sensor wired to different pins is not the device the resource names', async () => {
  let bench = { ...addPart(emptyBench(), 'bme280-i2c', { x: 0, z: 30 }).bench, usb: true };
  for (const [a, b] of [
    ['env:VIN', 'esp:3V3'],
    ['env:GND', 'esp:GND'],
    ['env:SDI', 'esp:GPIO10'],
    ['env:SCK', 'esp:GPIO11'],
  ]) bench = addWire(bench, a, b, 'yellow');
  const io = benchIo(bench, [ENV]);
  await assert.rejects(io.run({ op: 'i2c.write', args: { target: 'env', write: [136] } }), /unavailable/);
});
