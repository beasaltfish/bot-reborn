// Plugin bodies come from disk: one directory per plugin under
// `~/.bot-reborn/bodies/`, and a `body.json` inside it. The manifest is data —
// a label, the parts it expects on the bench, the pins it may touch, and the
// commands it offers — and this module is where that data is believed or
// refused. A refused plugin never reaches `core/bodies.js`, so the rest of the
// program only ever sees bodies that passed.
//
// Nothing here can make the brain start: a typo in somebody's plugin is a line
// in the log, not a crash. That is why every step is wrapped and why a missing
// plugin directory reads the same as an empty one — most installs have none.

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerPlugins } from '../core/bodies.js';
import { TEMPLATES, bodyProblem } from '../core/bodies.js';
import { bodyFrom, manifestProblem, normalizeManifest } from '../core/plugin-manifest.js';

// The manifest rules live in `core/plugin-manifest.js` because a module is a
// plugin too. Re-exported here so the loader stays the one import a caller
// needs when it is reading, judging or writing a plugin manifest.
export {
  bodyFrom,
  commandsProblem,
  manifestProblem,
  normalizeManifest,
  resourcesProblem,
} from '../core/plugin-manifest.js';

/** The one file a plugin must have. `preview.svg` and anything else are extra. */
const BODY_FILE = 'body.json';

/**
 * Parse and validate one manifest. The file may be the v1 flat shape or the v2
 * sections; it is normalized once, in memory, before anything is judged, and
 * the disk is never rewritten on a read — an installed module keeps working
 * without a migration pass. The returned body is also put through
 * `bodyProblem`, so a plugin cannot be the one place a body slips past the
 * rules the templates keep. The manifest travels back with it, in the v2
 * sections and naming only what the file declared: the admin page edits the
 * whole file, and a field it never received cannot be saved.
 * @param {string} raw
 * @returns {{ body: import('../core/bodies.js').Body, manifest: Record<string, any> } | { problem: string }}
 */
function readPlugin(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { problem: `${BODY_FILE} is not JSON` };
  }
  const read = normalizeManifest(parsed);
  if ('problem' in read) return { problem: read.problem };
  const manifest = read.manifest;
  const problem = manifestProblem(manifest);
  if (problem) return { problem };
  const body = bodyFrom(manifest);
  const refused = bodyProblem(body);
  if (refused) return { problem: refused };
  // `normalizeManifest` fills the voice-only hardware when the file said
  // nothing. Those defaults are the brain's, not the author's: the admin page
  // saves the file back, so the copy it receives names only what the file
  // declared. (A save still normalizes on the way in, as it always did.)
  const hardware = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (/** @type {Record<string, any>} */ (parsed).hardware ?? parsed)
    : {};
  for (const key of /** @type {const} */ (['capabilities', 'ways', 'channels'])) {
    if (hardware[key] === undefined) delete manifest.hardware[key];
  }
  return { body, manifest };
}

/**
 * The `frames/` directory beside a plugin body, when the plugin ships one.
 *
 * The directory is `frames/` inside the plugin's own directory — beside the
 * `body.json` that was just read. The path is built from the loader's root and
 * the directory entry `readdirSync` returned, never from a path in the
 * manifest: a name in a file cannot climb out of the plugin's directory, and a
 * plugin cannot point the brain at somebody else's files. The declared id is
 * deliberately not used: a folder named differently from its id keeps the
 * frames that sit in it, where they are.
 *
 * This is a candidate, not a decision: a plugin whose default `display.anims`
 * is `pet` or `tarot` may still ship frames so a character can override the
 * source to the plugin's own name. `framesForBody` consults the directory only
 * when the effective anims is that custom name, so the built-in renderers are
 * never displaced by a folder.
 *
 * `lstatSync` rather than `statSync`: a `frames` symlink is not the plugin's
 * own directory, and following it would let a plugin reach outside its folder.
 * A missing directory is the ordinary case, so it is silence, not a problem.
 * @param {string} root the plugins directory
 * @param {string} directory the one directory entry this body was read from
 * @returns {string | undefined}
 */
