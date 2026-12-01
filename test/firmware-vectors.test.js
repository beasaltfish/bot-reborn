// The messages the ESP32's parser is tested against (firmware/test/test_proto.c)
// must be judged the same way here first: core/protocol.js is the authority,
// and one file of cases keeps the two parsers from drifting apart.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../core/protocol.js';

/** @type {{ text: string, type: string | null }[]} */
const VECTORS = JSON.parse(readFileSync(new URL('../firmware/test/brain-messages.json', import.meta.url), 'utf8'));

test('every firmware vector is judged by core/protocol.js as the file says', () => {
  for (const v of VECTORS) {
    assert.equal(parse(v.text, 'brain')?.type ?? null, v.type, v.text);
  }
});

test('the body frames the firmware writes are the ones core/protocol.js accepts from a body', () => {
  for (const text of [
    '{"type":"configured","ok":true}',
    '{"type":"configured","ok":false,"error":"i2c sda is reserved"}',
    '{"type":"result","id":9,"ok":true,"value":[0,127,255]}',
  ]) {
    assert.equal(parse(text, 'body')?.type, JSON.parse(text).type, text);
  }
});

test('every table sentence the bridge writes is a frame the brain accepts', () => {
  // `bridge-errors.json` is the same list test_proto.c feeds to
  // proto_configured; one sentence names a resource kind, so it carries
  // quotes, and the C writer escapes them.
  const errors = JSON.parse(readFileSync(new URL('../firmware/test/bridge-errors.json', import.meta.url), 'utf8'));
  for (const error of errors) {
    const text = JSON.stringify({ type: 'configured', ok: false, error });
    const parsed = parse(text, 'body');
    assert.equal(parsed?.type, 'configured', error);
    assert.equal(parsed.error, error, error);
  }
});

test('the screen\'s hello, as the firmware writes it, is a hello core/protocol.js accepts from a body', () => {
  const text = '{"type":"hello","protocol":2,"token":"0123456789abcdef0123456789abcdef","screen":{"w":320,"h":240}}';
  assert.equal(parse(text, 'body')?.type, 'hello');
});
