// The pet's animations as the brain sees them: a manifest plus JPEGs on disk
// (pet screen spec §7). Loaded once at startup and shared by every robot, the
// way server/sounds is — the frames are the same dog for every character.
//
// A plugin body may bring a directory in the same form. That directory is data
// an author wrote, so every name and every path is checked here: a manifest
// cannot climb out of its frames directory, no path component may be a symlink,
// and a directory where a JPEG should be is not a frame.

import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * One animation, rendered for every size the screen table mentions. `count` is
 * the number of frames the animator walks through; `bySize` holds the same
 * frame at the same index for each panel (multi-screen spec §4).
 * @typedef {{ fps: number, loop: boolean, count: number, bySize: Map<string, Buffer[]> }} PetAnim
 * @typedef {Map<string, PetAnim>} PetFrames
 * A screen asks for its own size; a size with no frames is undefined, and the
 * screen stays blank rather than the robot falling over.
 * @typedef {(size: string) => Buffer | undefined} FramePick
 */

/**
 * The connection-time budget for one frame set, counted in directory and file
 * lookups — not only the files that happened to read successfully. A manifest
 * full of missing frames must still stop the synchronous work (and its logs) at
 * a known bound. The repository's built-in dog is bigger than this and is
 * loaded at boot with its own ceiling (server/main.js); a custom source gets the
 * plugin cap. `MAX_FRAME_SIZES` keeps the manifest's own list from being a
 * second unbounded loop.
 */
export const MAX_FRAME_FILES = 200;
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const MAX_FRAME_SIZES = 32;

/** A panel directory name: two positive integers and an `x`. */
const SIZE = /^\d+x\d+$/;
/** An animation directory name: lowercase, digits and dashes. */
const ANIM = /^[a-z0-9][a-z0-9-]*$/;
/** A frame file name: three digits and `.jpg`, as `pet:render` writes it. */
const FRAME = /^\d{3}\.jpg$/;

/** @param {number} i @returns {string} */
const frameName = (i) => `${String(i).padStart(3, '0')}.jpg`;

