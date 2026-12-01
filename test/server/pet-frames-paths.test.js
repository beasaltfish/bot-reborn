// A custom frame set is author-written data. Every name in it is a path
// segment on the brain's disk, so the loader validates the size key, the anim
// name and the frame name, resolves the final path inside the frames directory,
// and reads only regular files. A symlink is not a frame, and a directory where
// a JPEG should be is not one either.

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_FRAME_BYTES, MAX_FRAME_FILES, MAX_FRAME_SIZES, loadPetFrames,
} from '../../server/pet/frames.js';

/**
 * A frames directory with one valid animation unless a test overwrites it.
 * @param {import('node:test').TestContext} t
 * @returns {string}
 */
function framesDir(t) {
  const root = mkdtempSync(join(tmpdir(), 'pet-frames-paths-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'frames');
  mkdirSync(join(dir, '320x240', 'idle'), { recursive: true });
  writeFileSync(join(dir, '320x240', 'idle', '000.jpg'), 'frame-0');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    sizes: ['320x240'],
    anims: { idle: { fps: 8, loop: true, frames: 1 } },
  }));
  return dir;
}

/** @param {string} dir @param {any} manifest */
function manifest(dir, manifest) {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
}

test('the exported budget is the plugin cap, not the built-in set', () => {
  assert.equal(MAX_FRAME_FILES, 200);
  assert.equal(MAX_FRAME_BYTES, 8 * 1024 * 1024);
  assert.equal(MAX_FRAME_SIZES, 32);
});

test('a size key that climbs out of the frames directory is refused', (t) => {
  const dir = framesDir(t);
  // `../secret` would resolve beside `frames/`; the panel-name rule refuses it
  // before any path is joined.
  manifest(dir, { sizes: ['../secret'], anims: { idle: { fps: 8, loop: true, frames: 1 } } });
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /not a screen size/);
});

test('an absolute size key is refused', (t) => {
  const dir = framesDir(t);
  const absolute = join(tmpdir(), 'somewhere-else');
  manifest(dir, { sizes: [absolute], anims: { idle: { fps: 8, loop: true, frames: 1 } } });
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0);
  assert.match(logged[0], /not a screen size/);
});

test('an anim name that climbs out of the frames directory is left out', (t) => {
  const dir = framesDir(t);
  // The frames sit one level above the set, where a traversal would land.
  mkdirSync(join(dir, '..', 'secret'), { recursive: true });
  writeFileSync(join(dir, '..', 'secret', '000.jpg'), 'secret');
  manifest(dir, {
    sizes: ['320x240'],
    anims: { '../../secret': { fps: 8, loop: true, frames: 1 } },
  });
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /not an animation name/);
});

test('a symlinked frame is not read, even when its target is a real file', (t) => {
  const dir = framesDir(t);
  const target = join(dir, '..', 'outside.jpg');
  writeFileSync(target, 'not this frame');
  rmSync(join(dir, '320x240', 'idle', '000.jpg'));
  symlinkSync(target, join(dir, '320x240', 'idle', '000.jpg'));
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0, 'a symlink is not a frame');
  assert.equal(logged.length, 1);
  assert.match(logged[0], /is missing/);
});

test('a symlinked frame inside the root is still refused', (t) => {
  const dir = framesDir(t);
  const target = join(dir, '320x240', 'idle', 'real.jpg');
  writeFileSync(target, 'looks like a frame');
  rmSync(join(dir, '320x240', 'idle', '000.jpg'));
  // The target is inside the frames root, so a lexical containment check would
  // pass; the frame itself is still a link, not the file the author shipped.
  symlinkSync(target, join(dir, '320x240', 'idle', '000.jpg'));
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0, 'a symlink is not a frame even inside the root');
  assert.equal(logged.length, 1);
  assert.match(logged[0], /is missing/);
});

test('a symlinked size directory refuses the whole set', (t) => {
  const dir = framesDir(t);
  const elsewhere = join(dir, '..', 'elsewhere');
  mkdirSync(join(elsewhere, 'idle'), { recursive: true });
  writeFileSync(join(elsewhere, 'idle', '000.jpg'), 'frame-0');
  rmSync(join(dir, '320x240'), { recursive: true, force: true });
  symlinkSync(elsewhere, join(dir, '320x240'));
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /not a directory/);
});

test('a symlinked animation directory leaves the animation out', (t) => {
  const dir = framesDir(t);
  const elsewhere = join(dir, '..', 'anim-elsewhere');
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(elsewhere, '000.jpg'), 'frame-0');
  rmSync(join(dir, '320x240', 'idle'), { recursive: true, force: true });
  symlinkSync(elsewhere, join(dir, '320x240', 'idle'));
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /not a directory under/);
});

test('a directory where a frame belongs leaves the animation out', (t) => {
  const dir = framesDir(t);
  rmSync(join(dir, '320x240', 'idle', '000.jpg'));
  mkdirSync(join(dir, '320x240', 'idle', '000.jpg'));
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /is missing/);
});

test('a set over the lookup budget is refused with one line', (t) => {
  const dir = framesDir(t);
  writeFileSync(join(dir, '320x240', 'idle', '001.jpg'), 'frame-1');
  manifest(dir, { sizes: ['320x240'], anims: { idle: { fps: 8, loop: true, frames: 2 } } });
  /** @type {string[]} */ const logged = [];
  // The manifest and the size directory already fill a two-lookup budget; the
  // animation directory is the lookup that trips it.
  const frames = loadPetFrames(dir, (line) => logged.push(line), { maxFiles: 2 });
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /over the frame budget/);
});

test('a manifest of missing frames spends the lookup budget and stops', (t) => {
  const dir = framesDir(t);
  rmSync(join(dir, '320x240', 'idle', '000.jpg'));
  // A hundred animations whose frames are all missing: without an attempt
  // budget this would do hundreds of synchronous lstats and lines.
  /** @type {Record<string, any>} */ const anims = {};
  for (let i = 0; i < 100; i++) anims[`a${i}`] = { fps: 8, loop: true, frames: 1 };
  manifest(dir, { sizes: ['320x240'], anims });
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line), { maxFiles: 6 });
  assert.equal(frames.size, 0);
  assert.match(logged[logged.length - 1], /over the frame budget/);
  // Missing-frame lines before the cap are bounded by the same budget.
  assert.ok(logged.length <= 6, `expected a bounded log, got ${logged.length} lines`);
});

test('a sizes list longer than the cap is refused before any directory read', (t) => {
  const dir = framesDir(t);
  const sizes = Array.from({ length: MAX_FRAME_SIZES + 1 }, (_, i) => `10${i}x20${i}`);
  manifest(dir, { sizes, anims: { idle: { fps: 8, loop: true, frames: 1 } } });
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /sizes is more than/);
});

test('duplicate sizes are read once', (t) => {
  const dir = framesDir(t);
  manifest(dir, {
    sizes: ['320x240', '320x240'],
    anims: { idle: { fps: 8, loop: true, frames: 1 } },
  });
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line));
  assert.deepEqual(logged, []);
  assert.deepEqual(frames.get('idle')?.bySize.get('320x240')?.map(String), ['frame-0']);
});

test('a set over the byte budget is refused with one line', (t) => {
  const dir = framesDir(t);
  writeFileSync(join(dir, '320x240', 'idle', '000.jpg'), 'x'.repeat(400));
  manifest(dir, { sizes: ['320x240'], anims: { idle: { fps: 8, loop: true, frames: 1 } } });
  /** @type {string[]} */ const logged = [];
  const frames = loadPetFrames(dir, (line) => logged.push(line), { maxBytes: 200 });
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /over the frame budget/);
});
