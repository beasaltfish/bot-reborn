// A command is a bounded program of IO primitives — seven of them, closed. A
// plugin writes one as data; the brain checks it once at load and expands it on
// every call; the simulator expands it the same way. The bridge never sees the
// program, only single ops, so this module is the one place command semantics
// live. It is deliberately independent of `core/actions.js`: that module checks
// actions over verbs, this one checks commands over IO ops.
//
// Two pure questions: `commandProblem` says why a command cannot run at all, as
// a phrase for the loader's log; `expandCommand` turns one call's arguments
// into the ops the caller sends, or refuses with the same phrase. Expansion is
// not execution — nothing is sent here — so a refusal returns no ops at all: a
// command that writes two pins must never half-run.
//
// The vocabulary is small on purpose. Every op names its target resource by the
// resource's `name`; the name must be declared. A gpio pin is addressed by its
// number; an i2c device and an adc input are addressed by the resource itself,
// because the bus pins and the i2c address live on the resource and never on an
// op. Pin writes go to outputs and carry the resource's `safe`; reads come from
// inputs and carry no `safe`, and an i2c write is not a level to hold, so it
// carries none either. Every op carries the command's `timeoutMs`, so a read the
// body never answers is bounded too. A `pwm` may carry one linear `map`, and
// that is the only place a unit is allowed to exist.

import { expectationOf, fitsSchema } from './schema.js';
import { MAX_PULSE_US } from './protocol.js';
import { driverInputs } from './drivers/index.js';
import { deviceWriteProblem } from './device-writes.js';

/** @typedef {{ name: string, args?: object, run: OpStep[], returns?: true, timeoutMs: number }} Command */
/** @typedef {{ op: string, args: Record<string, unknown> }} OpStep */
/** @typedef {{ op: string, args: Record<string, unknown>, safe?: number, timeoutMs?: number }} Op */

/**
 * A resource as a plugin declares it. `name` is the only field every kind
 * shares; the rest says where the resource lives on the board. `safe` exists
 * only on outputs — it is the value the bridge restores on disconnect, so an
 * input has none and writing an input is refused. `gpio` is a pin number for a
 * gpio resource and the input pin for an adc resource; an i2c resource carries
 * the bus pins, its address and optional speed, and may name a brain-side
 * driver. The address and the pins are never on an op.
 * @typedef {{
 *   kind?: string,
 *   name: string,
 *   gpio?: number,
 *   direction?: string,
 *   safe?: number,
 *   driver?: string,
 *   part?: string,
 *   sda?: number,
 *   scl?: number,
 *   speed?: number,
 *   address?: number,
 *   atten?: string,
 *   trig?: number,
 *   echo?: number,
 *   ain1?: number,
 *   ain2?: number,
 *   pwma?: number,
 *   din?: number,
 *   sig?: number,
 * }} Resource
 */

/** The closed set. No plugin can add another; the bridge implements these. */
export const IO_OPS = /** @type {const} */ ([
  'pin.write', 'pin.read', 'pwm', 'i2c.read', 'i2c.write', 'adc.read',
  'device.sample', 'device.measure', 'device.write',
]);

/** Ops that drive a pin, and so must be revocable with a `safe`. */
const WRITES = new Set(['pin.write', 'pwm']);

/** Ops that read a value back. A `returns` command ends on one, and may read
 * more before it as data for that result. */
const READS = new Set(['pin.read', 'i2c.read', 'adc.read', 'device.sample']);

/** The same set, as a copy, for callers that collect a program's read values. */
export const READ_OPS = new Set(READS);

/** The bound on how long one command may hold the body. */
const TIMEOUT_MS = { min: 1, max: 5000 };

/**
 * The shape of the data itself, before any of it is believed. A command that is
 * not an object, a `run` that is not an array, a step or `args` that is not an
 * object, or a `resources` table that is not an array is refused here — the
 * walkers below may then trust those shapes and never throw.
 * @param {unknown} command
 * @param {unknown} resources
 * @returns {string | null}
 */
