// The blank frame is a real JPEG for any screen size the firmware advertises,
// but only this repository's known panel sizes are worth keeping in memory.
// A client-chosen size must not grow a cache by itself.

import assert from 'node:assert/strict';
import test from 'node:test';
import { blankFrame } from '../../server/screen/blank.js';

test('a known panel size is cached, an unknown size is rendered fresh', async () => {
  assert.equal(blankFrame('320x240'), blankFrame('320x240'), 'known size shares one render');

  const first = blankFrame('777x333');
  const second = blankFrame('777x333');
  assert.notEqual(first, second, 'an unknown size is not retained');

  const jpeg = await first;
  assert.deepEqual([jpeg[0], jpeg[1]], [0xff, 0xd8], 'the blank is a JPEG');
});
