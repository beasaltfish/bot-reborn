// Where a body's screen comes from. `display.anims` names either a built-in
// renderer (`pet`, `tarot`) or, on a plugin body, its own `frames/` directory
// loaded with the pet's format. This module is the one place that turns a body
// into the frames it draws, so the brain never reads a path on its own.
//
// A screen source is optional the way the screen is: no display, a name with no
// directory, or a directory with no usable manifest all read as "nothing to
// draw". The robot keeps running and the screen stays blank; the log says why
// once, which is the only thing that turns a blank screen into a fix.

import { loadPetFrames } from '../pet/frames.js';

/**
 * The frames one body draws: which kind of source answered, and the frames
 * themselves. The kind is what the robot branches on; the frames are the
 * pet animator's shape, because a custom source is a pet-format directory.
 * @typedef {{
 *   kind: 'pet' | 'tarot' | 'custom',
 *   frames: import('../pet/frames.js').PetFrames | import('../tarot/frames.js').TarotFrames,
 * }} FrameSource
 */

/**
 * The frames a body's screen draws, or null when it draws nothing.
 *
 * `pet` and `tarot` come from `builtin`, which the caller loads once at startup
 * (the frames are the same for every character). Any other `anims` name is a
 * plugin's own frames, read from `body.framesDir` — the loader sets that only
 * for a directory it found itself, so this never opens a path a manifest chose.
 *
 * The cache is by directory because that is the unit the loader reads: two
 * characters following the same plugin share one copy of its frames, and a
 * directory that failed is remembered as a failure so a reconnect does not
 * print the same line again. A custom name with no directory is remembered the
 * same way, under the body's own key. Pass the same map across calls to get
 * that; the default is a fresh one, which is right for a single question.
 * @param {import('../../core/bodies.js').Body | undefined} body
 * @param {{
 *   cache?: Map<string, FrameSource | null>,
 *   builtin?: { pet?: import('../pet/frames.js').PetFrames, tarot?: import('../tarot/frames.js').TarotFrames },
 *   log?: (line: string) => void,
 *   load?: (dir: string, log?: (line: string) => void) => import('../pet/frames.js').PetFrames,
 * }} [options]
 * @returns {FrameSource | null}
 */
export function framesForBody(body, { cache = new Map(), builtin = {}, log = console.log, load = loadPetFrames } = {}) {
  const anims = body?.display?.anims;
  if (typeof anims !== 'string' || anims === '') return null;

  // A built-in name never consults `framesDir`: a body set to `pet` draws the
  // dog even if it also ships a directory, and a built-in nobody loaded has no
  // frames to hand back.
  if (anims === 'pet' || anims === 'tarot') {
    const frames = builtin[anims];
    return frames ? { kind: anims, frames } : null;
  }

  const dir = body?.framesDir;
  // A name the loader found no directory for is still worth one line: without
  // it the screen is blank for no stated reason, and the author is left
  // guessing whether the manifest or the folder is wrong. The name is the
  // source the author chose (`display.anims`, which is `anims` here), not the
  // body id: `resolveBody` replaces that with the character's own id, and
  // "no frames directory for a" names nothing the author can search for. The
  // key adds the body identity (`template`, the plugin's id), because two
  // plugins may declare the same custom source name: each is its own missing
  // directory, and neither may suppress the other's line. Two characters
  // following one plugin still share their line, and the text names the source
  // the author can search for.
  const what = anims || body?.template || body?.id || 'unnamed source';
  const identity = body?.template ?? body?.id ?? 'unnamed body';
  const missingKey = `no-frames:${identity}:${what}`;
  if (typeof dir !== 'string' || dir === '') {
    if (!cache.has(missingKey)) {
      log(`screen: no frames directory for ${what} — the screen will stay blank`);
      cache.set(missingKey, null);
    }
    return null;
  }
  // A cached miss is still an answer: the directory was read once and there was
  // nothing to draw, so asking again must not re-read it nor log twice.
  if (cache.has(dir)) return cache.get(dir) ?? null;

  /** @type {FrameSource | null} */
  let source = null;
  // `loadPetFrames` logs its own line for a missing or pre-sizes manifest; the
  // wrapper is only there to know whether it said anything, so a manifest that
  // is well-formed but empty still gets one line instead of silent blankness.
  let said = false;
  const once = (/** @type {string} */ line) => {
    said = true;
    log(line);
  };
  try {
    const frames = load(dir, once);
    if (frames.size > 0) source = { kind: 'custom', frames };
    else if (!said) log(`screen: ${dir} has no animations — the screen will stay blank`);
  } catch {
    // Reading JPEGs cannot throw past `loadPetFrames` today, but a source that
    // fails must cost the screen, not the robot: one line and no frames.
    log(`screen: cannot read ${dir} — the screen will stay blank`);
  }

  cache.set(dir, source);
  return source;
}