function structureProblem(command, resources) {
  if (typeof command !== 'object' || command === null || Array.isArray(command)) {
    return 'command must be an object';
  }
  const run = /** @type {Record<string, unknown>} */ (command).run;
  if (!Array.isArray(run)) return 'run must be an array of steps';
  if (!Array.isArray(resources)) return 'resources must be an array';
  for (const step of run) {
    if (typeof step !== 'object' || step === null || Array.isArray(step)) {
      return 'run must be an array of steps';
    }
    const { args } = /** @type {Record<string, unknown>} */ (step);
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
      return 'step args must be an object';
    }
  }
  return null;
}

/**
 * @param {Resource[]} resources
 * @param {unknown} name
 * @returns {Resource | undefined}
 */
function resourceNamed(resources, name) {
  if (typeof name !== 'string') return undefined;
  return resources.find((resource) => (
    typeof resource === 'object' && resource !== null && resource.name === name
  ));
}

/**
 * Whether a value is the whole of one call argument. A literal is judged now;
 * a `$argument` is judged again once substitution has put a value there, and a
 * bound that only applies to one of the two is a bound nobody can trust.
 * @param {unknown} value
 * @returns {boolean}
 */
function isRuntimeArg(value) {
  return typeof value === 'string' && value.startsWith('$') && value.length > 1;
}

/**
 * Whether any part of a value is a whole `$argument` still to resolve. A
 * `device.write` payload may hold one anywhere — `speed: "$speed"`, `pixels:
 * "$pixels"` — so its contract is deferred whole rather than per field: half
 * the payload judged now and half at call time is a bound nobody can read.
 * @param {unknown} value
 * @returns {boolean}
 */
function holdsRuntimeArg(value) {
  if (isRuntimeArg(value)) return true;
  if (Array.isArray(value)) return value.some(holdsRuntimeArg);
  if (typeof value === 'object' && value !== null) return Object.values(value).some(holdsRuntimeArg);
  return false;
}

/**
 * The static shape of an `i2c.read` byte count: a literal 1..64, or a whole
 * `$argument` deferred to the post-substitution check. Deferring is the only
 * leniency here; it never lets a `$` string reach the wire.
 * @param {unknown} value
 * @returns {string | null}
 */
function readCountProblem(value) {
  return isRuntimeArg(value) ? null : readCountValueProblem(value);
}

/**
 * The byte count an `i2c.read` actually sends: 1..64, because a read that
 * returns no bytes has no value and one past 64 is the bridge's own buffer
 * bound. A `$` that survived substitution is data, not an argument to resolve
 * again, so it fails the integer test like any other string.
 * @param {unknown} value
 * @returns {string | null}
 */
function readCountValueProblem(value) {
  if (!Number.isInteger(value) || /** @type {number} */ (value) < 1 || /** @type {number} */ (value) > 64) {
    return 'i2c.read needs a read of 1..64 bytes';
  }
  return null;
}

/**
 * The static shape of an `i2c.write` byte list: a literal list, or a whole
 * `$argument` deferred to the post-substitution check.
 * @param {unknown} value
 * @returns {string | null}
 */
function writeBytesProblem(value) {
  return isRuntimeArg(value) ? null : writeBytesValueProblem(value);
}

/**
 * The bytes an `i2c.write` actually sends: 1..64 whole numbers 0..255. A `$`
 * that survived substitution is data, not a list to resolve again.
 * @param {unknown} value
 * @returns {string | null}
 */
function writeBytesValueProblem(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) {
    return 'i2c.write needs a write of 1..64 bytes';
  }
  if (!value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    return 'i2c.write bytes must be whole numbers 0..255';
  }
  return null;
}

/**
 * Where a step points, checked once. Writes need a gpio output with a numeric
 * pin and a `safe`; reads need a gpio input. Any other kind, or a gpio without
 * a number, is refused: a name quietly passed to the bridge is not an address.
 * @param {OpStep} step
 * @param {Resource[]} resources
 * @param {boolean} write
 * @returns {{ resource: Resource } | { problem: string }}
 */
