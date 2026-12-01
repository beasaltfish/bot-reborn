// The wire between the brain (the server on a computer) and a body (a phone
// today, an ESP32 next). Server/body split spec §3.
//
// Written for the ESP32 first: one WebSocket, binary frames are raw PCM and
// nothing else, text frames are small flat JSON objects. Anything a
// microcontroller would have to negotiate, buffer or decode is fixed here
// instead.

/**
 * 2 since 2026-10-17: a body no longer says what it has (caps) or reports its
 * motors — how a character moves is its config's to say (body motion spec §4).
 * 3 since 2026-11-22: a body may answer one bounded IO op at a time (`cmd` /
 * `result`, body plugins design §6), and is told what it owns first
 * (`configure` / `configured`). A brain accepts 2 as well, for the built-in
 * bodies that predate the bridge; only a plugin body needs 3.
 */
export const PROTOCOL = 3;

/** 16-bit little-endian mono, both directions. Not negotiated. */
export const RATE = 16000;

/**
 * What the session cuts a body's audio into. Its thresholds were measured on
 * 100 ms frames, and the phone's capture worklet cuts the same.
 */
export const FRAME_MS = 100;

export const BODY_PATH = '/body';

/**
 * Where a body with a screen gets its frames (pet screen spec §5). A second
 * socket, not a second frame type: a body that does not have a screen never
 * opens it, so it can never mistake a JPEG for PCM.
 */
export const SCREEN_PATH = '/screen';

/** Both sides ping this often; any frame at all counts as being alive. */
export const HEARTBEAT_MS = 300;

/** A body that has heard nothing for this long stops the car by itself. */
export const WATCHDOG_MS = 1000;

/**
 * A `move` REPLACES the one in progress; it never queues behind it. The brain
 * renews a cruise LEAD_MS before the current order runs out, sending only
 * what is left from now, so a body that queued would drive an extra LEAD_MS
 * per renewal and keep going after the renewals stop.
 *
 * The longest single `move`. A body only ever drives on a bounded order, so
 * a brain that dies mid-cruise costs at most this much travel — the same
 * bound executor.js's renewal loop gives the phone (MAX_COAST_MS).
 */
export const MAX_MOVE_MS = 1000;

export const DRIVES = /** @type {const} */ (['forward', 'backward']);
export const STEERS = /** @type {const} */ (['left', 'right', 'straight']);

/** @param {object} msg */
export function encode(msg) { return JSON.stringify(msg); }

/** @type {Record<string, (m: any) => boolean>} */
const FROM_BODY = {
  // `token` is checked by the link, not here: a hello dropped at parse time
  // gets no answer at all, and a body missing its token should be told so.
  hello: (m) => Number.isInteger(m.protocol),
  ping: () => true,
  pong: () => true,
  // The tarot wand was shaken and is still again (wand shake spec §Where each part lives).
  shake: () => true,
  // The answer to one `cmd`, matched by its id. `ok: false` carries a phrase the
  // brain traces; `value` is the read's raw number (body plugins design §6).
  result: (m) => typeof m.id === 'number' && typeof m.ok === 'boolean',
  // The bridge's answer to `configure`. Only `ok: true` makes it ready; a
  // refusal carries the phrase the brain logs (body plugins design §6).
  configured: (m) => typeof m.ok === 'boolean'
    && (m.error === undefined || typeof m.error === 'string'),
};

/**
 * A whole number in a closed range. The wire has no other kind of number: a
 * fractional pin, byte or length is a body's guess at the hardware, not a value.
 * @param {any} value
 * @param {number} low
 * @param {number} high
 */
function wholeBetween(value, low, high) {
  return Number.isInteger(value) && value >= low && value <= high;
}

/**
 * An i2c/adc op names its resource; the address and the pins live there. A
 * whitespace-only name is no name, the same way the loader reads it.
 * @param {any} value
 */
