// The bench's end of `cmd`: one IO primitive in, one raw answer out (body
// plugins design §8). Pure-ish on purpose: the pin map is a plain object and
// the only things that touch the workbench are the two callbacks, so the
// mapping from an op to a level can be tested without a DOM.
//
// Every write remembers the pin and the `safe` that came with it. Disconnect
// restores all of them — a body that goes away must not leave a pin driven.
// A read is not a level to hold: there is nothing to restore, so disconnect
// leaves the bus and its answers exactly as they were.
//
// `pwm` is in the closed vocabulary but has no simulator model yet; it answers
// `unavailable` instead of guessing, because a spoken `ok:true` for a pulse
// nothing sees is a lie. `i2c.*` and `adc.read` resolve the resource named by
// the op's `target` — the address and the pin live on the resource, never on
// the wire — and then ask the bench's bus for the answer. A resource the body
// did not declare, or an address the bench has no device for, is refused just
// as loudly.

/** @typedef {{ op: string, args?: Record<string, unknown>, safe?: number, timeoutMs?: number }} IoOp */
/** @typedef {{ name: string, kind?: string, address?: number, sda?: number, scl?: number, gpio?: number, direction?: string, safe?: number }} Resource */

/**
 * @typedef {{
 *   pins?: Record<string, number>,
 *   resources?: Map<string, Resource> | Record<string, Resource>,
 *   writePin?: (pin: number, level: 0 | 1) => void,
 *   readPin?: (pin: number) => unknown,
 *   sampleDevice?: (device: string) => unknown,
 *   measureDevice?: (device: string) => void,
 *   writeDevice?: (device: string, payload: Record<string, unknown>) => void,
 *   i2cRead?: (resource: Resource, reg: number, n: number) => number[],
 *   i2cWrite?: (resource: Resource, bytes: number[]) => void,
 *   adcRead?: (gpio: number) => number,
 * }} BenchIoHooks
 */

/** @param {number} value @param {string} what */
function integerArg(value, what) {
  if (!Number.isInteger(value) || /** @type {number} */ (value) < 0) {
    throw new Error(`bad-args: ${what} must be a non-negative integer`);
  }
  return /** @type {number} */ (value);
}

/** @param {number} value @param {string} what @param {number} high */
function bounded(value, what, high) {
  if (!Number.isInteger(value) || /** @type {number} */ (value) < 0 || /** @type {number} */ (value) > high) {
    throw new Error(`bad-args: ${what} must be a whole number 0..${high}`);
  }
  return /** @type {number} */ (value);
}