function targetOf(step, resources, write) {
  const args = step.args ?? {};
  const resource = resourceNamed(resources, args.pin);
  if (!resource) return { problem: `pin "${String(args.pin)}" is not declared` };
  if (resource.kind !== 'gpio' || !Number.isInteger(resource.gpio)) {
    return { problem: `resource "${resource.name}" is not a gpio pin` };
  }
  if (write) {
    if (resource.direction === 'input') {
      return { problem: `input "${resource.name}" cannot be written` };
    }
    if (resource.direction !== 'output') {
      return { problem: `resource "${resource.name}" is not a gpio output` };
    }
    if (!Number.isFinite(resource.safe)) {
      return { problem: `output "${resource.name}" has no safe value` };
    }
    // A level is a logic value, not a number that happens to be near one:
    // `safe: 2` used to be read as 1 by the bench and restored to a drive. The
    // bridge can only restore what it can express, so 0 and 1 are the whole set.
    if (resource.safe !== 0 && resource.safe !== 1) {
      return { problem: `output "${resource.name}" needs a safe of 0 or 1` };
    }
  } else if (resource.direction !== 'input') {
    return { problem: `resource "${resource.name}" is not a gpio input` };
  }
  return { resource };
}

/**
 * A linear map is two input points and two output points: `from: [a, b]`,
 * `to: [c, d]`. Anything else — a table, a third point, a string — is a
 * calculation this layer will not guess at.
 * @param {unknown} map
 * @returns {boolean}
 */
function isLinearMap(map) {
  if (typeof map !== 'object' || map === null) return false;
  const { from, to } = /** @type {{ from?: unknown, to?: unknown }} */ (map);
  if (!Array.isArray(from) || from.length !== 2) return false;
  if (!Array.isArray(to) || to.length !== 2) return false;
  return [...from, ...to].every((n) => typeof n === 'number' && Number.isFinite(n));
}

/**
 * Every static thing a step cannot get wrong, plus its resolved target. Shared
 * by both entry points so `expandCommand` never looks up a different resource
 * than the one `commandProblem` approved.
 * @param {OpStep} step
 * @param {Resource[]} resources
 * @returns {{ resource: Resource } | { problem: string }}
 */
function checkStep(step, resources) {
  const { op } = step;
  if (!IO_OPS.includes(/** @type {any} */ (op))) {
    return { problem: `op "${op}" is not one of the IO ops` };
  }
  // i2c and adc resources are named, not pinned: the bus pins and the address
  // live on the resource, so an op that carries `address` or `pin` is reaching
  // for hardware its manifest never declared.
  const args = step.args ?? {};
  if (op === 'i2c.read' || op === 'i2c.write' || op === 'adc.read') {
    if (args.address !== undefined) {
      return { problem: `${op} takes no address; the resource names it` };
    }
    if (args.pin !== undefined) {
      return { problem: `${op} takes no pin; the resource names it` };
    }
    const target = resourceNamed(resources, args.target);
    if (!target) return { problem: `target "${String(args.target)}" is not declared` };
    if (op === 'adc.read') {
      if (target.kind !== 'adc') {
        return { problem: `resource "${target.name}" is not an adc input` };
      }
      // A stray read/write key is data for another op, not a value to resolve
      // after substitution; name it here so an unresolved `$` cannot turn into
      // a missing-argument refusal that hides the real fault.
      if (args.read !== undefined || args.write !== undefined) {
        return { problem: 'adc.read takes no read or write' };
      }
      return { resource: target };
    }
    if (target.kind !== 'i2c') {
      return { problem: `resource "${target.name}" is not an i2c device` };
    }
    const problem = op === 'i2c.read' ? readCountProblem(args.read) : writeBytesProblem(args.write);
    if (problem) return { problem };
    return { resource: target };
  }

  // A device op names a semantic resource, not a pin: the driver decides what
  // the sample means. The loader has already checked its driver and bus. A
  // write also names its driver's payload contract; a `$argument` in it is
  // deferred to `expandCommand`, which asks the same contract again.
  if (op === 'device.sample' || op === 'device.measure' || op === 'device.write') {
    const device = resourceNamed(resources, args.device);
    if (!device) return { problem: `device "${String(args.device)}" is not declared` };
    if (device.kind !== 'device') return { problem: `resource "${device.name}" is not a device` };
    if (op === 'device.write') {
      const driver = device.driver;
      if (typeof driver !== 'string' || driver === '') {
        return { problem: `resource "${device.name}" names no driver to write through` };
      }
      const { device: _device, ...payload } = args;
      if (!holdsRuntimeArg(payload)) {
        const problem = deviceWriteProblem(driver, payload);
        if (problem) return { problem };
      }
    }
    return { resource: device };
  }
  const target = targetOf(step, resources, WRITES.has(op));
  if ('problem' in target) return target;

  // A level is 0, 1, or the whole value of one argument. Anything else — a
  // missing level, `7`, the word `high` — is refused here rather than at the
  // bridge, and checked again after substitution, because the call's own value
  // is what actually drives the pin.
  if (op === 'pin.write' && !isLevel(args.level)) {
    return { problem: 'pin.write needs a level of 0, 1, or $argument' };
  }
  if (op !== 'pwm' && args.map !== undefined) return { problem: 'map is only for pwm' };
  if (op === 'pwm') {
    const value = args.value;
    if (value === undefined) return { problem: 'pwm needs a value' };
    const runtimeArg = typeof value === 'string' && value.startsWith('$') && value.length > 1;
    if (typeof value === 'number' ? !Number.isFinite(value) : !runtimeArg) {
      return { problem: 'pwm value must be a finite number' };
    }
    if (args.map !== undefined && !isLinearMap(args.map)) {
      return { problem: 'map is linear only: from and to must both have two numbers' };
    }
  }
  return target;
}

