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

test('clear restores the animation frame on the next few ticks', async () => {
  const r = rig();
  r.layer.nextBase((size) => buf(`base-${size}`));
  r.layer.set('hi');
  await r.clock.advance(0);

  r.layer.clear();
  assert.equal(r.layer.active, false);
  assert.deepEqual(r.shown().at(-1), ['base-320x240', 'base-240x240']);

  await r.clock.advance(1100);
  assert.equal(r.sent.length, 1 + 3, 'the restore is repeated for a busy screen');
  assert.deepEqual(r.shown().slice(1), [
    ['base-320x240', 'base-240x240'],
    ['base-320x240', 'base-240x240'],
    ['base-320x240', 'base-240x240'],
  ]);

  await r.clock.advance(3000);
  assert.equal(r.sent.length, 4, 'nothing arrives after the restore attempts');
});

test('a dropped restore frame is sent again instead of leaving the caption', async () => {
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  /** @type {(() => void)[]} */ const releases = [];
  let dropNext = false;
  const clock = new FakeClock();
  const layer = createCaptionLayer({
    screen: (pick) => {
      // Simulate a screen at its buffered high-water mark: the frame is
      // silently skipped, exactly as screen-link does.
      if (dropNext) { dropNext = false; return; }
      sent.push(pick);
    },
    sizes: SIZES,
    renderer: {
      /** @param {Buffer | null} _base @param {{ w: number, h: number }} size @param {string[]} lines */
      render(_base, size, lines) {
        if (lines.length === 0) return Promise.resolve(buf(`fallback:${size.w}`));
        return new Promise((resolve) => { releases.push(() => resolve(buf(`cap:${size.w}`))); });
      },
    },
    limits: LIMITS,
    after: clock.after,
    ttlMs: 5000,
    fps: 2,
  });

  layer.nextBase(() => buf('base'));
  layer.set('hi');
  await clock.advance(0);
  releases.splice(0).forEach((release) => release());
  await clock.advance(0);
  assert.equal(sent.length, 1);

  dropNext = true;
  layer.clear();
  assert.equal(sent.length, 1, 'the first restore was dropped');
  await clock.advance(600);
  assert.equal(sent.length, 2, 'the next restore attempt reached the screen');
  assert.equal(sent.at(-1)?.('320x240')?.toString(), 'base');
});

test('a screen that throws during restore is caught and logged once', async () => {
  const clock = new FakeClock();
  /** @type {string[]} */ const logged = [];
  let closed = false;
  const layer = createCaptionLayer({
    screen: () => {
      // A closed socket throws synchronously out of screen.show().
      if (closed) throw new Error('socket closed');
    },
    sizes: SIZES,
    renderer: { render: async () => buf('frame') },
    limits: LIMITS,
    after: clock.after,
    ttlMs: 5000,
    fps: 2,
    log: (line) => logged.push(line),
  });

  layer.nextBase(() => buf('base'));
  layer.set('hi');
  await clock.advance(0);
  closed = true;
  layer.clear();
  await clock.advance(1100);

  assert.equal(
    logged.filter((line) => /could not restore the screen: socket closed/.test(line)).length,
    1,
    `one line, not one per retry: ${logged.join(' | ')}`,
  );
});

test('a newer base that arrives during restore is the frame that is sent', async () => {
  const clock = new FakeClock();
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  /** @type {(() => void)[]} */ const releases = [];
  const layer = createCaptionLayer({
    screen: (pick) => sent.push(pick),
    sizes: SIZES,
    renderer: {
      /** @param {Buffer | null} _base @param {{ w: number, h: number }} size */
      render(_base, size) {
        return new Promise((resolve) => { releases.push(() => resolve(buf(`late:${size.w}`))); });
      },
    },
    limits: LIMITS,
    after: clock.after,
    ttlMs: 5000,
    fps: 2,
  });

  layer.set('hi');
  await clock.advance(0);
  layer.clear();
  // A reconnected animator has a fresher frame while the fallback is still
  // being drawn: the restore must use it, not the snapshot taken before.
  layer.nextBase((size) => buf(`fresh-${size}`));
  releases.splice(0).forEach((release) => release());
  await clock.advance(0);

  const last = sent.at(-1);
  assert.ok(last, 'a restore frame was sent');
  assert.equal(last('320x240')?.toString(), 'fresh-320x240');
  assert.equal(last('240x240')?.toString(), 'fresh-240x240');
});

