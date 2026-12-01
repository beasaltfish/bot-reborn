// What a `device.write` may carry, per driver. The IO vocabulary describes pins
// and levels; a strip frame or a motor command is the driver's own language, so
// it needs its own contract. This table is that contract, and the only copy of
// it: the loader refuses a command here, the simulator asks the same question
// before it stores anything.
//
// Every validator answers a phrase (the module's usual form) or `null`. A
// phrase names the driver and the thing it wanted, because the caller already
// knows which command it is checking and only needs to know why it cannot run.
// Nothing is clamped or rounded: a frame of 61 pixels or a speed of 1.1 is a
// value the author did not mean, not a value to bend into one they did.
//
// A driver absent here has no write contract at all, and a write through it is
// refused rather than guessed — a sample-only device has no output to write.

/** @typedef {(payload: Record<string, unknown>) => string | null} WriteContract */

/**
 * The most pixels one frame may name; the bench models a strip this long, so
 * `DEVICES['ws2812-strip'].properties.pixels.max` in `sim/devices/catalog.js`
 * must agree — a simulator test holds the two together (this module cannot
 * import the bench catalogue without turning the loader inside out).
 */
export const MAX_PIXELS = 60;

/** Whether a value is one `[r, g, b]` triple. @param {unknown} pixel */
function isRgb(pixel) {
  return Array.isArray(pixel) && pixel.length === 3
    && pixel.every((channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255);
}

/** @type {WriteContract} */
function ws2812(payload) {
  const { pixels } = payload;
  if (!Array.isArray(pixels) || pixels.length < 1 || pixels.length > MAX_PIXELS) {
    return `ws2812 needs pixels of 1..${MAX_PIXELS} [r, g, b] triples`;
  }
  if (!pixels.every(isRgb)) return 'ws2812 pixels must be whole numbers 0..255';
  return null;
}

/** The four things a TB6612 bridge can be told to do to its motor. */
const DIRECTIONS = new Set(['forward', 'reverse', 'coast', 'brake']);

/** The load a motor is driving, when the command says: an idle shaft is not a
 * stalled one, and the bench draws a different current for each. */
const LOADS = new Set(['idle', 'load', 'stall']);

/** @type {WriteContract} */
function tb6612fng(payload) {
  const { direction, speed, load } = payload;
  if (typeof direction !== 'string' || !DIRECTIONS.has(direction)) {
    return 'tb6612fng needs a direction of forward, reverse, coast or brake';
  }
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0 || speed > 1) {
    return 'tb6612fng speed must be a finite number 0..1';
  }
  if (load !== undefined && (typeof load !== 'string' || !LOADS.has(load))) {
    return 'tb6612fng load must be idle, load or stall';
  }
  return null;
}

/**
 * The drivers that can be written to. The names are the manifest's driver names
 * (`DEVICE_DRIVERS` in `core/plugin-manifest.js`); a test holds the two tables
 * together, because a driver here that the manifest cannot name is a contract
 * nobody can reach.
 * @type {Record<string, WriteContract>}
 */
export const DEVICE_WRITES = { ws2812, tb6612fng };

/**
 * Whether one driver accepts one payload, as a phrase for the loader or `null`.
 * A driver with no entry is refused: silence here would mean any payload for
 * any device, which is the gap this table exists to close.
 * @param {string} driver
 * @param {Record<string, unknown>} payload
 * @returns {string | null}
 */
export function deviceWriteProblem(driver, payload) {
  const contract = Object.hasOwn(DEVICE_WRITES, driver) ? DEVICE_WRITES[driver] : undefined;
  if (!contract) return `driver "${driver}" has no device.write contract`;
  // The validators above destructure an object; a call that reached them with a
  // list or a string would read every field as `undefined` and look empty rather
  // than wrong.
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return 'device.write needs a payload object';
  }
  return contract(payload);
}
