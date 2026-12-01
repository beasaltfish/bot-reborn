import test from 'node:test';
import assert from 'node:assert/strict';

import { DRIVERS, decode, driverNames } from '../core/drivers/index.js';
import { decode as decodeBme280 } from '../core/drivers/bme280.js';

/** @param {number[]} bytes @param {number} at @param {number} value little-endian */
function u16le(bytes, at, value) {
  bytes[at] = value & 0xff;
  bytes[at + 1] = (value >> 8) & 0xff;
}

/**
 * The datasheet's calibration example: T1/T2/T3 are the values its worked
 * temperature example uses; the pressure values are its worked pressure
 * example. These are the 26 bytes of registers 0x88..0xA1.
 */
function calibration() {
  const bytes = new Array(26).fill(0);
  u16le(bytes, 0, 27504); // dig_T1
  u16le(bytes, 2, 26435); // dig_T2
  u16le(bytes, 4, -1000); // dig_T3
  u16le(bytes, 6, 36477); // dig_P1
  u16le(bytes, 8, -10685); // dig_P2
  u16le(bytes, 10, 3024); // dig_P3
  u16le(bytes, 12, 2855); // dig_P4
  u16le(bytes, 14, 140); // dig_P5
  u16le(bytes, 16, -7); // dig_P6
  u16le(bytes, 18, 15500); // dig_P7
  u16le(bytes, 20, -14600); // dig_P8
  u16le(bytes, 22, 6000); // dig_P9
  bytes[25] = 75; // dig_H1
  return bytes;
}

/**
 * The humidity calibration, registers 0xE1..0xE7. It is a separate chip block,
 * not contiguous with 0x88..0xA1, so a program that wants humidity reads it in
 * its own burst. The values are the datasheet's example ones; H2 is
 * little-endian, the same as every other calibration pair.
 */
function humidityCalibration() {
  const bytes = new Array(7).fill(0);
  u16le(bytes, 0, 362); // dig_H2, LSB first
  bytes[2] = 0; // dig_H3
  bytes[3] = 313 >> 4; // dig_H4 msb
  bytes[4] = ((50 & 0x0f) << 4) | (313 & 0x0f); // H5 lsb | H4 lsb
  bytes[5] = 50 >> 4; // dig_H5 msb
  bytes[6] = 30; // dig_H6
  return bytes;
}

/**
 * The 0xF7..0xFE burst: pressure, temperature and humidity, 20-bit/16-bit
 * fields packed into eight bytes. Defaults are the datasheet's examples.
 * @param {{ pressure?: number, temperature?: number, humidity?: number }} [opts]
 */
function data({ pressure = 415148, temperature = 519888, humidity = 32768 } = {}) {
  return [
    (pressure >> 12) & 0xff,
    (pressure >> 4) & 0xff,
    (pressure & 0x0f) << 4,
    (temperature >> 12) & 0xff,
    (temperature >> 4) & 0xff,
    (temperature & 0x0f) << 4,
    (humidity >> 8) & 0xff,
    humidity & 0xff,
  ];
}

/** @param {number} value @param {number} places */
const round = (value, places) => Number(value.toFixed(places));

test('the datasheet temperature example decodes to 25.08 °C', () => {
  const reading = decodeBme280([calibration(), data()]);
  assert.equal(round(reading.temperatureC, 2), 25.08);
  // The pressure example in the same table is 100653 Pa = 1006.53 hPa.
  assert.equal(round(reading.pressureHpa, 2), 1006.53);
});

test('a temperature past the sensor’s specified range is clamped to it', () => {
  // Bosch's double form clamps to -40..85 °C; those are the sensor's limits,
  // not an invitation to report a calibration fault as weather.
  const hot = decodeBme280([calibration(), data({ temperature: 0xfffff })]);
  assert.equal(hot.temperatureC, 85);
  const cold = decodeBme280([calibration(), data({ temperature: 0 })]);
  assert.equal(cold.temperatureC, -40);
});

test('a 26-byte calibration carries no humidity block, so humidity is not claimed', () => {
  // The 0x88..0xA1 block ends at H1; H2..H6 live at 0xE1..0xE7. Reporting a
  // number without them would be a fabricated reading.
  const reading = decodeBme280([calibration(), data()]);
  assert.equal(reading.humidityPct, null);
  assert.deepEqual(Object.keys(reading).sort(), ['humidityPct', 'pressureHpa', 'temperatureC']);
});

test('a separate humidity calibration block decodes a percentage', () => {
  // The two calibration blocks are not contiguous on the chip: humidity is its
  // own 0xE1..0xE7 read, between the temperature/pressure read and the data.
  const reading = decodeBme280([calibration(), humidityCalibration(), data()]);
  assert.ok(typeof reading.humidityPct === 'number');
  assert.ok(Number.isFinite(reading.humidityPct));
  assert.ok(reading.humidityPct >= 0 && reading.humidityPct <= 100);
  // With the datasheet-shaped example (H2=362, adc_H=32768) the compensated
  // value is ~70.36 %. Reading H2 big-endian gives 0x6A01 = 27137, which
  // clamps to 100 — the symptom of the byte-order bug.
  assert.equal(round(reading.humidityPct, 2), 70.36);
  assert.notEqual(reading.humidityPct, 100, 'H2 is little-endian');
});

test('a reset or unmeasured sample is refused, not decoded as weather', () => {
  // 0x80000 is what the raw fields read after reset or when no measurement has
  // been enabled; it is not −40 °C and 300 hPa.
  assert.throws(
    () => decodeBme280([calibration(), data({ pressure: 0x80000, temperature: 0x80000 })]),
    /no measurement; enable measurement/,
  );
});

test('an unusable pressure calibration is refused, not clamped to 300 hPa', () => {
  const broken = calibration();
  u16le(broken, 6, 0); // dig_P1
  assert.throws(() => decodeBme280([broken, data()]), /pressure calibration is unusable/);
});

test('a calibration, humidity or data block of the wrong length is refused', () => {
  const wrongLength = /bme280 needs a 26-byte calibration, an optional 7-byte humidity calibration, and 8 data bytes/;
  assert.throws(() => decodeBme280([calibration().slice(1), data()]), wrongLength);
  assert.throws(() => decodeBme280([calibration(), data().slice(1)]), wrongLength);
  assert.throws(
    () => decodeBme280([calibration(), humidityCalibration().slice(1), data()]),
    wrongLength,
  );
});

test('a values list that is not [calibration, data] is refused with a sentence', () => {
  const shape = /bme280 needs calibration, an optional humidity calibration, and data/;
  assert.throws(() => decodeBme280([calibration()]), shape);
  assert.throws(() => decodeBme280([calibration(), humidityCalibration(), data(), []]), shape);
});

test('the registry decodes through the named driver and refuses an unknown name', () => {
  assert.ok(driverNames().includes('bme280'), 'bme280 is a registered driver name');
  assert.equal(typeof DRIVERS.bme280.decode, 'function');
  assert.deepEqual(decode('bme280', [calibration(), data()]), decodeBme280([calibration(), data()]));
  assert.throws(() => decode('sht31', [calibration(), data()]), /no driver named "sht31"/);
});