/**
 * The phrase for the first thing in `command.run` that cannot run, or null when
 * the whole program is runnable. A phrase, not a sentence: the loader prefixes
 * it with the plugin and command it names.
 * @param {Command} command
 * @param {Resource[]} resources
 * @returns {string | null}
 */
export function commandProblem(command, resources) {
  const malformed = structureProblem(command, resources);
  if (malformed) return malformed;

  const { timeoutMs } = command;
  if (!Number.isInteger(timeoutMs) || timeoutMs < TIMEOUT_MS.min || timeoutMs > TIMEOUT_MS.max) {
    return `timeoutMs must be ${TIMEOUT_MS.min}..${TIMEOUT_MS.max}`;
  }

  // A read carries no register: the bus reads from whatever the last
  // `i2c.write` to that device set. A read of a device this program has not
  // written to would read a register nobody chose, and the bridge has no way
  // to say which — so the whole program is refused, not just the read.
  /** @type {Set<string>} */
  const selected = new Set();
  /** @type {{ step: OpStep, resource: Resource }[]} */
  const readSteps = [];
  for (const step of command.run) {
    const checked = checkStep(step, resources);
    if ('problem' in checked) return checked.problem;
    if (step.op === 'i2c.write') selected.add(checked.resource.name);
    if (step.op === 'i2c.read' && !selected.has(checked.resource.name)) {
      return `i2c.read of "${checked.resource.name}" needs an i2c.write first`;
    }
    if (READS.has(step.op)) readSteps.push({ step, resource: checked.resource });
  }

  // `returns` is a promise about the result: the command ends on a read, and
  // every read before it is data for that result. A single read is the whole
  // value; two are a calibration and a measurement, which a driver names and
  // the brain decodes, or (without one) the list the model reads. And the
  // reverse: a read nobody receives is a value silently dropped, so a command
  // that reads at all must say `returns` and end on a read. A read before a
  // later write used to load and then be discarded; it is refused here.
  const last = command.run[command.run.length - 1];
  if (readSteps.length > 0) {
    if (command.returns !== true) {
      return last && READS.has(last.op)
        ? 'a trailing read needs returns'
        : 'a read is only data for a returning result; add returns and end on a read';
    }
    if (!READS.has(last?.op)) return 'returns needs a read at the end';
  } else if (command.returns === true) {
    return 'returns needs a read at the end';
  }

  // The driver gets every read value, in order. A program that names a driver
  // must therefore be able to produce the block lengths that driver knows, all
  // from the same device: a 6-byte read or a calibration from one chip and a
  // sample from another would throw only after the op had already reached the
  // body. The runtime decode is still the last line for bytes that pass this.
  const lastRead = readSteps[readSteps.length - 1];
  if (lastRead?.step.op === 'i2c.read' && typeof lastRead.resource.driver === 'string') {
    const problem = driverProgramProblem(lastRead.resource.driver, readSteps);
    if (problem) return problem;
  }
  return null;
}

