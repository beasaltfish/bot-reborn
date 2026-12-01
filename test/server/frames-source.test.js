// A body's screen is named by `display.anims`. `pet` and `tarot` are the
// built-in frames; any other name is a plugin's own `frames/` directory, in the
// same manifest-plus-JPEG form the pet uses. These tests are the two halves of
// that promise: the loader records where the directory is, and
// `framesForBody` turns a body into the frames its screen draws.

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlugins } from '../../server/plugin-bodies.js';
import { framesForBody } from '../../server/screen/source.js';
import { TEMPLATES, bodyById, registerPlugins, resolveBody } from '../../core/bodies.js';
import { manifest } from '../fixtures/plugin.js';

/**
 * A plugin body that shows its own frames: the voice-only fixture with the
 * screen it needs and an `anims` name no built-in answers to.
 * @param {string} id
 * @param {string} [anims]
 * @returns {Record<string, unknown>}
 */
function screenManifest(id, anims = id) {
  return manifest(id, {
    capabilities: ['hear', 'speak', 'show'],
    channels: ['audio-in', 'audio-out', 'screen'],
    display: { anims },
  });
}

/**
 * A frames directory in the pet's on-disk form: a manifest with one size and
 * one animation, and the JPEGs it names. The bytes need not be a real image —
 * the loader only copies them, and the screen picks by size.
 * @param {string} dir
 * @param {number} [frames]
 * @returns {string}
 */
function writeFrames(dir, frames = 2) {
  mkdirSync(join(dir, '320x240', 'idle'), { recursive: true });
  for (let i = 0; i < frames; i++) {
    writeFileSync(join(dir, '320x240', 'idle', `${String(i).padStart(3, '0')}.jpg`), `frame-${i}`);
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    sizes: ['320x240'],
    anims: { idle: { fps: 8, loop: true, frames } },
  }));
  return dir;
}

/**
 * One plugin directory with one body, optionally with a `frames/` beside it.
 * `dir` names the folder on disk when it has to differ from the body's id.
 * @param {{ id: string, dir?: string, anims?: string, frames?: 'ok' | 'empty' | 'none' | 'file' }} spec
 * @param {import('node:test').TestContext} t
 * @returns {string} the plugins root
 */