/** @param {string} root @param {string} path */
function inside(root, path) {
  return path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/**
 * A real directory inside `root`, or null. `lstat` rejects a symlink component
 * (the size and animation directories are checked one by one), and the real
 * path is checked again so a link that still slips through cannot point outside
 * the frames root.
 * @param {string} root an absolute, resolved directory
 * @param {string} path
 * @returns {string | null}
 */
function realDir(root, path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return null;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
  let real;
  try {
    real = realpathSync(path);
  } catch {
    return null;
  }
  return inside(root, real) ? real : null;
}

/**
 * A real regular file inside `root`, or null. Symlinks are rejected even when
 * they point inside the root: a frame is the file the author shipped, not a
 * link to another one. A path that resolves outside `root` is refused too.
 * @param {string} root an absolute, resolved directory
 * @param {string} path
 * @returns {{ path: string, size: number } | null}
 */
function realFile(root, path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return null;
  let real;
  try {
    real = realpathSync(path);
  } catch {
    return null;
  }
  return inside(root, real) ? { path: real, size: stat.size } : null;
}

/**
 * A missing directory is not an error: a character set to `pet` with no frames
 * still connects and still barks, it just has nothing to show. One log line
 * says which directory was empty and the robot carries on (spec §4.4).
 * @param {string} dir
 * @param {(line: string) => void} [log]
 * @param {{ maxFiles?: number, maxBytes?: number }} [budget]
 *   The lookup and byte ceilings for this read. Defaults are the plugin cap;
 *   server/main.js raises them for the trusted built-in set.
 * @returns {PetFrames}
 */
// The default logger is the console, not a no-op: server/main.js loads the
// frames without one, and the line that says "run npm run pet:render" is the
// only thing that turns a blank screen into a fix.
export function loadPetFrames(
  dir,
  log = console.log,
  { maxFiles = MAX_FRAME_FILES, maxBytes = MAX_FRAME_BYTES } = {},
) {
  /** @type {PetFrames} */ const frames = new Map();
  /** @type {any} */
  let manifest;
  let root;
  try {
    root = realpathSync(dir);
  } catch {
    log(`pet: no frames in ${dir} — the screen will stay blank`);
    return frames;
  }

  // Every directory and file lookup spends one unit before it touches the
  // disk, so a manifest that names thousands of missing frames is bounded in
  // both work and log lines. The manifest itself is the first lookup.
  let lookups = 0;
  let bytes = 0;
  /** @param {string} reason @returns {PetFrames} */
  const refuse = (reason) => {
    log(`pet: ${dir} is over the frame budget (${reason}) — the screen will stay blank`);
    return new Map();
  };
  const spend = () => {
    lookups += 1;
    return lookups <= maxFiles;
  };

  if (!spend()) return refuse(`more than ${maxFiles} lookups`);
  const manifestFile = realFile(root, join(root, 'manifest.json'));
  if (!manifestFile) {
    log(`pet: no frames in ${dir} — the screen will stay blank`);
    return frames;
  }
  if (manifestFile.size > maxBytes) return refuse(`more than ${maxBytes} bytes`);
  bytes = manifestFile.size;
  try {
    manifest = JSON.parse(readFileSync(manifestFile.path, 'utf8'));
  } catch {
    log(`pet: no frames in ${dir} — the screen will stay blank`);
    return frames;
  }

  // A manifest without `sizes` predates the screen table: its frames sit one
  // directory up and every read below would miss. One line, not one per anim.
  const sizes = manifest?.sizes;
  if (!Array.isArray(sizes) || sizes.length === 0) {
    log('pet: frames are from before screen sizes — run npm run pet:render');
    return frames;
  }
  if (sizes.length > MAX_FRAME_SIZES) {
    log(`pet: ${sizes.length} sizes is more than ${MAX_FRAME_SIZES} — the frame set is refused`);
    return frames;
  }
  /** @type {Set<string>} */ const sizeKeys = new Set();
  for (const size of sizes) {
    if (typeof size !== 'string' || !SIZE.test(size)) {
      // A name such as `../secret` or an absolute path is not a panel. The
      // whole manifest is refused rather than reading one directory outside
      // the set and ignoring the rest: the author's intent is not knowable.
      log(`pet: ${String(size)} is not a screen size — the frame set is refused`);
      return frames;
    }
    sizeKeys.add(size);
  }

  // The size directories are checked once, before any animation. A symlinked
  // size is refused with the whole set: every animation would be missing one
  // column anyway.
  /** @type {Map<string, string>} */ const realSizes = new Map();
  for (const size of sizeKeys) {
    if (!spend()) return refuse(`more than ${maxFiles} lookups`);
    const real = realDir(root, join(root, size));
    if (!real) {
      log(`pet: ${size} is not a directory in ${dir} — the frame set is refused`);
      return frames;
    }
    realSizes.set(size, real);
  }

  for (const [name, anim] of Object.entries(manifest?.anims ?? {})) {
    const a = /** @type {any} */ (anim);
    if (!ANIM.test(name)) {
      // `../evil` or an absolute name would be joined into a path; one bad
      // animation is left out, and the rest of the set still has a chance.
      log(`pet: ${name} is not an animation name — it is left out`);
      continue;
    }
    const count = Number(a?.frames);
    const fps = Number(a?.fps);
    if (!Number.isInteger(count) || count < 1 || !(fps > 0)) {
      log(`pet: ${name} has no usable fps/frames in the manifest`);
      continue;
    }
    /** @type {Map<string, Buffer[]>} */ const bySize = new Map();
    let complete = true;
    for (const [size, realSize] of realSizes) {
      if (!spend()) return refuse(`more than ${maxFiles} lookups`);
      const realAnim = realDir(root, join(realSize, name));
      if (!realAnim) {
        // Half an animation would stutter every time it played; leaving it out
        // means the animator ignores that pose and logs it once. A symlink at
        // any component reads as missing on purpose.
        log(`pet: ${name} is not a directory under ${size} — the animation is left out`);
        complete = false;
        break;
      }
      /** @type {Buffer[]} */ const jpegs = [];
      for (let i = 0; i < count; i++) {
        const file = frameName(i);
        if (!FRAME.test(file)) {
          log(`pet: ${join(size, name, file)} is not a frame name — the animation is left out`);
          complete = false;
          break;
        }
        if (!spend()) return refuse(`more than ${maxFiles} lookups`);
        const found = realFile(root, join(realAnim, file));
        if (!found) {
          log(`pet: ${name} is missing ${join(size, name, file)} — the animation is left out`);
          complete = false;
          break;
        }
        if (bytes + found.size > maxBytes) {
          return refuse(`more than ${maxBytes} bytes`);
        }
        let jpeg;
        try {
          jpeg = readFileSync(found.path);
        } catch {
          log(`pet: ${name} is missing ${join(size, name, file)} — the animation is left out`);
          complete = false;
          break;
        }
        bytes += jpeg.length;
        jpegs.push(jpeg);
      }
      if (!complete) break;
      bySize.set(size, jpegs);
    }
    // One size short means the animation cannot play on every screen at the
    // same moment, so none of them gets it.
    if (complete) frames.set(name, { fps, loop: a.loop === true, count, bySize });
  }
  return frames;
}
