// The bench's end of `device.write`. The driver contract in
// `core/device-writes.js` is the only description of what a frame or a command
// may carry, so the bench asks it the same question the loader does, before it
// stores anything. A refused payload throws the IO vocabulary's `bad-args:`
// sentence and the runtime map keeps its previous value: a strip must not go
// dark because one frame was malformed.
//
// Nothing is clamped, rounded or defaulted here. A payload the contract
// accepted is stored as sent; a field the contract did not ask about (a
// bridge's `standby`, say) is not carried into the state the scene reads.
//
// A write names a part: the id the wiring gave it, or the body resource that
// stands for it (`driver` may be placed as `drv`). When the name fits more
// than one part of that type, the resource's own pin (`din`, `pwma`) says
// which one; a name that still fits several is refused, never guessed.

import { deviceWriteProblem } from '../../core/device-writes.js';
import { nets } from '../netlist.js';

/** @typedef {import('../bench.js').Bench} Bench */
/** @typedef {import('../../core/io-program.js').Resource} Resource */

/**
 * @typedef {{
 *   driver: string,
 *   slot: 'motor' | 'strip',
 *   pin: string,
 *   field: 'din' | 'pwma',
 *   state: (payload: Record<string, any>) => Record<string, any>,
 * }} Writer
 */

/**
 * The parts that can be written to, the driver contract each speaks, the pin a
 * resource names it by, and the runtime map its state lands in. A part absent
 * here has no write model, which is a refusal rather than a guess — a
 * sample-only part has no output.
 * @type {Record<string, Writer>}
 */
const WRITERS = {
  tb6612fng: {
    driver: 'tb6612fng',
    slot: 'motor',
    pin: 'PWMA',
    field: 'pwma',
    state: (payload) => ({ direction: payload.direction, speed: payload.speed, load: payload.load }),
  },
  'ws2812-strip': {
    driver: 'ws2812',
    slot: 'strip',
    pin: 'DIN',
    field: 'din',
    state: (payload) => ({ pixels: payload.pixels }),
  },
};

/**
 * The placed part a write names. The part id wins; otherwise the body resource
 * of that name decides through its `part`. A resource without a `part` is a
 * pin or a bus, not something to write to. The resource comes back too: the
 * driver it declares is the loader's, and the bench must not quietly apply a
 * different driver's contract because that is the part it found.
 * @param {Bench} bench
 * @param {string} device
 * @param {Resource[]} resources
 * @returns {{ part: { id: string, part: string }, resource?: Resource } | undefined}
 */
function partFor(bench, device, resources) {
  const named = bench.placed.find((entry) => entry.id === device);
  if (named) return { part: named };
  const resource = resources.find((entry) => entry.name === device);
  if (!resource || typeof resource.part !== 'string') return undefined;
  const candidates = bench.placed.filter((entry) => entry.part === resource.part);
  const writer = Object.hasOwn(WRITERS, resource.part) ? WRITERS[resource.part] : undefined;
  // A type with no write contract is refused by `benchDeviceWrite` below, so
  // picking one of several of them changes nothing; a writable type must not
  // be picked by position.
  if (candidates.length <= 1 || !writer) {
    const only = candidates[0];
    return only ? { part: only, resource } : undefined;
  }
  const gpio = resource[writer.field];
  const board = bench.placed.find((entry) => entry.part === 'esp32');
  if (Number.isInteger(gpio) && board) {
    const network = nets(bench);
    const wired = candidates.filter((entry) => network.same(`${entry.id}:${writer.pin}`, `${board.id}:GPIO${gpio}`));
    if (wired.length === 1) return { part: wired[0], resource };
  }
  throw new Error(`unavailable: ${device} names ${candidates.length} ${resource.part} parts and no ${writer.field} pin chooses one`);
}

/**
 * Store one write in the bench's runtime, or throw before touching it. The
 * caller renders afterwards; a throw leaves the bench exactly as it was.
 * @param {Bench} bench
 * @param {Record<string, Record<string, any>>} runtime
 * @param {string} device the part id, or the body resource that names it
 * @param {Record<string, unknown>} payload the op's args without `device`
 * @param {{ resources?: Resource[] } | null} [body] the body that speaks the op
 * @returns {{ id: string, slot: 'motor' | 'strip', state: Record<string, any> }}
 */
export function benchDeviceWrite(bench, runtime, device, payload, body = null) {
  const resolved = partFor(bench, device, body?.resources ?? []);
  const part = resolved?.part;
  const writer = part && Object.hasOwn(WRITERS, part.part) ? WRITERS[part.part] : undefined;
  if (!part || !writer) throw new Error(`no write model for ${device}`);
  // A resource that declares one driver and is placed as another has no
  // payload the bench could honestly store: the loader validated the declared
  // driver (or will), so the bench speaks that driver's sentence or refuses.
  const declared = resolved?.resource?.driver;
  if (typeof declared === 'string' && declared !== writer.driver) {
    throw new Error(`unavailable: ${device} declares driver ${declared} but is placed as ${writer.driver}`);
  }
  const problem = deviceWriteProblem(writer.driver, payload);
  if (problem) throw new Error(`bad-args: ${problem}`);
  const state = writer.state(/** @type {Record<string, any>} */ (payload));
  runtime[writer.slot][part.id] = state;
  return { id: part.id, slot: writer.slot, state };
}