function tempPlugin(spec, t) {
  const root = mkdtempSync(join(tmpdir(), 'frames-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, spec.dir ?? spec.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'body.json'), JSON.stringify(screenManifest(spec.id, spec.anims)));
  if (spec.frames === 'ok') writeFrames(join(dir, 'frames'));
  if (spec.frames === 'empty') {
    mkdirSync(join(dir, 'frames'));
    writeFileSync(join(dir, 'frames', 'manifest.json'), JSON.stringify({ sizes: ['320x240'], anims: {} }));
  }
  // A `frames` that is a file is not a directory to read: the loader leaves the
  // field alone rather than handing the resolver something it cannot open.
  if (spec.frames === 'file') writeFileSync(join(dir, 'frames'), 'not a directory');
  return root;
}

test('a plugin showing its own anims records the frames directory beside it', (t) => {
  const root = tempPlugin({ id: 'my-dog', frames: 'ok' }, t);
  const { bodies, problems } = loadPlugins(root);
  assert.deepEqual(problems, []);
  assert.equal(bodies['my-dog'].framesDir, join(root, 'my-dog', 'frames'));
});

test('the frames directory is the one that was read, not the declared id', (t) => {
  // The folder and the manifest disagree, which the loader allows: the frames
  // live beside the body.json that was read, so that is the directory used —
  // not `bodies/my-dog/`, which here belongs to a different body entirely.
  const root = tempPlugin({ id: 'my-dog', dir: 'my-dog-main', frames: 'ok' }, t);
  const sibling = writeFrames(join(root, 'my-dog', 'frames'));
  writeFileSync(join(sibling, '320x240', 'idle', '000.jpg'), 'sibling-0');
  const { bodies, problems } = loadPlugins(root);
  assert.deepEqual(problems, []);
  assert.equal(bodies['my-dog'].framesDir, join(root, 'my-dog-main', 'frames'));
  const frames = framesForBody(bodies['my-dog'], { log: () => {} });
  assert.deepEqual(
    /** @type {import('../../server/pet/frames.js').PetFrames} */ (frames?.frames).get('idle')?.bySize.get('320x240')?.map(String),
    ['frame-0', 'frame-1'],
  );
});

test('a `frames` path that is a file is not recorded', (t) => {
  const root = tempPlugin({ id: 'file-frames', frames: 'file' }, t);
  const { bodies, problems } = loadPlugins(root);
  assert.deepEqual(problems, []);
  assert.equal(bodies['file-frames'].framesDir, undefined);
});

test('a `frames` symlink is not recorded: the plugin may not point elsewhere', (t) => {
  const root = tempPlugin({ id: 'linked-frames', frames: 'none' }, t);
  // A directory exists, but outside the plugin's own folder.
  const elsewhere = writeFrames(join(root, 'elsewhere'));
  symlinkSync(elsewhere, join(root, 'linked-frames', 'frames'));
  const { bodies, problems } = loadPlugins(root);
  assert.deepEqual(problems, []);
  assert.equal(bodies['linked-frames'].framesDir, undefined);
});

test('a built-in default still records the candidate directory beside the body', (t) => {
  for (const anims of ['pet', 'tarot']) {
    const root = tempPlugin({ id: `shows-${anims}`, anims, frames: 'ok' }, t);
    const { bodies, problems } = loadPlugins(root);
    assert.deepEqual(problems, []);
    // The folder may be the target of a character's override to the plugin's
    // own source, so it is recorded even while the default is a built-in.
    assert.equal(bodies[`shows-${anims}`].framesDir, join(root, `shows-${anims}`, 'frames'));
    // But the effective built-in source is never displaced by it.
    const pet = new Map([['rest-lie', { fps: 8, loop: true, count: 1, bySize: new Map() }]]);
    const builtin = { pet, tarot: /** @type {any} */ ({}) };
    assert.equal(framesForBody(bodies[`shows-${anims}`], { builtin })?.kind, anims);
  }
});

test('a character may override a built-in plugin to that plugin’s own frames', (t) => {
  const root = tempPlugin({ id: 'default-pet', anims: 'pet', frames: 'ok' }, t);
  registerPlugins(loadPlugins(root).bodies);
  t.after(() => registerPlugins({}));
  // The plugin ships frames but draws the built-in dog by default. A character
  // that changes only the effective anims must still find those frames: that
  // is what the candidate directory recorded at load time is for.
  const resolved = resolveBody('char-dog', { template: 'default-pet', display: { anims: 'default-pet' } });
  assert.equal(resolved.framesDir, join(root, 'default-pet', 'frames'));
  const got = framesForBody(resolved, { log: () => {} });
  assert.equal(got?.kind, 'custom');
  assert.ok(/** @type {any} */ (got?.frames).get('idle'));
});

test('a custom anims name with no frames directory leaves framesDir undefined', (t) => {
  const root = tempPlugin({ id: 'no-frames', frames: 'none' }, t);
  const { bodies, problems } = loadPlugins(root);
  assert.deepEqual(problems, []);
  assert.equal(bodies['no-frames'].framesDir, undefined);
});

test('resolveBody carries the frames directory from the plugin base', (t) => {
  const root = tempPlugin({ id: 'my-dog', frames: 'ok' }, t);
  registerPlugins(loadPlugins(root).bodies);
  t.after(() => registerPlugins({}));
  assert.equal(bodyById('my-dog')?.framesDir, join(root, 'my-dog', 'frames'));
  // A character that follows the plugin gets the same directory, and the copy
  // is its own: editing it cannot change the registry's body.
  const resolved = resolveBody('char-dog', { template: 'my-dog' });
  assert.equal(resolved.framesDir, join(root, 'my-dog', 'frames'));
  resolved.framesDir = '/elsewhere';
  assert.equal(bodyById('my-dog')?.framesDir, join(root, 'my-dog', 'frames'));
});

test('framesForBody answers pet and tarot with the built-in frames', () => {
  /** @type {import('../../server/pet/frames.js').PetFrames} */
  const pet = new Map([['rest-lie', { fps: 8, loop: true, count: 1, bySize: new Map() }]]);
  const tarot = /** @type {import('../../server/tarot/frames.js').TarotFrames} */ ({
    sizes: [], fps: 0, shuffleCount: 0,
    back: () => undefined, backNarrow: () => undefined, shuffle: () => [], card: () => undefined,
  });
  const builtin = { pet, tarot };
  assert.deepEqual(framesForBody(TEMPLATES.pet, { builtin }), { kind: 'pet', frames: pet });
  assert.deepEqual(framesForBody(TEMPLATES.tarot, { builtin }), { kind: 'tarot', frames: tarot });
  // A built-in the caller did not load has no frames to hand back.
  assert.equal(framesForBody(TEMPLATES.pet, { builtin: {} }), null);
});

test('framesForBody loads a custom body from its framesDir', (t) => {
  const framesDir = writeFrames(join(mkdtempSync(join(tmpdir(), 'frames-source-')), 'frames'));
  t.after(() => rmSync(join(framesDir, '..'), { recursive: true, force: true }));
  const body = { ...TEMPLATES.pet, id: 'my-dog', display: { anims: 'my-dog' }, framesDir };
  const got = framesForBody(body, { log: () => {} });
  assert.equal(got?.kind, 'custom');
  const idle = /** @type {import('../../server/pet/frames.js').PetFrames} */ (got?.frames).get('idle');
  assert.equal(idle?.fps, 8);
  assert.equal(idle?.count, 2);
  assert.deepEqual(idle?.bySize.get('320x240')?.map(String), ['frame-0', 'frame-1']);
});

test('framesForBody caches by directory: a second ask reads nothing', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'frames-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const framesDir = writeFrames(join(root, 'frames'));
  const body = { ...TEMPLATES.pet, id: 'my-dog', display: { anims: 'my-dog' }, framesDir };
  const cache = new Map();
  const first = framesForBody(body, { cache, log: () => {} });
  assert.ok(/** @type {import('../../server/pet/frames.js').PetFrames} */ (first?.frames).size);
  // Removing the files proves the second answer came from the cache.
  rmSync(framesDir, { recursive: true, force: true });
  const second = framesForBody(body, { cache, log: () => { throw new Error('read the disk again'); } });
  assert.equal(second?.frames, first?.frames);
});

test('framesForBody answers null when the body names no source', () => {
  const quiet = { log: () => {} };
  assert.equal(framesForBody(TEMPLATES.none, quiet), null);
  assert.equal(framesForBody({ ...TEMPLATES.pet, display: undefined }, quiet), null);
  assert.equal(framesForBody({ ...TEMPLATES.pet, display: { caption: { lines: 1, maxChars: 20 } } }, quiet), null);
});

test('a custom name with no frames directory says so once and answers null', () => {
  // A folder that is missing (or was never there) is the author's mistake, not
  // an ordinary voice-only body: one line names the body whose screen is blank.
  const body = { ...TEMPLATES.pet, id: 'my-dog', display: { anims: 'my-dog' } };
  /** @type {string[]} */ const logged = [];
  const cache = new Map();
  const log = (/** @type {string} */ line) => logged.push(line);
  assert.equal(framesForBody(body, { cache, log }), null);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /no frames directory for my-dog/);
  assert.equal(framesForBody(body, { cache, log }), null);
  assert.equal(logged.length, 1, 'the second ask is answered from the cache');
});