/**
 * A driver's input contract, judged statically. Only the driver's own list of
 * accepted block lengths is checked here; a `$argument` count is refused too,
 * because the driver cannot decode a length that is unknown until call time.
 * @param {string} driver
 * @param {{ step: OpStep, resource: Resource }[]} reads
 * @returns {string | null}
 */
function driverProgramProblem(driver, reads) {
  const accepted = driverInputs(driver);
  if (!accepted) return null;
  if (reads.some(({ step }) => step.op !== 'i2c.read')) {
    return `driver "${driver}" reads an i2c device; a program with it cannot also read a pin`;
  }
  const target = reads[0]?.resource.name;
  if (reads.some(({ resource }) => resource.name !== target)) {
    return `driver "${driver}" reads from different devices; one driver decodes one device`;
  }
  /** @type {number[]} */
  const counts = [];
  for (const { step } of reads) {
    const count = step.args?.read;
    if (!Number.isInteger(count)) {
      return `driver "${driver}" needs fixed read counts, not a substituted one`;
    }
    counts.push(/** @type {number} */ (count));
  }
  const fits = accepted.some((pattern) => pattern.length === counts.length
    && pattern.every((count, i) => count === counts[i]));
  if (!fits) {
    return `driver "${driver}" needs reads of ${accepted.map((pattern) => pattern.join('+')).join(' or ')} bytes`;
  }
  return null;
}

/**
 * `$name` stands for the whole value of that argument — never a fragment of one.
 * Substitution reaches into arrays and plain objects because an op's argument
 * may be one (`i2c.write`'s bytes), and a `$` the caller cannot resolve is
 * refused rather than sent as `undefined`. Copies use `Object.fromEntries` so a
 * `__proto__` key from plugin data is an own field, not a prototype change.
 * @param {unknown} value
 * @param {Record<string, unknown>} given
 * @returns {{ value: unknown, missing?: string }}
 */
function substitute(value, given) {
  if (typeof value === 'string' && value.startsWith('$')) {
    const name = value.slice(1);
    if (!Object.hasOwn(given, name)) return { value, missing: name };
    return { value: given[name] };
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const done = substitute(item, given);
      if (done.missing) return done;
      out.push(done.value);
    }
    return { value: out };
  }
  if (typeof value === 'object' && value !== null) {
    const pairs = [];
    for (const [key, item] of Object.entries(value)) {
      const done = substitute(item, given);
      if (done.missing) return done;
      pairs.push([key, done.value]);
    }
    return { value: Object.fromEntries(pairs) };
  }
  return { value };
}

/**
 * Substitute the step's data slots, leaving `pin` alone: the pin is a static
 * reference checked against the resource table, not a value the caller supplies.
 * An i2c/adc op also leaves its static `target` alone. A `$arg` that names
 * either is therefore refused by validation, not resolved into a different
 * target at expansion time. A gpio/device step keeps a stray `target` as data,
 * exactly as it did before i2c/adc ops existed.
 * @param {Record<string, unknown>} args
 * @param {Record<string, unknown>} given
 * @param {boolean} [skipTarget]
 * @returns {{ value: Record<string, unknown>, missing?: string }}
 */
function dataArgs(args, given, skipTarget = false) {
  const pairs = [];
  for (const [key, item] of Object.entries(args)) {
    if (key === 'pin' || (skipTarget && key === 'target')) continue;
    const done = substitute(item, given);
    if (done.missing) return { value: {}, missing: done.missing };
    pairs.push([key, done.value]);
  }
  return { value: Object.fromEntries(pairs) };
}

/**
 * Whether a `pin.write` level is a logic value or a whole argument reference.
 * `$level` stands for whatever the action supplies; it is checked again once
 * substitution has put a value there.
 * @param {unknown} level
 * @returns {boolean}
 */
function isLevel(level) {
  if (level === 0 || level === 1) return true;
  return typeof level === 'string' && level.startsWith('$') && level.length > 1;
}

