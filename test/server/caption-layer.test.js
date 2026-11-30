import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaptionLayer } from '../../server/screen/caption-layer.js';
import { FakeClock } from './fake-clock.js';

const buf = (/** @type {string} */ s) => Buffer.from(s);

/** Two sizes is enough to prove the pick is composite, not one frame told twice. */
const SIZES = [{ w: 320, h: 240 }, { w: 240, h: 240 }];
/** 'hello there world' wraps to "hello there" / "world" at eight cells. */
const LIMITS = { lines: 2, maxChars: 8 };

/**
 * The layer with a hand clock, a screen that records its picks, and a renderer
 * whose output says which size and which base frame it drew over.
 */
function rig() {
  const clock = new FakeClock();
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  /** @type {{ base: Buffer | null, size: { w: number, h: number }, lines: string[] }[]} */ const renders = [];
  /** @type {string[]} */ const logged = [];
  const renderer = {
    /** @param {Buffer | null} base @param {{ w: number, h: number }} size @param {string[]} lines */
    render(base, size, lines) {
      renders.push({ base, size, lines });
      return Promise.resolve(buf(`cap:${size.w}x${size.h}:${base ? base.toString() : 'none'}`));
    },
  };
  const layer = createCaptionLayer({
    screen: (pick) => sent.push(pick),
    sizes: SIZES,
    renderer,
    limits: LIMITS,
    after: clock.after,
    ttlMs: 1500,
    fps: 2,
    log: (line) => logged.push(line),
  });
  /** What the last pick hands a screen of each size. */
  const shown = () => sent.map((pick) => [
    pick('320x240')?.toString() ?? 'none',
    pick('240x240')?.toString() ?? 'none',
  ]);
  return { clock, sent, renders, logged, layer, shown };
}

test('set draws the caption over the latest frame, for every size, at once', async () => {
  const r = rig();
  r.layer.nextBase((size) => buf(`base-${size}`));
  assert.equal(r.sent.length, 0, 'nextBase alone sends nothing');

  r.layer.set('hello there world');
  await r.clock.advance(0);

  assert.equal(r.layer.active, true);
  assert.deepEqual(r.shown(), [['cap:320x240:base-320x240', 'cap:240x240:base-240x240']]);
  assert.deepEqual(r.renders.map((call) => call.size), SIZES, 'one render per size');
  assert.deepEqual(r.renders[0].lines, ['hello there', 'world'], 'wrapped to the limits');
  assert.equal(r.renders[0].base?.toString(), 'base-320x240');
});

test('each tick redraws over the frame the animation has reached', async () => {
  const r = rig();
  r.layer.nextBase(() => buf('a0'));
  r.layer.set('hi');
  await r.clock.advance(0);

  r.layer.nextBase(() => buf('a1'));
  await r.clock.advance(500);

  assert.deepEqual(r.shown().map((pair) => pair[0]), ['cap:320x240:a0', 'cap:320x240:a1']);
  assert.equal(r.renders.length, 4, 'both sizes again on the tick');
});

test('clear hands the screen back to the animation exactly once', async () => {
  const r = rig();
  r.layer.nextBase((size) => buf(`base-${size}`));
  r.layer.set('hi');
  await r.clock.advance(0);

  r.layer.clear();
  assert.equal(r.layer.active, false);
  assert.equal(r.sent.length, 2);
  assert.deepEqual(r.shown().at(-1), ['base-320x240', 'base-240x240']);

  await r.clock.advance(3000);
  assert.equal(r.sent.length, 2, 'nothing arrives after clear');
});

test('the caption stops by itself after the ttl and gives the frame back', async () => {
  const r = rig();
  r.layer.nextBase(() => buf('still'));
  r.layer.set('hi');

  // The immediate composite, then one at 500 ms and one at 1000 ms, then the
  // animation's own frame when the ttl (1500 ms) runs out.
  await r.clock.advance(1500);
  assert.equal(r.layer.active, false);
  assert.deepEqual(r.shown(), [
    ['cap:320x240:still', 'cap:240x240:still'],
    ['cap:320x240:still', 'cap:240x240:still'],
    ['cap:320x240:still', 'cap:240x240:still'],
    ['still', 'still'],
  ]);

  await r.clock.advance(2000);
  assert.equal(r.sent.length, 4, 'the band stays off');

  // Already down, so a Brain that calls caption(null) every turn must not
  // repaint the animation frame — the animator is feeding the screen already.
  r.layer.clear();
  assert.equal(r.sent.length, 4, 'a clear after the ttl changes nothing');
});

test('a frame still rendering when the next tick fires is not queued', async () => {
  const clock = new FakeClock();
  /** @type {(() => void)[]} */ const releases = [];
  /** @type {{ w: number, h: number }[]} */ const rendered = [];
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  const renderer = {
    /** @param {Buffer | null} base @param {{ w: number, h: number }} size */
    render(base, size) {
      rendered.push(size);
      return new Promise((resolve) => {
        releases.push(() => resolve(buf(`late:${size.w}`)));
      });
    },
  };
  const layer = createCaptionLayer({
    screen: (pick) => sent.push(pick),
    sizes: SIZES,
    renderer,
    limits: LIMITS,
    after: clock.after,
    ttlMs: 5000,
    fps: 2,
  });

  layer.set('hi');
  await clock.advance(0);
  assert.equal(rendered.length, 2, 'both sizes are in flight');

  await clock.advance(500);
  assert.equal(rendered.length, 2, 'the tick was dropped, not queued');
  assert.equal(sent.length, 0);

  releases.splice(0).forEach((release) => release());
  await clock.advance(0);
  assert.equal(sent.length, 1, 'the frame already in flight is still shown');
  assert.equal(sent[0]('320x240')?.toString(), 'late:320');

  await clock.advance(500);
  assert.equal(rendered.length, 4, 'the ticks resume afterwards');
});

