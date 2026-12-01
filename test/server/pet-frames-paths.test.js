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
import { MAX_FRAME_BYTES, MAX_FRAME_FILES, loadPetFrames } from '../../server/pet/frames.js';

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

test('a set over the file budget is refused with one line', (t) => {
  const dir = framesDir(t);
  writeFileSync(join(dir, '320x240', 'idle', '001.jpg'), 'frame-1');
  manifest(dir, { sizes: ['320x240'], anims: { idle: { fps: 8, loop: true, frames: 2 } } });
  /** @type {string[]} */ const logged = [];
  // The manifest plus the first frame already fill a two-file budget.
  const frames = loadPetFrames(dir, (line) => logged.push(line), { maxFiles: 2 });
  assert.equal(frames.size, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /over the frame budget/);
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
