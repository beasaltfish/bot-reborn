// BME280 register bytes -> engineering values.
//
// The brain reads a device as raw bytes; this file is the one place that says
// what a BME280's bytes mean. It is pure: no bus, no clock, no state, so the
// simulator can feed it the same bytes the bridge would.
//
// The arithmetic is the Bosch datasheet's compensation, written in the double
// form of the official driver (BST-BME280-DS002 §4.2.3 and §8.1): the integer
// form relies on 32-bit overflow that JavaScript does not have, so the double
// form is the one that reproduces the sensor's own numbers here.
//
// Input is the program's reads, in order:
// - `[calibration, data]`: registers 0x88..0xA1 (26 bytes: T1..T3, P1..P9, H1)
//   and the 0xF7..0xFE burst (8 bytes: pressure, temperature, humidity). The
//   temperature and pressure compensation works; the humidity block is absent,
//   so humidity is reported as null rather than invented.
// - `[calibration, humidityCalibration, data]`: the same two reads with the
//   humidity calibration 0xE1..0xE7 (7 bytes) between them. The two calibration
//   blocks are not contiguous on the chip, so a program that wants humidity
//   makes three reads: 0x88 for 26 bytes, 0xE1 for 7, and 0xF7 for 8.
//
// Every calibration field is little-endian, the humidity block included: the
// register pair's first byte is the LSB.

const TEMP_PRESS_BYTES = 26;
const HUMIDITY_BYTES = 7;
const DATA_BYTES = 8;

/**
 * The read-block sequences this driver can decode. `core/io-program.js` reads
 * this contract at load: a program whose reads are not one of these can never
 * produce a reading, so it is refused before the body is asked.
 */
export const INPUT_READS = /** @type {const} */ ([[TEMP_PRESS_BYTES, DATA_BYTES], [TEMP_PRESS_BYTES, HUMIDITY_BYTES, DATA_BYTES]]);

/** @typedef {{ temperatureC: number, pressureHpa: number, humidityPct: number | null }} Reading */

/**
 * A read answers with whole bytes. An answer of any other shape is not a
 * BME280 sample, and guessing at it would hide a carrier fault.
 * @param {unknown} value
 * @returns {value is number[]}
 */
function isByteList(value) {
  return Array.isArray(value)
    && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255);
}

/** @param {number[]} bytes @param {number} at */
function u16(bytes, at) {
  return bytes[at] | (bytes[at + 1] << 8);
}

/** @param {number[]} bytes @param {number} at */
function s16(bytes, at) {
  const value = u16(bytes, at);
  return value >= 0x8000 ? value - 0x10000 : value;
}

/** @param {number} byte */
function s8(byte) {
  return byte >= 0x80 ? byte - 0x100 : byte;
}

/** @param {number} value @param {number} low @param {number} high */
function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

/** @param {number} value @param {number} places */
function round(value, places) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * The blocks a program read, or null when the values are not that list.
 * @param {unknown[]} values
 * @returns {{ calibration: number[], humidityCalibration: number[] | null, data: number[] } | null}
 */
function blocksOf(values) {
  if (values.length === 2) {
    const [calibration, data] = values;
    if (!isByteList(calibration) || calibration.length !== TEMP_PRESS_BYTES) return null;
    if (!isByteList(data) || data.length !== DATA_BYTES) return null;
    return { calibration, humidityCalibration: null, data };
  }
  if (values.length === 3) {
    const [calibration, humidityCalibration, data] = values;
    if (!isByteList(calibration) || calibration.length !== TEMP_PRESS_BYTES) return null;
    if (!isByteList(humidityCalibration) || humidityCalibration.length !== HUMIDITY_BYTES) return null;
    if (!isByteList(data) || data.length !== DATA_BYTES) return null;
    return { calibration, humidityCalibration, data };
  }
  return null;
}

/**
 * Decode one BME280 sample.
 *
 * Wrong lengths are refused with a sentence rather than a partial reading: a
 * shorter calibration block is a different device or a truncated read, and the
 * numbers it would produce are worse than an error the model can repeat.
 * @param {unknown[]} values
 * @returns {Reading}
 */