test('the caption stops by itself after the ttl and gives the frame back', async () => {
  const r = rig();
  r.layer.nextBase(() => buf('still'));
  r.layer.set('hi');

  // The immediate composite, then one at 500 ms and one at 1000 ms, then the
  // animation's own frame when the ttl (1500 ms) runs out.
  await r.clock.advance(1500);
  assert.equal(r.layer.active, false);
  assert.deepEqual(r.shown().slice(0, 4), [
    ['cap:320x240:still', 'cap:240x240:still'],
    ['cap:320x240:still', 'cap:240x240:still'],
    ['cap:320x240:still', 'cap:240x240:still'],
    ['still', 'still'],
  ]);

  await r.clock.advance(2000);
  assert.equal(r.sent.length, 6, 'the restore is repeated, then the band stays off');

  // Already down, so a Brain that calls caption(null) every turn must not
  // repaint the animation frame — the animator is feeding the screen already.
  r.layer.clear();
  assert.equal(r.sent.length, 6, 'a clear after the ttl changes nothing');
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

test('with no animation frame, a clear restores a fallback frame for every size', async () => {
  const r = rig();
  r.layer.set('hi');
  await r.clock.advance(0);
  assert.deepEqual(r.shown(), [['cap:320x240:none', 'cap:240x240:none']]);

  r.layer.clear();
  await r.clock.advance(0);
  assert.equal(r.layer.active, false);
  assert.equal(r.sent.length, 2, 'the screen is sent something, not left on the caption');
  assert.deepEqual(r.shown().at(-1), ['cap:320x240:none', 'cap:240x240:none']);
  assert.ok(
    r.renders.some((call) => call.lines.length === 0 && call.size.w === 240),
    'a fallback was drawn for the size that had no base',
  );
});

test('the ttl restores a fallback too when no base frame exists', async () => {
  const r = rig();
  r.layer.set('hi');
  await r.clock.advance(1500);
  assert.equal(r.layer.active, false);
  assert.equal(r.sent.length, 4, 'three composites then one restored frame');
  assert.deepEqual(r.shown().at(-1), ['cap:320x240:none', 'cap:240x240:none']);
  assert.ok(r.renders.some((call) => call.lines.length === 0), 'the fallback was drawn, not sent empty');
});

test('a missing size gets its fallback while the other keeps the animation frame', async () => {
  const r = rig();
  r.layer.nextBase((size) => (size === '320x240' ? buf('base-320') : undefined));
  r.layer.set('hi');
  await r.clock.advance(0);
  r.layer.clear();
  await r.clock.advance(0);

  const last = r.sent.at(-1);
  assert.ok(last, 'a frame was sent');
  assert.equal(last('320x240')?.toString(), 'base-320');
  assert.ok(last('240x240'), 'the size with no animation still gets a frame');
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
  /** @type {(() => void)[]} */ const releases = [];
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
  assert.equal(sent[0]('320x240')?.toString(), 'base');

  held.releases.splice(0).forEach((release) => release());
  await clock.advance(1000);
  assert.ok(!sent.some((pick) => pick('320x240')?.toString().startsWith('late:')),
    'the stale caption frame is dropped, not sent late');
  assert.equal(sent.length, 3, 'the restore retries, not the caption');
});

test('a render in flight when stop() runs is dropped, and one frame is restored', async () => {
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
  assert.equal(sent[0]('320x240')?.toString(), 'base');
  held.releases.splice(0).forEach((release) => release());
  await clock.advance(1000);
  assert.ok(!sent.some((pick) => pick('320x240')?.toString().startsWith('late:')),
    'the caption frame in flight is dropped, not sent late');
  assert.equal(sent.length, 3, 'stop keeps restoring');
});

test('stop restores a fallback when the body leaves with no animation frame', async () => {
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

  layer.set('hi');
  await clock.advance(0);
  layer.stop();
  // The caption batch and the fallback draws are all held by this renderer.
  held.releases.splice(0).forEach((release) => release());
  await clock.advance(0);

  assert.equal(layer.active, false);
  assert.equal(sent.length, 1, 'one frame is sent after the body is gone');
  const last = sent.at(-1);
  assert.ok(last, 'a frame was sent');
  assert.ok(last('320x240'), 'the screen is not left on the caption');
  assert.ok(last('240x240'));
});

test('concurrent sets keep one batch in flight and draw only the last text', async () => {
  const clock = new FakeClock();
  /** @type {import('../../server/pet/frames.js').FramePick[]} */ const sent = [];
  /** @type {{ size: { w: number, h: number }, lines: string[] }[]} */ const started = [];
  /** @type {(() => void)[]} */ const releases = [];
  const renderer = {
    /** @param {Buffer | null} _base @param {{ w: number, h: number }} size @param {string[]} lines */
    render(_base, size, lines) {
      started.push({ size, lines });
      return new Promise((resolve) => {
        releases.push(() => resolve(buf(`late:${size.w}:${lines.join('/')}`)));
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

  layer.set('one');
  await clock.advance(0);
  assert.equal(started.length, 2, 'one batch of two sizes');

  layer.set('two');
  await clock.advance(0);
  layer.set('three');
  await clock.advance(0);
  assert.equal(started.length, 2, 'the next texts wait: one batch in flight');

  releases.splice(0).forEach((release) => release());
  await clock.advance(0);
  assert.equal(started.length, 4, 'the last text starts once the first batch is done');
  assert.deepEqual(started.slice(2).map((call) => call.lines), [['three'], ['three']]);
  assert.equal(sent.length, 0, 'the first and the middle text never reached the screen');

  releases.splice(0).forEach((release) => release());
  await clock.advance(0);
  assert.equal(sent.length, 1, 'only the last text is drawn');
  assert.equal(sent[0]('320x240')?.toString(), 'late:320:three');
});

test('renew restarts the ttl while a caption is up', async () => {
  const r = rig();
  r.layer.nextBase(() => buf('still'));
  r.layer.set('hi');
  await r.clock.advance(1000);
  assert.equal(r.layer.active, true);

  r.layer.renew();
  await r.clock.advance(1000);
  assert.equal(r.layer.active, true, 'the renewed ttl has not run out yet');

  await r.clock.advance(600);
  assert.equal(r.layer.active, false, '1500 ms after the renewal, the band comes down');
});

test('renew after the ttl shows the same text when its speech finally starts', async () => {
  const r = rig();
  r.layer.nextBase(() => buf('still'));
  r.layer.set('hi');
  await r.clock.advance(1500);
  assert.equal(r.layer.active, false, 'the ttl ran out before synthesis produced audio');

  r.layer.renew();
  await r.clock.advance(0);
  assert.equal(r.layer.active, true, 'the reply audio re-shows the words it belongs to');
  assert.equal(r.shown().at(-1)?.[0], 'cap:320x240:still');
});

test('a new turn clears the text, so a late reply frame cannot renew it', async () => {
  const r = rig();
  r.layer.nextBase(() => buf('still'));
  r.layer.set('hi');
  await r.clock.advance(0);
  r.layer.clear();
  await r.clock.advance(1500);
  const settled = r.sent.length;

  r.layer.renew();
  await r.clock.advance(2000);
  assert.equal(r.layer.active, false);
  assert.equal(r.sent.length, settled, 'clear alone repainted; renew added nothing');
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
  assert.equal(calls, 2, 'no retry of the failing render');
  assert.equal(sent.length, 3, 'the restore attempts hand the animation back');
});