function displayFramesDir(root, directory) {
  // `readdirSync` hands back one path segment per entry; the check is here so a
  // caller that reaches this helper some other way cannot join a path.
  if (typeof directory !== 'string' || directory === '' || directory === '.' || directory === '..'
    || directory.includes('/') || directory.includes('\\')) {
    return undefined;
  }
  const framesDir = join(root, directory, 'frames');
  try {
    const entry = lstatSync(framesDir);
    return entry.isDirectory() && !entry.isSymbolicLink() ? framesDir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The manifest each loaded plugin came from, by body id: sectioned for the
 * page, but only fields the file declared. Kept beside the resolved bodies
 * because the admin page saves a plugin back and must not lose what a `Body`
 * does not carry as written (behaviors, ending, adoptable, display,
 * constraints). Rebuilt on every `loadPlugins`, so a removed plugin leaves
 * nothing behind.
 * @type {Map<string, Record<string, any>>}
 */
const MANIFESTS = new Map();

/**
 * The manifests the loader last read. A copy: a caller cannot edit the file
 * this brain will write on the next save.
 * @returns {Record<string, Record<string, any>>}
 */
export function pluginManifests() {
  // A real copy, not just a new map: the values are the file the brain may
  // write on the next save, so sharing a nested `hardware` or `tools` object
  // would let a caller edit it without writing anything.
  return Object.fromEntries(
    [...MANIFESTS].map(([id, manifest]) => [id, structuredClone(manifest)]),
  );
}

/**
 * Every plugin under `dir`, and a line for every one that was refused.
 *
 * Only one level deep: a subdirectory is a plugin if it has a `body.json`, and
 * anything else in `dir` is somebody's stray file, not an error. A duplicate id
 * or a plugin that would shadow a template is refused rather than allowed to
 * change what an existing body means.
 * @param {string} dir
 * @returns {{ bodies: Record<string, import('../core/bodies.js').Body>, problems: string[] }}
 */
export function loadPlugins(dir) {
  /** @type {Record<string, import('../core/bodies.js').Body>} */
  const bodies = {};
  /** @type {string[]} */
  const problems = [];
  // This read is the whole plugin set: a body that is no longer on disk must
  // not keep a manifest that the next save could write back to life.
  MANIFESTS.clear();

  /** @type {import('node:fs').Dirent[]} */
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    // No plugin directory is the normal case, not a problem to report.
    if (code === 'ENOENT' || code === 'ENOTDIR') return { bodies, problems };
    return { bodies, problems: [`plugin ${dir}: cannot read the plugin directory`] };
  }

  // Sorted so the log reads the same on every boot, whatever the filesystem
  // hands back.
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = entry.name;
    let raw;
    try {
      raw = readFileSync(join(dir, directory, BODY_FILE), 'utf8');
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      // A directory with no body.json is not a plugin; skip it in silence.
      if (code === 'ENOENT') continue;
      problems.push(`plugin ${directory}: cannot read ${BODY_FILE}`);
      continue;
    }

    const read = readPlugin(raw);
    if ('problem' in read) {
      problems.push(`plugin ${directory}: ${read.problem}`);
      continue;
    }
    if (Object.hasOwn(TEMPLATES, read.body.id)) {
      problems.push(`plugin ${directory}: ${read.body.id} is a built-in body, and a plugin may not take its name`);
      continue;
    }
    if (Object.hasOwn(bodies, read.body.id)) {
      problems.push(`plugin ${directory}: ${read.body.id} is already loaded`);
      continue;
    }
    // The screen's candidate directory is recorded at load time, so the brain
    // never has to guess a path from a manifest's `display.anims` name. The
    // directory read is the anchor, not the declared id: they can differ. The
    // resolver decides whether the effective anims is a custom source.
    const framesDir = displayFramesDir(dir, directory);
    if (framesDir) read.body.framesDir = framesDir;
    bodies[read.body.id] = read.body;
    MANIFESTS.set(read.body.id, read.manifest);
  }

  return { bodies, problems };
}

/**
 * Write a body a person made on the bench: their manifest, under an id of their
 * choosing, registered at once. A template's name is not theirs to take (it
 * would change what every character following that template means), and a body
 * with no example action is a body the model has no tool for — both refused with
 * the sentence the page shows.
 *
 * The write is one file, `bodies/<id>/body.json`, and it goes through the same
 * `normalizeManifest` and `manifestProblem` as the loader: a saved body cannot
 * be one that will not load. What is written is the normalized v2 file — the
 * sections a person can read, not the flat keys a v1 file happens to carry.
 * @param {any} manifest
 * @param {{ bodiesDir: string, modulesDir?: string }} options
 * @returns {{ id: string } | { error: string }}
 */
export function saveBody(manifest, { bodiesDir, modulesDir = join(bodiesDir, '..', 'modules') }) {
  // Normalize before anything is judged: the id, the examples and the bytes on
  // disk are all the one shape, whatever the caller posted.
  const read = normalizeManifest(manifest);
  if ('problem' in read) return { error: read.problem };
  const body = read.manifest;
  const id = body.id;
  if (Object.hasOwn(TEMPLATES, id)) {
    return { error: `${String(id)} is a built-in body; save under a new id` };
  }
  // The repository's copy is the truth for a shipped module: a save that took
  // its id would be overwritten by the next install, and the person's edit would
  // vanish with no message.
  if (typeof id === 'string' && /^[a-z][a-z0-9_-]*$/.test(id)
    && existsSync(join(modulesDir, id, 'module.json'))) {
    return { error: `${id} ships in the repository; save under a new id` };
  }
  const problem = manifestProblem(body);
  if (problem) return { error: problem };
  const examples = Array.isArray(body.tools.examples) ? body.tools.examples : [];
  if (examples.length === 0) {
    return { error: 'a body needs at least one example action, or the model has no tool for it' };
  }
  // Never over a body that is already there: an installed module is the
  // repository's copy of the truth, and an edit of it belongs under a new name.
  const dir = join(bodiesDir, id);
  if (existsSync(join(dir, 'body.json'))) {
    return { error: `a body called ${id} already exists; save under a new id` };
  }
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'body.json'), `${JSON.stringify(body, null, 2)}\n`);
  } catch {
    // A full disk or a path that is a file is the person's problem to fix, not
    // the brain's to die of: the caller turns this into a sentence.
    return { error: `could not write ${id}; check that ${bodiesDir} is writable` };
  }
  registerPlugins(loadPlugins(bodiesDir).bodies);
  return { id };
}