export function decode(values) {
  if (!Array.isArray(values) || (values.length !== 2 && values.length !== 3)) {
    throw new Error('bme280 needs calibration, an optional humidity calibration, and data');
  }
  const blocks = blocksOf(values);
  if (!blocks) {
    throw new Error('bme280 needs a 26-byte calibration, an optional 7-byte humidity calibration, and 8 data bytes');
  }
  const { calibration, humidityCalibration, data } = blocks;

  const t1 = u16(calibration, 0);
  const t2 = s16(calibration, 2);
  const t3 = s16(calibration, 4);
  const p1 = u16(calibration, 6);
  const p2 = s16(calibration, 8);
  const p3 = s16(calibration, 10);
  const p4 = s16(calibration, 12);
  const p5 = s16(calibration, 14);
  const p6 = s16(calibration, 16);
  const p7 = s16(calibration, 18);
  const p8 = s16(calibration, 20);
  const p9 = s16(calibration, 22);
  const h1 = calibration[25];

  // A reset or unmeasured chip reports 0x80000 in the raw fields. Decoding it
  // used to produce a plausible-looking −40 °C/300 hPa reading; it is not a
  // sample, and the caller is told to enable a measurement.
  if (p1 === 0) {
    throw new Error('bme280 pressure calibration is unusable (dig_P1 is 0)');
  }

  const adcP = (data[0] << 12) | (data[1] << 4) | (data[2] >> 4);
  const adcT = (data[3] << 12) | (data[4] << 4) | (data[5] >> 4);
  const adcH = (data[6] << 8) | data[7];
  if (adcP === 0x80000 || adcT === 0x80000) {
    throw new Error('bme280 reported no measurement; enable measurement and wait for it to complete');
  }

  // Temperature. t_fine is the shared intermediate the other two use.
  const tVar1 = (adcT / 16384 - t1 / 1024) * t2;
  const tVar2 = ((adcT / 131072 - t1 / 8192) ** 2) * t3;
  const tFine = tVar1 + tVar2;
  // Bosch clamps the double form to the sensor's specified range; a temperature
  // past it is a calibration fault, not an outdoor reading.
  const temperatureC = round(clamp((tVar1 + tVar2) / 5120, -40, 85), 2);

  // Pressure, in Pa; out of the datasheet's own compensated range the bound is
  // the sensor's, not a guess at a reading.
  let pVar1 = tFine / 2 - 64000;
  let pVar2 = (pVar1 * pVar1 * p6) / 32768;
  pVar2 = pVar2 + pVar1 * p5 * 2;
  pVar2 = pVar2 / 4 + p4 * 65536;
  const pVar3 = (p3 * pVar1 * pVar1) / 524288;
  pVar1 = (pVar3 + p2 * pVar1) / 524288;
  pVar1 = (1 + pVar1 / 32768) * p1;

  if (!(pVar1 > 0)) {
    throw new Error('bme280 pressure calibration is unusable');
  }
  let pressurePa = 0;
  let p = 1048576 - adcP;
  p = ((p - pVar2 / 4096) * 6250) / pVar1;
  const p9Term = (p9 * p * p) / 2147483648;
  const p8Term = (p * p8) / 32768;
  p += (p9Term + p8Term + p7) / 16;
  pressurePa = clamp(p, 30000, 110000);
  const pressureHpa = round(pressurePa / 100, 2);

  // Humidity needs H2..H6 from the separate 0xE1..0xE7 block; a two-read
  // program did not ask for it, and the sensor has not told us how to
  // compensate humidity without it.
  let humidityPct = null;
  if (humidityCalibration) {
    // H2 is little-endian like T1..P9: 0xE1 is the LSB, 0xE2 the MSB.
    const h2 = s16(humidityCalibration, 0);
    const h3 = humidityCalibration[2];
    const h4 = s8(humidityCalibration[3]) * 16 + (humidityCalibration[4] & 0x0f);
    const h5 = s8(humidityCalibration[5]) * 16 + (humidityCalibration[4] >> 4);
    const h6 = s8(humidityCalibration[6]);

    const hVar1 = tFine - 76800;
    const hVar2 = h4 * 64 + (h5 / 16384) * hVar1;
    const hVar3 = adcH - hVar2;
    const hVar4 = h2 / 65536;
    const hVar5 = 1 + (h3 / 67108864) * hVar1;
    const hVar6 = 1 + (h6 / 67108864) * hVar1 * hVar5;
    const hRaw = hVar3 * hVar4 * (hVar5 * hVar6);
    humidityPct = round(clamp(hRaw * (1 - (h1 * hRaw) / 524288), 0, 100), 2);
  }

  return { temperatureC, pressureHpa, humidityPct };
}
