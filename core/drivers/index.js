// The brain-side driver registry: the small, closed set of decoders that turn
// a device's raw read values into a value the model can use.
//
// A manifest names a driver on an i2c resource; the loader refuses a name that
// is not here (`core/plugin-manifest.js`), so a resource can never point at a
// decoder that does not exist. Nothing is registered at runtime: a new device
// is a new file and a line here.
//
// A driver's `decode` receives every read value of the program, in order —
// a BME280 is `[calibration, data]` — and returns whatever the model should
// read. It throws with a sentence when the bytes are not a sample it can
// interpret; the brain turns that into the tool result.

import * as bme280 from './bme280.js';

/** @typedef {{ decode(values: unknown[]): unknown,
 *   INPUT_READS?: readonly (readonly number[])[] }} Driver */

/** @type {Record<string, Driver>} */
export const DRIVERS = { bme280 };

/** The names a manifest may put on a resource, in registration order. @returns {string[]} */
export function driverNames() {
  return Object.keys(DRIVERS);
}

/**
 * The read-block lengths a driver can decode, as sequences. A program whose
 * reads are not one of these can never decode, so the loader refuses it before
 * the body is asked. `null` means this driver declares no contract yet.
 * @param {string} driver
 * @returns {readonly (readonly number[])[] | null}
 */
export function driverInputs(driver) {
  return Object.hasOwn(DRIVERS, driver) ? (DRIVERS[driver].INPUT_READS ?? null) : null;
}

/**
 * Decode one program's read values with the named driver.
 * @param {string} driver
 * @param {unknown[]} values
 * @returns {unknown}
 */
export function decode(driver, values) {
  if (!Object.hasOwn(DRIVERS, driver)) {
    throw new Error(`no driver named "${String(driver)}"; this brain knows: ${driverNames().join(', ')}`);
  }
  return DRIVERS[driver].decode(values);
}
