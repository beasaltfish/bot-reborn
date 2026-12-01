// The workbench's fake i2c bus and adc input: the smallest model that lets a
// plugin body's command be carried out without a soldering iron.
//
// This is deliberately a table of fixtures, not a sensor simulator: a device
// answers with the bytes its `read` returns and remembers what its `write` was
// told. An address or input nobody declared is a refusal, never zeros — a
// reading invented by the bench would look like a real measurement in the
// model's answer.
//
// The register is passed by the caller (`i2cRead(address, reg, n)`) because an
// `i2c.read` op does not carry one: the register pointer is what the preceding
// `i2c.write` set, and the bench IO is the one that remembers it.

/** @typedef {{ read(reg: number, n: number): number[], write(reg: number, bytes: number[]): void }} I2cDevice */

/** The most one `i2c.read` may ask for, matching `core/io-program.js`. */
const MAX_BYTES = 64;

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isByte(value) {
  return Number.isInteger(value) && /** @type {number} */ (value) >= 0 && /** @type {number} */ (value) <= 255;
}

/** @param {unknown} value @param {string} what */
function byte(value, what) {
  if (!isByte(value)) throw new Error(`bad-args: ${what} must be a whole number 0..255`);
  return /** @type {number} */ (value);
}

/** @param {unknown} value @param {string} what */
function count(value, what) {
  if (!Number.isInteger(value) || /** @type {number} */ (value) < 1 || /** @type {number} */ (value) > MAX_BYTES) {
    throw new Error(`bad-args: ${what} must be a whole number 1..${MAX_BYTES}`);
  }
  return /** @type {number} */ (value);
}

/** @param {unknown} value @param {string} what */
function addressArg(value, what) {
  if (!Number.isInteger(value) || /** @type {number} */ (value) < 0 || /** @type {number} */ (value) > 0x7f) {
    throw new Error(`bad-args: ${what} must be a 7-bit address`);
  }
  return /** @type {number} */ (value);
}

/**
 * A bus endpoint as an op resolved it: the two pins and the address. An
 * address alone is accepted for an older fixture, and matches any pin pair.
 * @typedef {{ sda?: number, scl?: number, address?: number }} BusPoint
 */

/** @param {unknown} value @returns {BusPoint} */
function pointOf(value) {
  if (typeof value === 'number') return { address: addressArg(value, 'address') };
  if (typeof value === 'object' && value !== null) {
    const { sda, scl, address } = /** @type {Record<string, unknown>} */ (value);
    return {
      sda: Number.isInteger(sda) ? /** @type {number} */ (sda) : undefined,
      scl: Number.isInteger(scl) ? /** @type {number} */ (scl) : undefined,
      address: addressArg(address, 'address'),
    };
  }
  throw new Error('bad-args: address must be a 7-bit address');
}

/** @param {BusPoint} point @returns {string} */
function pointKey(point) {
  return `${point.sda ?? '*'}:${point.scl ?? '*'}:${point.address}`;
}

/**
 * @param {{
 *   devices?: Record<string, I2cDevice> | Array<{ sda?: number, scl?: number,
 *     address: number, device: I2cDevice }>,
 *   adc?: Record<string, number>,
 * }} [o] `devices` is keyed by `sda:scl:address` (an address alone is a
 *   wildcard for an older fixture), or given as a list of endpoints. `adc` is
 *   keyed by resource name or gpio, whichever the caller has.
 */
export function createBus({ devices = {}, adc = {} } = {}) {
  /** @type {Map<string, I2cDevice>} */
  const bus = new Map();
  if (Array.isArray(devices)) {
    for (const entry of devices) {
      if (!entry || typeof entry !== 'object') continue;
      const device = entry.device ?? entry;
      bus.set(pointKey({ sda: entry.sda, scl: entry.scl, address: entry.address }), device);
    }
  } else {
    for (const [key, device] of Object.entries(devices)) {
      const parts = String(key).split(':');
      if (parts.length === 3) {
        bus.set(`${parts[0]}:${parts[1]}:${addressArg(Number(parts[2]), 'address')}`, device);
      } else {
        bus.set(`*:*:${addressArg(Number(key), 'address')}`, device);
      }
    }
  }
  const inputs = new Map(Object.entries(adc));

  /** @param {unknown} at @returns {I2cDevice} */
  function deviceAt(at) {
    const point = pointOf(at);
    const device = bus.get(pointKey(point)) ?? bus.get(`*:*:${point.address}`);
    if (!device) throw new Error(`unavailable: no i2c device at address ${point.address}`);
    return /** @type {I2cDevice} */ (device);
  }

  /**
   * Read `n` bytes from `reg`. The answer must be exactly `n` whole bytes: a
   * short or malformed answer is a fault in the fixture, not data to decode.
   * @param {number | BusPoint} at
   * @param {number} reg
   * @param {number} n
   * @returns {number[]}
   */
  function i2cRead(at, reg, n) {
    const device = deviceAt(at);
    const register = byte(reg, 'register');
    const length = count(n, 'read count');
    const bytes = device.read(register, length);
    if (!Array.isArray(bytes) || bytes.length !== length || !bytes.every(isByte)) {
      throw new Error(`unavailable: i2c device at address ${pointOf(at).address} did not answer ${length} bytes`);
    }
    return bytes;
  }

  /**
   * Write [`reg`, ...bytes] to the device at `at`.
   * @param {number | BusPoint} at
   * @param {number[]} bytes
   */
  function i2cWrite(at, bytes) {
    const device = deviceAt(at);
    if (!Array.isArray(bytes) || bytes.length < 1 || bytes.length > MAX_BYTES || !bytes.every(isByte)) {
      throw new Error(`bad-args: write must be 1..${MAX_BYTES} whole numbers 0..255`);
    }
    device.write(bytes[0], bytes.slice(1));
  }

  /**
   * The millivolts an input holds. `source` may be the resource name or its
   * gpio; a resource object tries its name first, then its pin.
   * @param {string | number | { name?: unknown, gpio?: unknown }} source
   * @returns {number}
   */
  function adcRead(source) {
    /** @type {string[]} */
    const keys = [];
    if (typeof source === 'object' && source !== null) {
      if (source.name !== undefined) keys.push(String(source.name));
      if (source.gpio !== undefined) keys.push(String(source.gpio));
    } else {
      keys.push(String(source));
    }
    for (const key of keys) {
      const value = inputs.get(key);
      if (value !== undefined) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          throw new Error(`unavailable: adc input "${key}" is not a millivolt reading`);
        }
        return value;
      }
    }
    throw new Error(`unavailable: no adc input "${keys[0] ?? String(source)}" on this bench`);
  }

  return { i2cRead, i2cWrite, adcRead };
}