/**
 * Whether a step's substituted data fits the command's own argument schema.
 * `commandProblem` judges a literal call; a `$argument` is only known at call
 * time, and an `angle: 10000` against `maximum: 180` used to reach the wire
 * because nothing looked at it after substitution.
 * @param {Command} command
 * @param {Record<string, unknown>} values
 * @returns {string | null}
 */
function givenProblem(command, values) {
  const schema = /** @type {import('./verbs.js').JsonSchemaSubset | undefined} */ (command.args);
  if (!schema || typeof schema !== 'object') return null;
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (!Object.hasOwn(values, key)) return `argument "${key}" is missing`;
  }
  return fitsSchema(values, schema)
    ? null
    : `arguments ${JSON.stringify(values)} do not fit: ${expectationOf(schema)}`;
}

/**
 * One `map` point, linear only. A step without a map is the raw value: the
 * spec allows a linear `map` but never requires one, and with no map there is
 * no unit to convert, so the number already *is* the pulse width. A span of
 * zero — `from: [90, 90]` — is still a legitimately declared map; every input
 * lands on the span's start, so the result is `to[0]` with no division by zero.
 *
 * The result is clamped to the `to` span: a map says "this input range becomes
 * this output range", so an input past `from` is its endpoint, not a pulse
 * width nobody declared. (The input itself is still the schema's to refuse —
 * clamping is for a value that got through.)
 * @param {number} value
 * @param {{ from: number[], to: number[] } | undefined} map
 * @returns {number}
 */
function applyMap(value, map) {
  if (!map) return value;
  const { from, to } = map;
  if (from[1] === from[0]) return to[0];
  const span = (value - from[0]) / (from[1] - from[0]);
  const mapped = Math.round(to[0] + span * (to[1] - to[0]));
  const low = Math.min(to[0], to[1]);
  const high = Math.max(to[0], to[1]);
  return Math.min(high, Math.max(low, mapped));
}

/**
 * Expand one command for one call.
 *
 * `resources` is required: the same declared table that `commandProblem` checks
 * is what makes a name an address and what carries `safe` onto a write. It is
 * not optional, because an omitted table would silently turn every command into
 * "pin not declared" (or, worse, be papered over).
 *
 * Whole ops only: on any refusal `ops` is empty and `drop` is the phrase. A
 * pin-write op gets the resource's `safe` and the command's `timeoutMs`; every
 * read op gets the same `timeoutMs` but no `safe`, because there is nothing to
 * restore. An i2c write is not a level the bridge can hold, so it carries no
 * `safe` either. The values a `$argument` stood for are judged against the
 * command's own schema here, after substitution: a literal was judged by
 * `commandProblem`, and a bound that only applies to one of the two is a bound
 * nobody can trust. An i2c read count or byte list is checked again strictly,
 * so a `$` that substitution produced as data cannot reach the wire.
 * `pwm`'s `map` becomes `us` and its `value`/`map` arguments are consumed; with
 * no map the value already is `us`. A non-finite input or output is a refusal,
 * never `NaN` on the wire.
 *
 * When the program ends on an `i2c.read` whose resource names a driver, the
 * result also carries that driver's name: the raw bytes are the whole
 * program's answer, and only the caller that asked can decode them. A device
 * resource's `driver` is not this hook — a `device.sample` already returns a
 * value, not bytes.
 * @param {Command} command
 * @param {Record<string, unknown>} given
 * @param {Resource[]} resources
 * @returns {{ ops: Op[], drop?: string, decode?: string }}
 */