test('a missing source is keyed by body identity and source name', () => {
  // After `resolveBody`, `body.id` is the character's own id: a line "for a"
  // names nothing the author can find. The source name is the log's subject,
  // and the cache adds the plugin identity (`template`): two characters
  // following one missing plugin share a line, while two plugins that declare
  // the same custom name do not hide each other.
  /** @type {string[]} */ const logged = [];
  const cache = new Map();
  const log = (/** @type {string} */ line) => logged.push(line);
  /** @param {string} id @param {string} template @param {string} anims */
  const named = (id, template, anims) => ({ ...TEMPLATES.pet, id, template, display: { anims } });

  assert.equal(framesForBody(named('a', 'ghost-dog', 'ghost-dog'), { cache, log }), null);
  assert.equal(framesForBody(named('b', 'ghost-dog', 'ghost-dog'), { cache, log }), null);
  assert.equal(logged.length, 1, 'one missing plugin is one line, whoever follows it');
  assert.match(logged[0], /no frames directory for ghost-dog/);

  assert.equal(framesForBody(named('c', 'other-dog', 'ghost-dog'), { cache, log }), null);
  assert.equal(logged.length, 2, 'two plugins with the same source name each report');
  assert.match(logged[1], /no frames directory for ghost-dog/);

  assert.equal(framesForBody(named('d', 'third-dog', 'third-dog'), { cache, log }), null);
  assert.equal(logged.length, 3, 'a different missing source is not hidden by the first');
  assert.match(logged[2], /no frames directory for third-dog/);
});

test('a loader that throws costs the screen, not the robot', () => {
  const body = { ...TEMPLATES.pet, id: 'my-dog', display: { anims: 'my-dog' }, framesDir: '/tmp/my-dog/frames' };
  /** @type {string[]} */ const logged = [];
  const cache = new Map();
  const load = () => { throw new Error('unreadable disk'); };
  assert.equal(framesForBody(body, { cache, log: (line) => logged.push(line), load }), null);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /cannot read .*my-dog/);
  // The failure is cached like any other miss: no second read, no second line.
  assert.equal(framesForBody(body, { cache, log: (line) => logged.push(line), load }), null);
  assert.equal(logged.length, 1);
});

test('an empty manifest is null and one line, and the cache keeps it quiet', (t) => {
  const root = tempPlugin({ id: 'empty-dog', frames: 'empty' }, t);
  const body = loadPlugins(root).bodies['empty-dog'];
  assert.ok(body.framesDir);
  /** @type {string[]} */ const logged = [];
  const cache = new Map();
  assert.equal(framesForBody(body, { cache, log: (line) => logged.push(line) }), null);
  assert.equal(logged.length, 1);
  assert.equal(framesForBody(body, { cache, log: (line) => logged.push(line) }), null);
  assert.equal(logged.length, 1, 'the second ask is answered from the cache');
});

test('a missing frames directory is null with one line, not a throw', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'frames-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const body = { ...TEMPLATES.pet, id: 'gone', display: { anims: 'gone' }, framesDir: join(root, 'gone', 'frames') };
  /** @type {string[]} */ const logged = [];
  assert.equal(framesForBody(body, { log: (line) => logged.push(line) }), null);
  assert.equal(logged.length, 1);
  // The loader's own line says which directory had nothing to read.
  assert.match(logged[0], /no frames in/);
});