/** @param {BenchIoHooks} hooks @param {unknown} name @returns {Resource | undefined} */
function resourceNamed(hooks, name) {
  if (typeof name !== 'string' || name === '') return undefined;
  const table = hooks.resources;
  if (!table) return undefined;
  if (table instanceof Map) return table.get(name);
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/**
 * The table's gpio resource for a pin number, or undefined when the bench has
 * no table (the local behavior path reads raw pins). A table, even an empty
 * one, is the bridge's permission slip: a pin it does not declare is refused
 * before the pin moves.
 * @param {BenchIoHooks} hooks @param {number} pin @param {boolean} write
 * @returns {Resource | undefined}
 */
function pinResource(hooks, pin, write) {
  const table = hooks.resources;
  if (!table) return undefined;
  const entries = table instanceof Map ? table.values() : Object.values(table);
  for (const resource of entries) {
    if (!resource || resource.kind !== 'gpio' || resource.gpio !== pin) continue;
    if (write && resource.direction !== 'output') {
      throw new Error(`unavailable: pin ${pin} is not a gpio output`);
    }
    if (!write && resource.direction !== 'input') {
      throw new Error(`unavailable: pin ${pin} is not a gpio input`);
    }
    return resource;
  }
  throw new Error(`unavailable: pin ${pin} is not declared`);
}

/** The same bus endpoint the fixture bus keys its devices by. */
/** @param {Resource} resource @returns {string} */
function busKey(resource) {
  const sda = Number.isInteger(resource.sda) ? String(resource.sda) : '*';
  const scl = Number.isInteger(resource.scl) ? String(resource.scl) : '*';
  return `${sda}:${scl}:${String(resource.address)}`;
}

/**
 * One i2c op's target, as the resource that declares its bus and address. The
 * address is the resource's, never the op's: an `address` on the op is ignored
 * here (`core/io-program.js` refuses such an op at the loader; this is the last
 * line for one sent by hand).
 * @param {BenchIoHooks} hooks @param {unknown} target @param {string} op
 * @returns {Resource}
 */
function i2cResource(hooks, target, op) {
  const resource = resourceNamed(hooks, target);
  if (!resource) throw new Error(`unavailable: ${op} target "${String(target)}" is not declared`);
  if (resource.kind !== 'i2c') {
    throw new Error(`unavailable: resource "${resource.name}" is not an i2c device`);
  }
  if (!Number.isInteger(resource.address)) {
    throw new Error(`unavailable: resource "${resource.name}" declares no i2c address`);
  }
  bounded(/** @type {number} */ (resource.address), `resource "${resource.name}" address`, 0x7f);
  return resource;
}

/** @param {unknown} bytes @param {string} what */
function byteList(bytes, what) {
  if (!Array.isArray(bytes) || bytes.length < 1 || bytes.length > 64) {
    throw new Error(`bad-args: ${what} must be 1..64 whole numbers 0..255`);
  }
  return bytes.map((value) => bounded(/** @type {number} */ (value), what, 255));
}

/**
 * @param {BenchIoHooks} [hooks] `pins` is the pure form: a pin level map in and
 *   out. A live bench passes the callbacks instead.
 * @returns {((op: IoOp) => Promise<unknown>) & {
 *   run(op: IoOp): Promise<unknown>,
 *   level(pin: number): 0 | 1,
 *   disconnect(): Promise<void>,
 * }}
 */
export function createBenchIo(hooks = {}) {
  const pins = hooks.pins ?? {};
  /** The level this adapter last put on a pin. */
  /** @type {Map<number, 0 | 1>} */
  const levels = new Map();
  for (const [key, value] of Object.entries(pins)) {
    if (Number.isInteger(Number(key))) levels.set(Number(key), Number(value) ? 1 : 0);
  }
  /** Every pin a write touched, with the value it must return to. */
  /** @type {Map<number, 0 | 1>} */
  const written = new Map();
  /**
   * The register each address was last told to read from. The register lives
   * on the bus, not on the `i2c.read` op, so a read with none is a read of a
   * device nobody addressed and is refused rather than guessed at. This map
   * lives as long as this bench IO: a plug-in or a reboot builds a new one, so
   * a stale register never survives into the next body. It is keyed by the
   * whole bus endpoint, not the address: 0x76 on one pair of pins is a
   * different device from 0x76 on another.
   * @type {Map<string, number>}
   */
  const registers = new Map();

  /** @param {number} pin @param {0 | 1} level */
  function writePin(pin, level) {
    levels.set(pin, level);
    if (hooks.writePin) hooks.writePin(pin, level);
    else pins[pin] = level;
  }

  /** @param {number} pin @returns {unknown} */
  function readPin(pin) {
    if (hooks.readPin) return hooks.readPin(pin);
    return levels.get(pin) ?? pins[pin] ?? 0;
  }

  /** @param {unknown} raw @returns {0 | 1} */
  function bit(raw) {
    return raw === 1 || raw === true || String(raw).toUpperCase() === 'HIGH' ? 1 : 0;
  }

  /**
   * A write without a `safe` cannot be undone on disconnect, so it is refused
   * before the pin moves at all (design §6: every write carries one). A `safe`
   * that is not 0 or 1 is refused too, not rounded to a level: `2` used to drive
   * the pin to 1 on disconnect. The loader and `commandProblem` refuse it
   * first; this is the last line, for an op sent by hand.
   * @param {number} pin @param {0 | 1} level @param {number | undefined} safe
   */
  function remember(pin, level, safe) {
    if (typeof safe !== 'number' || !Number.isFinite(safe)) {
      throw new Error('bad-args: a write needs a safe value');
    }
    if (safe !== 0 && safe !== 1) throw new Error('bad-args: safe must be 0 or 1');
    if (!written.has(pin)) written.set(pin, /** @type {0 | 1} */ (safe));
    writePin(pin, level);
  }

  /** @param {IoOp} op */
  async function run(op) {
    switch (op?.op) {
      case 'pin.write': {
        const args = op.args ?? {};
        const pin = integerArg(Number(args.pin), 'pin');
        const level = args.level;
        if (level !== 0 && level !== 1) throw new Error('bad-args: level must be 0 or 1');
        const declared = pinResource(hooks, pin, true);
        if (declared && op.safe !== declared.safe) {
          throw new Error('bad-args: safe does not match the declared output');
        }
        remember(pin, level, op.safe);
        return level;
      }
      case 'pin.read': {
        const pin = integerArg(Number(op.args?.pin), 'pin');
        pinResource(hooks, pin, false);
        return bit(readPin(pin));
      }
      case 'device.sample': {
        const device = op.args?.device;
        if (typeof device !== 'string' || device === '') {
          throw new Error('bad-args: device must be a name');
        }
        if (!hooks.sampleDevice) throw new Error('unavailable: no device model on this bench');
        return hooks.sampleDevice(device);
      }
      case 'device.measure': {
        const device = op.args?.device;
        if (typeof device !== 'string' || device === '') {
          throw new Error('bad-args: device must be a name');
        }
        if (!hooks.measureDevice) throw new Error('unavailable: no device model on this bench');
        hooks.measureDevice(device);
        return null;
      }
      case 'device.write': {
        const device = op.args?.device;
        if (typeof device !== 'string' || device === '') {
          throw new Error('bad-args: device must be a name');
        }
        if (!hooks.writeDevice) throw new Error('unavailable: no device model on this bench');
        const { device: _device, ...payload } = op.args ?? {};
        hooks.writeDevice(device, /** @type {Record<string, unknown>} */ (payload));
        return null;
      }
      case 'i2c.write': {
        const args = op.args ?? {};
        const resource = i2cResource(hooks, args.target, op.op);
        const bytes = byteList(args.write, 'write');
        if (!hooks.i2cWrite) throw new Error('unavailable: no i2c bus on this bench');
        hooks.i2cWrite(resource, bytes);
        // The first byte is the register the next read starts from.
        registers.set(busKey(resource), bytes[0]);
        return null;
      }
      case 'i2c.read': {
        const args = op.args ?? {};
        const resource = i2cResource(hooks, args.target, op.op);
        const n = args.read;
        if (!Number.isInteger(n) || /** @type {number} */ (n) < 1 || /** @type {number} */ (n) > 64) {
          throw new Error('bad-args: read must be a whole number 1..64');
        }
        const reg = registers.get(busKey(resource));
        if (reg === undefined) {
          throw new Error(`unavailable: address ${resource.address} has no register to read from`);
        }
        if (!hooks.i2cRead) throw new Error('unavailable: no i2c bus on this bench');
        const answer = await hooks.i2cRead(resource, reg, /** @type {number} */ (n));
        if (!Array.isArray(answer) || answer.length !== n
          || !answer.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
          throw new Error(`unavailable: i2c device at address ${resource.address} did not answer ${n} bytes`);
        }
        return answer;
      }
      case 'adc.read': {
        const resource = resourceNamed(hooks, op.args?.target);
        if (!resource) {
          throw new Error(`unavailable: adc.read target "${String(op.args?.target)}" is not declared`);
        }
        if (resource.kind !== 'adc') {
          throw new Error(`unavailable: resource "${resource.name}" is not an adc input`);
        }
        if (!Number.isInteger(resource.gpio)) {
          throw new Error(`unavailable: resource "${resource.name}" declares no adc gpio`);
        }
        const gpio = bounded(/** @type {number} */ (resource.gpio), `resource "${resource.name}" gpio`, 48);
        if (!hooks.adcRead) throw new Error('unavailable: no adc input on this bench');
        const millivolts = await hooks.adcRead(gpio);
        if (typeof millivolts !== 'number' || !Number.isFinite(millivolts) || millivolts < 0) {
          throw new Error(`unavailable: adc input on gpio ${gpio} did not answer millivolts`);
        }
        return millivolts;
      }
      default:
        throw new Error(`unavailable: op "${String(op?.op)}" is not on this bench`);
    }
  }

  /** @param {number} pin @returns {0 | 1} */
  function level(pin) { return levels.get(pin) === 1 ? 1 : 0; }

  async function disconnect() {
    for (const [pin, safe] of written) writePin(pin, safe);
    written.clear();
  }

  return Object.assign(run, { run, level, disconnect });
}