function namesResource(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The longest `pwm` the bridge takes. One 50 Hz period is 20 ms, which is as
 * long as a servo frame or a hobby PWM pulse gets here; a larger `us` is an
 * arbitrary timer value, not a pulse this project models.
 */
export const MAX_PULSE_US = 20_000;

/**
 * An i2c/adc op that also carries an address or a pin is reaching for hardware
 * its manifest never declared, so it is refused here as the loader refuses it.
 * @param {any} args
 */
function noAddressOrPin(args) {
  return args.address === undefined && args.pin === undefined;
}

/**
 * 1..64 whole bytes, the same bound the loader and the bench keep.
 * @param {any} value
 */
function isByteList(value) {
  return Array.isArray(value) && value.length >= 1 && value.length <= 64
    && value.every((byte) => wholeBetween(byte, 0, 255));
}

/**
 * Why one IO op cannot go on the bridge wire, or null. Six shapes reach a
 * bridge: `pin.write`/`pin.read`, `pwm` (already mapped to `us` by the brain),
 * and `i2c.read`/`i2c.write`/`adc.read`, which name a resource and carry no
 * address or pin. The `device.*` ops stay simulator-only in stage 3a, so they
 * are not part of this wire yet.
 *
 * The parser and the sender share this one check: a body's parser must refuse
 * the same frame a brain must never send, and a test that only watches the
 * receiver cannot see a frame the sender should have stopped.
 * @param {{ op?: unknown, args?: unknown, safe?: unknown }} op
 * @returns {string | null}
 */
export function wireOpProblem(op) {
  if (typeof op !== 'object' || op === null || Array.isArray(op)) return 'op must be an object';
  const args = /** @type {any} */ (op).args;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return `op "${String(op.op)}" args must be an object`;
  }
  const name = String(op.op);
  const safe = /** @type {any} */ (op).safe;
  const safeOk = safe === 0 || safe === 1;
  switch (op.op) {
    case 'pin.write':
      if (!wholeBetween(args.pin, 0, 48)) return 'pin.write needs a pin 0..48';
      if (args.level !== 0 && args.level !== 1) return 'pin.write needs a level of 0 or 1';
      return safeOk ? null : 'pin.write needs a safe of 0 or 1';
    case 'pin.read':
      return wholeBetween(args.pin, 0, 48) ? null : 'pin.read needs a pin 0..48';
    case 'pwm':
      if (!wholeBetween(args.pin, 0, 48)) return 'pwm needs a pin 0..48';
      if (typeof args.us !== 'number' || !Number.isFinite(args.us)
        || args.us < 0 || args.us > MAX_PULSE_US) {
        return `pwm us must be 0..${MAX_PULSE_US}`;
      }
      return safeOk ? null : 'pwm needs a safe of 0 or 1';
    case 'i2c.read':
      if (!noAddressOrPin(args)) return 'i2c.read takes no address or pin; the resource names it';
      if (!namesResource(args.target)) return 'i2c.read needs a target name';
      return wholeBetween(args.read, 1, 64) ? null : 'i2c.read needs a read of 1..64 bytes';
    case 'i2c.write':
      if (!noAddressOrPin(args)) return 'i2c.write takes no address or pin; the resource names it';
      if (!namesResource(args.target)) return 'i2c.write needs a target name';
      return isByteList(args.write) ? null : 'i2c.write needs a write of 1..64 whole numbers 0..255';
    case 'adc.read':
      if (!noAddressOrPin(args)) return 'adc.read takes no address or pin; the resource names it';
      return namesResource(args.target) ? null : 'adc.read needs a target name';
    default:
      return `op "${name}" is not on the bridge wire`;
  }
}

/** @param {any} m */
function cmdArgsOk(m) {
  return wireOpProblem(m) === null;
}

/** @type {Record<string, (m: any) => boolean>} */
const FROM_BRAIN = {
  welcome: () => true,
  reject: (m) => typeof m.reason === 'string',
  // What the bridge is expected to own, before any op: the abilities, the
  // channels and the resources, as the resolved body declared them. Every entry
  // is bounded and flat — a microcontroller has to be able to walk it without
  // allocating (body plugins design §6).
  configure: (m) => Array.isArray(m.capabilities)
    && m.capabilities.every((/** @type {unknown} */ c) => typeof c === 'string')
    && Array.isArray(m.channels)
    && m.channels.every((/** @type {unknown} */ c) => typeof c === 'string')
    && Array.isArray(m.resources)
    && m.resources.every((/** @type {unknown} */ r) => typeof r === 'object' && r !== null && !Array.isArray(r)),
  move: (m) => DRIVES.includes(m.drive) && STEERS.includes(m.steer)
    && Number.isInteger(m.ms) && m.ms >= 1 && m.ms <= MAX_MOVE_MS,
  stop: () => true,
  hush: () => true,
  state: (m) => typeof m.state === 'string',
  ping: () => true,
  pong: () => true,
  // One IO primitive, never a program: the brain expands a command and sends
  // each op on its own (body plugins design §6). The shape is the C bridge's
  // too, so the shared vectors exercise one contract, not two — except the
  // i2c/adc shapes, which the unchanged C parser does not know until 3b.
  cmd: (m) => wholeBetween(m.id, 1, 255) && cmdArgsOk(m),
  fault: (m) => ['stt', 'llm', 'tts'].includes(m.part)
    && (m.status === null || Number.isInteger(m.status))
    && ['http', 'timeout', 'network', 'other'].includes(m.kind),
};

/**
 * Null for anything that is not a well-formed message from that side. Never
 * throws: a body that sends garbage is ignored, not a crash.
 *
 * @param {string} text
 * @param {'body' | 'brain'} from who sent it
 * @returns {any}
 */
export function parse(text, from) {
  let msg;
  try { msg = JSON.parse(text); } catch { return null; }
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null;
  const check = (from === 'body' ? FROM_BODY : FROM_BRAIN)[msg.type];
  return check && check(msg) ? msg : null;
}