test('nextBase alone sends nothing and starts no timer', async () => {
  const r = rig();
  r.layer.nextBase(() => buf('idle'));
  await r.clock.advance(2000);

  assert.equal(r.sent.length, 0);
  assert.equal(r.renders.length, 0);
  assert.equal(r.layer.active, false);
});

test('a render with no base frame still draws, and stop ends the band without drawing', async () => {
  const r = rig();
  r.layer.set('hi');
  await r.clock.advance(0);
  assert.deepEqual(r.shown(), [['cap:320x240:none', 'cap:240x240:none']]);

  const before = r.sent.length;
  r.layer.stop();
  assert.equal(r.layer.active, false);
  await r.clock.advance(3000);
  assert.equal(r.sent.length, before, 'stop does not repaint');
});

test('clear while no caption is up sends nothing', async () => {
  const r = rig();
  r.layer.nextBase(() => buf('idle'));
  r.layer.clear();
  assert.equal(r.sent.length, 0, 'the animator already owns the screen');
  assert.equal(r.layer.active, false);
});

/** A renderer that holds both sizes until the test lets them go. */
function heldRenderer() {
  /** @type {((jpeg: Buffer) => void)[]} */ const releases = [];
  /** @type {{ w: number, h: number }[]} */ const rendered = [];
  return {
    releases,
    rendered,
    renderer: {
      /** @param {Buffer | null} base @param {{ w: number, h: number }} size */
      render(base, size) {
        rendered.push(size);
        return new Promise((resolve) => {
          releases.push(() => resolve(buf(`late:${size.w}`)));
        });
      },
    },
  };
}

test('a render in flight when clear() runs never reaches the screen', async () => {
  const clock = new FakeClock();
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  const held = heldRenderer();
  const layer = createCaptionLayer({
    screen: (pick) => sent.push(pick),
    sizes: SIZES,
    renderer: held.renderer,
    limits: LIMITS,
    after: clock.after,
    ttlMs: 5000,
    fps: 2,
  });

  layer.nextBase(() => buf('base'));
  layer.set('hi');
  await clock.advance(0);
  assert.equal(held.rendered.length, 2, 'a composite is in flight');

  layer.clear();
  assert.equal(sent.length, 1, 'the base frame went out once');
  assert.equal(sent[0]('320x240')?.toString(), 'base');

  held.releases.splice(0).forEach((release) => release());
  await clock.advance(1000);
  assert.equal(sent.length, 1, 'the stale caption frame is dropped, not sent late');
});

test('a render in flight when stop() runs never reaches the screen', async () => {
  const clock = new FakeClock();
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  const held = heldRenderer();
  const layer = createCaptionLayer({
    screen: (pick) => sent.push(pick),
    sizes: SIZES,
    renderer: held.renderer,
    limits: LIMITS,
    after: clock.after,
    ttlMs: 5000,
    fps: 2,
  });

  layer.nextBase(() => buf('base'));
  layer.set('hi');
  await clock.advance(0);

  layer.stop();
  held.releases.splice(0).forEach((release) => release());
  await clock.advance(1000);
  assert.equal(sent.length, 0, 'stop draws nothing, not even the frame in flight');
});

test('a second set drops the frame the first text was still drawing', async () => {
  const clock = new FakeClock();
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  const held = heldRenderer();
  const layer = createCaptionLayer({
    screen: (pick) => sent.push(pick),
    sizes: SIZES,
    renderer: held.renderer,
    limits: LIMITS,
    after: clock.after,
    ttlMs: 5000,
    fps: 2,
  });

  layer.set('one');
  await clock.advance(0);
  layer.set('two');
  await clock.advance(0);
  assert.equal(held.rendered.length, 4, 'both texts started their own renders');

  held.releases.splice(0, 2).forEach((release) => release());
  await clock.advance(0);
  assert.equal(sent.length, 0, 'the first text never reached the screen');

  held.releases.splice(0).forEach((release) => release());
  await clock.advance(0);
  assert.equal(sent.length, 1, 'only the current text is drawn');
  assert.equal(sent[0]('320x240')?.toString(), 'late:320');
});

test('a renderer that rejects is logged once and gives the frame back', async () => {
  const clock = new FakeClock();
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  /** @type {string[]} */ const logged = [];
  let calls = 0;
  const renderer = {
    render() {
      calls += 1;
      return Promise.reject(new Error('sharp is unhappy'));
    },
  };
  const layer = createCaptionLayer({
    screen: (pick) => sent.push(pick),
    sizes: SIZES,
    renderer,
    limits: LIMITS,
    after: clock.after,
    ttlMs: 5000,
    fps: 2,
    log: (line) => logged.push(line),
  });

  layer.nextBase(() => buf('base'));
  layer.set('hi');
  await clock.advance(0);

  assert.equal(calls, 2, 'both sizes were tried');
  assert.deepEqual(logged, ['caption: sharp is unhappy']);
  assert.equal(layer.active, false);
  assert.equal(sent.length, 1, 'the base frame went out once');
  assert.equal(sent[0]('320x240')?.toString(), 'base');

  await clock.advance(3000);
  assert.equal(calls, 2, 'no retry after the failure');
  assert.equal(sent.length, 1);
});

