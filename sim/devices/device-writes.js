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

import { deviceWriteProblem } from '../../core/device-writes.js';

/**
 * The parts that can be written to, the driver contract each speaks and the
 * runtime map its state lands in. A part absent here has no write model, which
 * is a refusal rather than a guess — a sample-only part has no output.
 * @type {Record<string, {
 *   driver: string,
 *   slot: 'motor' | 'strip',
 *   state: (payload: Record<string, any>) => Record<string, any>,
 * }>}
 */
const WRITERS = {
  tb6612fng: {
    driver: 'tb6612fng',
    slot: 'motor',
    state: (payload) => ({ direction: payload.direction, speed: payload.speed, load: payload.load }),
  },
  'ws2812-strip': {
    driver: 'ws2812',
    slot: 'strip',
    state: (payload) => ({ pixels: payload.pixels }),
  },
};

/**
 * The placed part a write names. A bench body names its resource (`driver`),
 * which is not always the id the wiring gave that part (`drv`), so the
 * resource's `part` decides when no placed part carries the name. A firmware
 * op names the part id directly. A resource without a `part` is a pin or a
 * bus, not something to write to.
 * @param {{ id: string, part: string }[]} placed
 * @param {string} device
 * @param {{ name: string, part?: string }[]} [resources]
 * @returns {{ id: string, part: string } | undefined}
 */
export function benchDevicePart(placed, device, resources = []) {
  const named = placed.find((entry) => entry.id === device);
  if (named) return named;
  const resource = resources.find((entry) => entry.name === device);
  if (!resource || typeof resource.part !== 'string') return undefined;
  return placed.find((entry) => entry.part === resource.part);
}

/**
 * What one write stores, or a throw when the part or the contract refuses it.
 * The caller keeps the result in `runtime[slot][part.id]`.
 * @param {{ id: string, part: string }} part the placed part the write names
 * @param {Record<string, unknown>} payload the op's args without `device`
 * @returns {{ slot: 'motor' | 'strip', state: Record<string, unknown> }}
 */
export function benchDeviceWrite(part, payload) {
  const writer = Object.hasOwn(WRITERS, part.part) ? WRITERS[part.part] : undefined;
  if (!writer) throw new Error(`no write model for ${part.id}`);
  const problem = deviceWriteProblem(writer.driver, payload);
  if (problem) throw new Error(`bad-args: ${problem}`);
  return { slot: writer.slot, state: writer.state(/** @type {Record<string, any>} */ (payload)) };
}
