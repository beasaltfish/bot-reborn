// The caption band over the animation (body manifest v2 spec §5.6, §5.8,
// §5.11): a caption outlives one animation frame and is shorter than the
// reply, so it owns a timer of its own. The text and the pixels live in
// caption.js; this is the frame it draws over, how often, and the way back to
// the animation when the band comes down.

import { wrapCaption } from './caption.js';
import { sizeKey } from '../../core/screens.js';

/** @typedef {import('../pet/frames.js').FramePick} FramePick */
/** @typedef {{ w: number, h: number, round?: boolean }} FrameSize */
/** @typedef {{ lines: number, maxChars: number }} CaptionLimits */

/** Long enough to read a wrapped reply, short enough to give the dog back. */
export const TTL_MS = 8000;
/** The band is static; only the picture under it moves, and 2 fps is plenty. */
export const FPS = 2;
/** A screen may drop a frame on backpressure, so a restore is sent a few times. */
export const RESTORE_ATTEMPTS = 3;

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
 * @returns {{ nextBase(pick: FramePick): void, set(text: string): void,
 *             renew(): void, clear(): void, stop(): void, readonly active: boolean }}
 */
export function createCaptionLayer({
  screen, sizes, renderer, limits, after = realAfter, ttlMs = TTL_MS, fps = FPS, log = () => {},
}) {
  /** The animation's current frame: what the band is drawn over. @type {FramePick | null} */
  let base = null;
  /** The wrapped reply, always the latest one. @type {string[]} */
  let lines = [];
  /** @type {(() => void) | null} */ let cancelTick = null;
  /** @type {(() => void) | null} */ let cancelExpire = null;
  let active = false;
  /** The text may come back when its speech finally starts; a new turn clears it. */
  let renewable = false;
  /** A batch is running: at most one, and only the latest text waits behind it. */
  let rendering = false;
  /** A newer text arrived while the previous batch was still drawing. */
  let pending = false;
  /** Bumped when a render in flight must no longer reach the screen. */
  let generation = 0;
  /** The pending restore retry, and the token that makes an older one stop. */
  /** @type {(() => void) | null} */ let cancelRestore = null;
  let restoreToken = 0;
  /** Solid frames for sizes with no animation, so clear/stop have something to send. */
  /** @type {Map<string, Buffer>} */ const fallback = new Map();
  /** @type {Map<string, Promise<Buffer | null>>} */ const fallbackLoading = new Map();

  /** Stop any restore still scheduled or awaiting a fallback. */
  function cancelRestoreLoop() {
    cancelRestore?.();
    cancelRestore = null;
    restoreToken += 1;
  }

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

  /**
   * The dark plate a panel with no animation shows. Rendered once per size and
   * kept: without it, a clear on a body whose size had no frame would send
   * nothing, and the caption would stay on the glass forever.
   * @param {FrameSize} size
   * @returns {Promise<Buffer | null>}
   */
  function fallbackFor(size) {
    const key = sizeKey(size);
    const done = fallback.get(key);
    if (done) return Promise.resolve(done);
    let loading = fallbackLoading.get(key);
    if (!loading) {
      loading = renderer.render(null, size, [])
        .then((jpeg) => {
          fallback.set(key, jpeg);
          fallbackLoading.delete(key);
          return jpeg;
        })
        .catch((err) => {
          fallbackLoading.delete(key);
          log(`caption: could not draw a fallback frame for ${key}: ${/** @type {Error} */ (err)?.message ?? err}`);
          return null;
        });
      fallbackLoading.set(key, loading);
    }
    return loading;
  }

  /**
   * Send one restored frame. The latest base is looked up at send time, not
   * before an awaited fallback: a newer animation frame that arrived meanwhile
   * must win, never be overwritten by the old snapshot.
   * @param {number} mine @param {number} token
   */
  async function sendRestore(mine, token) {
    /** @type {Map<string, Buffer>} */ const plate = new Map();
    /** @type {FrameSize[]} */ const missing = [];
    for (const size of sizes) {
      const key = sizeKey(size);
      if (!base?.(key)) missing.push(size);
    }
    if (missing.length > 0) {
      await Promise.all(missing.map(async (size) => {
        const jpeg = await fallbackFor(size);
        if (jpeg) plate.set(sizeKey(size), jpeg);
      }));
    }
    if (mine !== generation || token !== restoreToken) return;
    // Resolve now: a `nextBase` or a reconnected animator may have replaced
    // every frame while a fallback was being drawn.
    screen((key) => base?.(key) ?? plate.get(key));
  }

  /**
   * Restore one frame now and on the next few ticks. A backpressured screen
   * drops frames rather than queueing them, and a restore that landed on that
   * one drop would leave the caption frozen on the glass. `mine` is the
   * generation that asked; a new `set`/`clear`/`stop` supersedes it.
   * @param {number} mine
   */
  function restore(mine) {
    cancelRestoreLoop();
    const token = restoreToken;
    let attempts = 0;
    let reported = false;
    /** @returns {void} */
    const attempt = () => {
      if (mine !== generation || token !== restoreToken) return;
      if (attempts >= RESTORE_ATTEMPTS) { cancelRestore = null; return; }
      attempts += 1;
      void sendRestore(mine, token).catch((err) => {
        // A closed socket can throw synchronously out of `screen`; without
        // this the retry chain becomes an unhandled rejection.
        if (!reported) {
          reported = true;
          log(`caption: could not restore the screen: ${/** @type {Error} */ (err)?.message ?? err}`);
        }
      }).finally(() => {
        if (mine !== generation || token !== restoreToken) return;
        if (attempts >= RESTORE_ATTEMPTS) { cancelRestore = null; return; }
        cancelRestore = after(1000 / fps, () => { cancelRestore = null; attempt(); });
      });
    };
    attempt();
  }

  /** Start the latest text once the batch in flight has ended. */
  function startPending() {
    if (!pending) return;
    pending = false;
    if (active) void tick();
  }

  /** @param {string} text */
  function set(text) {
    lines = wrapCaption(text, limits);
    // A frame of the previous text must not land after this one started.
    generation += 1;
    cancelRestoreLoop();
    stopTimers();
    active = true;
    renewable = true;
    cancelExpire = after(ttlMs, expire);
    if (rendering) {
      // One batch at a time: only the last text is remembered, and it starts
      // when the current batch finishes. A middle text is dropped unrendered.
      pending = true;
      return;
    }
    pending = false;
    void tick();
  }

  /** Give the screen back, but remember the text: speech may still start. */
  function expire() {
    if (!active) return;
    stopTimers();
    const mine = ++generation;
    pending = false;
    restore(mine);
  }

  /**
   * Restart the time a caption stays up. Speech synthesis can take longer than
   * the TTL before the first frame of audio is queued; renewing at that moment
   * gives the words the same time to be read as a reply with instant audio. If
   * the band already came down, the same text is shown again — unless a new
   * turn cleared it, which is what `renewable` distinguishes.
   */
  function renew() {
    if (!active) {
      if (!renewable || lines.length === 0) return;
      generation += 1;
      cancelRestoreLoop();
      active = true;
      cancelExpire = after(ttlMs, expire);
      pending = false;
      void tick();
      return;
    }
    cancelExpire?.();
    cancelExpire = after(ttlMs, expire);
  }

  function clear() {
    // A turn begins with no caption, whether or not the last one is still up.
    // The text must not be renewable after this, or a late reply frame from the
    // previous turn would put it back on the screen.
    renewable = false;
    // Nothing is up: the animator already owns the screen. A Brain that clears
    // after every turn must not repaint a raw frame over it.
    if (!active) return;
    stopTimers();
    const mine = ++generation;
    pending = false;
    restore(mine);
  }

  /**
   * The body left, but its screen socket can outlive it. Send one frame back
   * itself — the animation's last frame, or the fallback — instead of leaving
   * the caption frozen on a screen nobody is animating any more.
   */
  function stop() {
    stopTimers();
    renewable = false;
    const mine = ++generation;
    pending = false;
    restore(mine);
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
    // allSettled, not all: a failed size must not mark the batch done while
    // another size is still drawing, or the queued text would start a second
    // batch beside it.
    const results = await Promise.allSettled(sizes.map(async (size) => {
      const jpeg = await renderer.render(basePick ? basePick(sizeKey(size)) ?? null : null, size, lines);
      drawn.set(sizeKey(size), jpeg);
    }));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) {
      if (mine !== generation) {
        // A newer text is waiting; this failure belongs to the text it replaced.
        rendering = false;
        startPending();
        return;
      }
      rendering = false;
      const reason = /** @type {PromiseRejectedResult} */ (failed).reason;
      // A frame sharp cannot draw is not worth retrying every tick: say it
      // once and give the screen back to the animation.
      log(`caption: ${/** @type {Error} */ (reason)?.message ?? reason}`);
      clear();
      return;
    }
    if (mine !== generation) {
      rendering = false;
      startPending();
      return;
    }
    rendering = false;
    screen((key) => drawn.get(key) ?? basePick?.(key));
    scheduleTick();
  }

  return {
    /** Remember the animation's latest frame. Never sends: the caller does. */
    nextBase(pick) { base = pick; },
    set,
    renew,
    clear,
    stop,
    get active() { return active; },
  };
}
