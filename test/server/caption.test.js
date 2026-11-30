import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { wrapCaption, createCaptionRenderer } from '../../server/screen/caption.js';

/** Cells as the renderer counts them: ASCII 0.5, everything else 1. */
const cells = (/** @type {string} */ s) =>
  [...s].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) < 0x80 ? 0.5 : 1), 0);

test('wraps Latin on spaces, never splitting a word', () => {
  assert.deepEqual(wrapCaption('one two three', { lines: 2, maxChars: 6 }), ['one two', 'three']);
});

test('counts CJK per character and breaks it anywhere', () => {
  assert.deepEqual(wrapCaption('你好世界你好', { lines: 4, maxChars: 3 }), ['你好世', '界你好']);
});

test('respects the line limit and marks the cut with an ellipsis', () => {
  assert.deepEqual(wrapCaption('one two three', { lines: 1, maxChars: 6 }), ['one two…']);
});

test('an ellipsized line still fits the cell budget', () => {
  const latin = wrapCaption('one two three', { lines: 1, maxChars: 6 });
  assert.deepEqual(latin, ['one two…']);
  assert.ok(cells(latin[0]) <= 6, `"${latin[0]}" is ${cells(latin[0])} cells`);

  const cjk = wrapCaption('你好世界你好', { lines: 1, maxChars: 3 });
  assert.deepEqual(cjk, ['你好…']);
  assert.ok(cells(cjk[0]) <= 3, `"${cjk[0]}" is ${cells(cjk[0])} cells`);
});

test('splits a word only when it alone is wider than a line', () => {
  assert.deepEqual(wrapCaption('abcdefghij', { lines: 4, maxChars: 3 }), ['abcdef', 'ghij']);
});

test('no wrapped line exceeds maxChars', () => {
  /** @type {[string, number][]} */
  const cases = [
    ['The quick brown fox jumps over the lazy dog', 10],
    ['你好，世界！这是一个测试。', 4],
    ['mixed 你好 world', 6],
  ];
  for (const [text, max] of cases) {
    for (const line of wrapCaption(text, { lines: 10, maxChars: max })) {
      assert.ok(cells(line) <= max + 1e-9, `"${line}" is ${cells(line)} cells`);
    }
  }
});

test('render outputs a JPEG at the requested size, with or without a base frame', async () => {
  const renderer = createCaptionRenderer();
  const base = await sharp({
    create: { width: 64, height: 48, channels: 3, background: '#336699' },
  }).jpeg().toBuffer();
  for (const size of [{ w: 160, h: 128 }, { w: 320, h: 240 }]) {
    for (const frame of [base, null]) {
      const out = await renderer.render(frame, size, ['hello', 'world']);
      assert.deepEqual([out[0], out[1]], [0xff, 0xd8], 'JPEG magic');
      const meta = await sharp(out).metadata();
      assert.equal(Number(meta.width), size.w);
      assert.equal(Number(meta.height), size.h);
    }
  }
});

test('renders XML-sensitive text without throwing', async () => {
  const renderer = createCaptionRenderer();
  const out = await renderer.render(null, { w: 160, h: 128 }, ['<&>', 'a < b & c > d']);
  const meta = await sharp(out).metadata();
  assert.deepEqual([Number(meta.width), Number(meta.height)], [160, 128]);
});

test('logs a truncated line once per reply, even when two replies are identical', async () => {
  // 60 wide capitals are 30 cells by maxChars but ~36 em of real glyphs: even
  // the 6 px floor is too wide, so the line is shortened (with an ellipsis)
  // instead of being clipped, and the truncation is named once per reply.
  /** @type {string[]} */
  const logged = [];
  const renderer = createCaptionRenderer({ log: (line) => logged.push(line) });
  const lines = ['W'.repeat(60)];
  for (let i = 0; i < 3; i++) {
    const out = await renderer.render(null, { w: 160, h: 128 }, lines);
    assert.deepEqual([out[0], out[1]], [0xff, 0xd8], 'JPEG magic');
    const meta = await sharp(out).metadata();
    assert.deepEqual([Number(meta.width), Number(meta.height)], [160, 128]);
  }
  assert.equal(
    logged.filter((entry) => /truncated to fit/.test(entry)).length,
    1,
    `once per reply, not per frame: ${logged.join(' | ')}`,
  );

  // A fallback frame is an empty array, not a new reply: it must not reset
  // the log, or a TTL/renew would report the same truncation twice.
  await renderer.render(null, { w: 160, h: 128 }, []);
  await renderer.render(null, { w: 160, h: 128 }, lines);
  assert.equal(logged.filter((entry) => /truncated to fit/.test(entry)).length, 1);

  // An identical reply is a new array, so it gets its own one-line log.
  await renderer.render(null, { w: 160, h: 128 }, ['W'.repeat(60)]);
  assert.equal(logged.filter((entry) => /truncated to fit/.test(entry)).length, 2);
});

test('a round panel shortens a wide line before the clip, and clips the rest', async () => {
  /** @type {string[]} */ const logged = [];
  const renderer = createCaptionRenderer({ log: (line) => logged.push(line) });
  const out = await renderer.render(null, { w: 240, h: 240, round: true }, ['WWWWWW']);
  // `W` is ~0.95 em, so six of them are wider than the disc's chord: the line
  // must be shortened with an ellipsis and logged before any clipping happens.
  assert.ok(logged.some((line) => /line 1 is truncated to fit 240x240/.test(line)),
    `the wide line was not shortened: ${logged.join(' | ')}`);

  const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
  const cx = (info.width - 1) / 2;
  const cy = (info.height - 1) / 2;
  const r = Math.min(info.width, info.height) / 2;
  // The text is white and the plate dark. Every pixel outside the disc must
  // stay dark: the clipPath remains the last-resort guarantee.
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (Math.hypot(x - cx, y - cy) <= r + 2) continue;
      const i = (y * info.width + x) * info.channels;
      assert.ok(data[i] < 128, `outside the disc at ${x},${y} is bright (${data[i]})`);
    }
  }
});

test('a renderer whose image library cannot load fails in one readable sentence', async () => {
  const renderer = createCaptionRenderer({
    loadSharp: () => Promise.reject(new Error('sharp is not installed')),
  });
  await assert.rejects(
    renderer.render(null, { w: 160, h: 128 }, ['hi']),
    /image renderer \(sharp\) could not load: sharp is not installed/,
  );
});

test('render rejects a frame size and lines it cannot draw', async () => {
  const renderer = createCaptionRenderer();
  await assert.rejects(renderer.render(null, { w: 0, h: 128 }, []), /frame size/);
  await assert.rejects(renderer.render(null, { w: 160, h: Number.NaN }, []), /frame size/);
  await assert.rejects(
    renderer.render(null, { w: 160, h: 128 }, /** @type {any} */ ('caption')),
    /lines/,
  );
});

test('empty or whitespace text wraps to nothing and renders a blank frame', async () => {
  assert.deepEqual(wrapCaption('', { lines: 2, maxChars: 10 }), []);
  assert.deepEqual(wrapCaption('  \n\t ', { lines: 2, maxChars: 10 }), []);

  const renderer = createCaptionRenderer();
  for (const lines of [[], ['', '   ']]) {
    const out = await renderer.render(null, { w: 160, h: 128 }, lines);
    const meta = await sharp(out).metadata();
    assert.deepEqual([Number(meta.width), Number(meta.height)], [160, 128]);
  }
});