export function expandCommand(command, given, resources) {
  const problem = commandProblem(command, resources);
  if (problem) return { ops: [], drop: problem };

  const values = given ?? {};
  const unfit = givenProblem(command, values);
  if (unfit) return { ops: [], drop: unfit };

  /** @type {Op[]} */
  const ops = [];
  /** @type {Resource | undefined} */
  let lastTarget;
  for (const step of command.run) {
    const { op } = step;
    const checked = checkStep(step, resources);
    if ('problem' in checked) return { ops: [], drop: checked.problem };
    const { resource } = checked;
    lastTarget = resource;

    // A device op has no pin and no substituted data in v1: it names the
    // driver's resource. A sample's result is the command's value; a measure
    // only asks the driver to take a reading.
    if (op === 'device.sample' || op === 'device.measure') {
      ops.push({ op, args: { device: resource.name }, timeoutMs: command.timeoutMs });
      continue;
    }
    if (op === 'device.write') {
      const { value: data, missing } = dataArgs(step.args ?? {}, values);
      if (missing) return { ops: [], drop: `argument "${missing}" is missing` };
      const { device: _device, ...payload } = data;
      // The values that will actually reach the model: a literal was judged at
      // load, a `$argument` only now. A refusal drops the whole call.
      const problem = deviceWriteProblem(/** @type {string} */ (resource.driver), payload);
      if (problem) return { ops: [], drop: problem };
      ops.push({ op, args: { device: resource.name, ...payload }, timeoutMs: command.timeoutMs });
      continue;
    }

    // An i2c or adc op names the resource on the wire; its bus pins and address
    // never leave the manifest. A read has no `safe` — there is nothing to
    // restore — and neither does an i2c write, because a bus write is not a
    // level the bridge can hold or revoke.
    if (op === 'i2c.read' || op === 'i2c.write' || op === 'adc.read') {
      if (op === 'adc.read') {
        // The op carries only its resource. A stray key is not data to resolve:
        // `read`/`write` are refused by `checkStep`, and any other `$` here must
        // not turn an otherwise valid read into a missing-argument refusal.
        ops.push({ op, args: { target: resource.name }, timeoutMs: command.timeoutMs });
        continue;
      }
      const { value: data, missing } = dataArgs(step.args ?? {}, values, true);
      if (missing) return { ops: [], drop: `argument "${missing}" is missing` };

      const problem = op === 'i2c.read'
        ? readCountValueProblem(data.read) : writeBytesValueProblem(data.write);
      if (problem) return { ops: [], drop: problem };
      const payload = op === 'i2c.read' ? { read: data.read } : { write: data.write };
      ops.push({ op, args: { target: resource.name, ...payload }, timeoutMs: command.timeoutMs });
      continue;
    }

    const { value: data, missing } = dataArgs(step.args ?? {}, values);
    if (missing) return { ops: [], drop: `argument "${missing}" is missing` };

    // The static check above only knows the shape. This is the value that will
    // actually drive the pin, so a `$level` of 7 stops here.
    if (op === 'pin.write' && data.level !== 0 && data.level !== 1) {
      return { ops: [], drop: 'pin.write needs a level of 0 or 1' };
    }

    if (op === 'pwm') {
      const { map, value, ...rest } = data;
      const input = Number(value);
      if (!Number.isFinite(input)) {
        return { ops: [], drop: 'pwm value must be a finite number' };
      }
      const us = applyMap(input, /** @type {{ from: number[], to: number[] } | undefined} */ (map));
      if (!Number.isFinite(us)) {
        return { ops: [], drop: 'pwm result is not a finite number' };
      }
      // The wire's own bound, enforced after substitution and after the map:
      // a literal 30000 or a map whose `to` runs past one 50 Hz period is not a
      // pulse the bridge models, and the sender must not be the only one to know.
      if (us < 0 || us > MAX_PULSE_US) {
        return { ops: [], drop: `pwm us must be 0..${MAX_PULSE_US}` };
      }
      ops.push({
        op,
        args: Object.fromEntries([['pin', resource.gpio], ...Object.entries(rest), ['us', us]]),
        safe: resource.safe,
        timeoutMs: command.timeoutMs,
      });
      continue;
    }

    const args = Object.fromEntries([['pin', resource.gpio], ...Object.entries(data)]);
    if (WRITES.has(op)) {
      ops.push({ op, args, safe: resource.safe, timeoutMs: command.timeoutMs });
      continue;
    }
    ops.push({ op, args, timeoutMs: command.timeoutMs });
  }
  // Only the last step's resource can name the whole result: a program that
  // reads the calibration and then the measurement is decoded once, by the
  // device the last read came from.
  const lastStep = command.run[command.run.length - 1];
  const decode = lastStep?.op === 'i2c.read' && lastTarget?.kind === 'i2c'
    && typeof lastTarget.driver === 'string'
    ? lastTarget.driver
    : undefined;
  return decode === undefined ? { ops } : { ops, decode };
}
