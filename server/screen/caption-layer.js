// The caption band over the animation (body manifest v2 spec §5.6, §5.8,
// §5.11): a caption outlives one animation frame and is shorter than the
// reply, so it owns a timer of its own. The text and the pixels live in
// caption.js; this is the frame it draws over, how often, and the way back to
// the animation when the band comes down.

import { wrapCaption } from './caption.js';
import { sizeKey } from '../../core/screens.js';

/** @typedef {import('../pet/frames.js').FramePick} FramePick */
/** @typedef {{ w: number, h: number }} FrameSize */
/** @typedef {{ lines: number, maxChars: number }} CaptionLimits */

/** Long enough to read a wrapped reply, short enough to give the dog back. */
export const TTL_MS = 8000;
/** The band is static; only the picture under it moves, and 2 fps is plenty. */
export const FPS = 2;

/**
 * @param {number} ms @param {() => void} fn @returns {() => void}
 */
const realAfter = (ms, fn) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/**
 * The caption as a push, not a player: it is told the animation's latest
 * frame and draws a new band over each tick until the ttl runs out.
 *
 * While it is active the layer owns the screen; while it is not, the caller
 * sends the animation itself, so nothing is drawn twice.
 * @param {{
 *   screen: (pick: FramePick) => void,
 *   sizes: FrameSize[],
 *   renderer: { render(baseJpeg: Buffer | null, size: FrameSize, lines: string[]): Promise<Buffer> },
 *   limits: CaptionLimits,
 *   after?: (ms: number, fn: () => void) => () => void,
 *   ttlMs?: number,
 *   fps?: number,
 *   log?: (line: string) => void,
 * }} deps
 * @returns {{ nextBase(pick: FramePick): void, set(text: string): void, clear(): void, stop(): void, readonly active: boolean }}
 */
export function createCaptionLayer({
  screen, sizes, renderer, limits, after = realAfter, ttlMs = TTL_MS, fps = FPS, log = () => {},
}) {
  /** The animation's current frame: what the band is drawn over. @type {FramePick | null} */
  let base = null;
  /** The wrapped reply, produced once per set. @type {string[]} */
  let lines = [];
  /** @type {(() => void) | null} */ let cancelTick = null;
  /** @type {(() => void) | null} */ let cancelExpire = null;
  let active = false;
  /** A render is running: the next tick is skipped rather than queued. */
  let rendering = false;
  /** Bumped when a render in flight must no longer reach the screen. */
  let generation = 0;

  /** One timer, whichever tick most recently asked for the next one. */
  function scheduleTick() {
    cancelTick?.();
    cancelTick = after(1000 / fps, () => { cancelTick = null; void tick(); });
  }

  function stopTimers() {
    cancelTick?.();
    cancelTick = null;
    cancelExpire?.();
    cancelExpire = null;
    active = false;
  }

  /** The animation's own frame, once: what the screen shows with no band. */
  function sendBase() {
    if (base) screen(base);
  }

  /** @param {string} text */
  function set(text) {
    lines = wrapCaption(text, limits);
    // A frame of the previous text must not land after this one started.
    generation += 1;
    stopTimers();
    rendering = false;
    active = true;
    cancelExpire = after(ttlMs, () => { cancelExpire = null; clear(); });
    void tick();
  }

  function clear() {
    // Nothing is up: the animator already owns the screen. A Brain that clears
    // after every turn must not repaint a raw frame over it.
    if (!active) return;
    stopTimers();
    generation += 1;
    rendering = false;
    sendBase();
  }

  function stop() {
    stopTimers();
    generation += 1;
    rendering = false;
  }

  async function tick() {
    if (!active) return;
    if (rendering) {
      // The previous frame is still being drawn: drop this one, do not queue.
      scheduleTick();
      return;
    }
    rendering = true;
    const mine = generation;
    const basePick = base;
    /** @type {Map<string, Buffer>} */ const drawn = new Map();
    try {
      await Promise.all(sizes.map(async (size) => {
        const jpeg = await renderer.render(basePick ? basePick(sizeKey(size)) ?? null : null, size, lines);
        drawn.set(sizeKey(size), jpeg);
      }));
    } catch (err) {
      if (mine !== generation) return;
      rendering = false;
      // A frame sharp cannot draw is not worth retrying every tick: say it
      // once and give the screen back to the animation.
      log(`caption: ${/** @type {Error} */ (err)?.message ?? err}`);
      clear();
      return;
    }
    if (mine !== generation) return;
    rendering = false;
    screen((key) => drawn.get(key) ?? basePick?.(key));
    scheduleTick();
  }

  return {
    /** Remember the animation's latest frame. Never sends: the caller does. */
    nextBase(pick) { base = pick; },
    set,
    clear,
    stop,
    get active() { return active; },
  };
}
