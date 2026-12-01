// The pet's animations as the brain sees them: a manifest plus JPEGs on disk
// (pet screen spec §7). Loaded once at startup and shared by every robot, the
// way server/sounds is — the frames are the same dog for every character.
//
// A plugin body may bring a directory in the same form. That directory is data
// an author wrote, so every name and every path is checked here: a manifest
// cannot climb out of its frames directory, and a symlink or a directory where
// a JPEG should be is not a frame.

import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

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
 * The connection-time budget for one frame set. A plugin's frames are read
 * synchronously inside the body's connection callback, so a manifest that asks
 * for thousands of files must be refused rather than stall the brain. The
 * repository's built-in dog is bigger than this and is loaded at boot with its
 * own ceiling (server/main.js); a custom source gets the plugin cap.
 */
export const MAX_FRAME_FILES = 200;
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** A panel directory name: two positive integers and an `x`. */
const SIZE = /^\d+x\d+$/;
/** An animation directory name: lowercase, digits and dashes. */
const ANIM = /^[a-z0-9][a-z0-9-]*$/;
/** A frame file name: three digits and `.jpg`, as `pet:render` writes it. */
const FRAME = /^\d{3}\.jpg$/;

/** @param {number} i @returns {string} */
const frameName = (i) => `${String(i).padStart(3, '0')}.jpg`;

/**
 * A regular file inside `root`, or null. Symlinks are not followed and are not
 * frames: a plugin could otherwise point a frame at any file the brain can
 * read. A path that resolves outside `root` is refused the same way.
 * @param {string} root an absolute, resolved directory
 * @param {...string} parts path segments below it
 * @returns {{ path: string, size: number } | null}
 */
function regularFile(root, ...parts) {
  const path = resolve(root, ...parts);
  const inside = root.endsWith(sep) ? root : `${root}${sep}`;
  if (!path.startsWith(inside)) return null;
  try {
    const stat = lstatSync(path);
    return stat.isFile() && !stat.isSymbolicLink() ? { path, size: stat.size } : null;
  } catch {
    return null;
  }
}

/**
 * A missing directory is not an error: a character set to `pet` with no frames
 * still connects and still barks, it just has nothing to show. One log line
 * says which directory was empty and the robot carries on (spec §4.4).
 * @param {string} dir
 * @param {(line: string) => void} [log]
 * @param {{ maxFiles?: number, maxBytes?: number }} [budget]
 *   The file and byte ceilings for this read. Defaults are the plugin cap;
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
  const root = resolve(dir);
  const manifestFile = regularFile(root, 'manifest.json');
  if (!manifestFile) {
    log(`pet: no frames in ${dir} — the screen will stay blank`);
    return frames;
  }
  /** @param {string} reason @returns {PetFrames} */
  const refuse = (reason) => {
    log(`pet: ${dir} is over the frame budget (${reason}) — the screen will stay blank`);
    return new Map();
  };
  let files = 1;
  let bytes = manifestFile.size;
  // The manifest itself is one file and part of the same budget: a giant one
  // is refused before it is parsed, not after it has been read.
  if (files > maxFiles || bytes > maxBytes) {
    return refuse(`more than ${maxFiles} files or ${maxBytes} bytes`);
  }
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
  /** @type {string[]} */ const sizeKeys = [];
  for (const size of sizes) {
    if (typeof size !== 'string' || !SIZE.test(size)) {
      // A name such as `../secret` or an absolute path is not a panel. The
      // whole manifest is refused rather than reading one directory outside
      // the set and ignoring the rest: the author's intent is not knowable.
      log(`pet: ${String(size)} is not a screen size — the frame set is refused`);
      return frames;
    }
    if (!sizeKeys.includes(size)) sizeKeys.push(size);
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
    for (const size of sizeKeys) {
      /** @type {Buffer[]} */ const jpegs = [];
      for (let i = 0; i < count; i++) {
        const file = frameName(i);
        if (!FRAME.test(file)) {
          log(`pet: ${join(size, name, file)} is not a frame name — the animation is left out`);
          complete = false;
          break;
        }
        const found = regularFile(root, size, name, file);
        if (!found) {
          // Half an animation would stutter every time it played; leaving it out
          // means the animator ignores that pose and logs it once. A symlink or
          // a directory at the frame's path reads as missing on purpose.
          log(`pet: ${name} is missing ${join(size, name, file)} — the animation is left out`);
          complete = false;
          break;
        }
        if (files + 1 > maxFiles || bytes + found.size > maxBytes) {
          return refuse(`more than ${maxFiles} files or ${maxBytes} bytes`);
        }
        let jpeg;
        try {
          jpeg = readFileSync(found.path);
        } catch {
          log(`pet: ${name} is missing ${join(size, name, file)} — the animation is left out`);
          complete = false;
          break;
        }
        files += 1;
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
