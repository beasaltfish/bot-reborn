// The bridge's half of protocol 3 that the shared C vectors cannot cover yet:
// `configure`/`configured`, and the i2c/adc `cmd` shapes. The ESP32 parser is
// unchanged in stage 3a (it still reads `pin.write`/`pin.read` only), so these
// cases live here rather than in firmware/test/brain-messages.json. When the
// bridge app lands (3b), the shared file can take them and this file keeps the
// cases that are brain-side only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encode, parse } from '../core/protocol.js';

/** @param {object} msg @param {'brain' | 'body'} from */
const ok = (msg, from) => parse(encode(msg), from);

/** @param {object} msg @param {'brain' | 'body'} from */
const refused = (msg, from) => parse(encode(msg), from) === null;

test('a configure carrying the body table is accepted, and only from the brain', () => {
  const configure = {
    type: 'configure',
    capabilities: ['hear', 'speak'],
    channels: ['audio-in', 'audio-out'],
    resources: [
      { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
      { kind: 'i2c', name: 'env', sda: 21, scl: 22, address: 0x76, driver: 'bme280' },
    ],
  };
  assert.equal(ok(configure, 'brain')?.type, 'configure');
  assert.equal(ok(configure, 'body'), null);
});

test('a configure with a non-array table or a non-string capability is refused', () => {
  const base = { type: 'configure', capabilities: [], channels: [], resources: [] };
  assert.equal(ok(base, 'brain')?.type, 'configure');
  assert.equal(refused({ ...base, capabilities: 'hear' }, 'brain'), true);
  assert.equal(refused({ ...base, channels: [1] }, 'brain'), true);
  assert.equal(refused({ ...base, resources: {} }, 'brain'), true);
  assert.equal(refused({ ...base, resources: ['led'] }, 'brain'), true);
});

test('configured is a boolean ack with an optional phrase, from the body only', () => {
  assert.equal(ok({ type: 'configured', ok: true }, 'body')?.type, 'configured');
  assert.equal(ok({ type: 'configured', ok: false, error: 'no bus' }, 'body')?.type, 'configured');
  assert.equal(refused({ type: 'configured', ok: 'yes' }, 'body'), true);
  assert.equal(refused({ type: 'configured', ok: false, error: 3 }, 'body'), true);
  assert.equal(refused({ type: 'configured', ok: true }, 'brain'), true);
});

test('the six cmd shapes the bridge executes are accepted', () => {
  const shapes = [
    { op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0, timeoutMs: 200 },
    { op: 'pin.read', args: { pin: 4 }, timeoutMs: 200 },
    { op: 'pwm', args: { pin: 5, us: 1450 }, safe: 0, timeoutMs: 200 },
    { op: 'pwm', args: { pin: 5, us: 20000 }, safe: 0, timeoutMs: 200 },
    { op: 'i2c.read', args: { target: 'env', read: 8 }, timeoutMs: 400 },
    { op: 'i2c.write', args: { target: 'env', write: [0xf7] }, timeoutMs: 400 },
    { op: 'i2c.write', args: { target: 'env', write: [0x88, 0x01, 0x02] }, timeoutMs: 400 },
    { op: 'adc.read', args: { target: 'light' }, timeoutMs: 100 },
  ];
  for (const [i, shape] of shapes.entries()) {
    assert.equal(ok({ type: 'cmd', id: i + 1, ...shape }, 'brain')?.op, shape.op, JSON.stringify(shape));
  }
});

test('an i2c/adc op that names an address or a pin is refused', () => {
  /** @param {string} op @param {object} args */
  const at = (op, args) => refused({ type: 'cmd', id: 1, op, args, timeoutMs: 100 }, 'brain');
  assert.equal(at('i2c.read', { target: 'env', read: 8, address: 0x76 }), true);
  assert.equal(at('i2c.write', { target: 'env', write: [1], pin: 5 }), true);
  assert.equal(at('adc.read', { target: 'light', address: 0x76 }), true);
  assert.equal(at('adc.read', { target: 'light', pin: 34 }), true);
});

test('a bad id, target, read count, byte list or safe value is refused', () => {
  /** @param {string} op @param {object} args @param {object} [extra] */
  const cmd = (op, args, extra = {}) => refused({ type: 'cmd', id: 1, op, args, timeoutMs: 100, ...extra }, 'brain');
  assert.equal(refused({ type: 'cmd', id: 0, op: 'pin.read', args: { pin: 4 } }, 'brain'), true);
  assert.equal(refused({ type: 'cmd', id: 256, op: 'pin.read', args: { pin: 4 } }, 'brain'), true);
  assert.equal(cmd('i2c.read', { target: '', read: 8 }), true);
  assert.equal(cmd('i2c.read', { target: '   ', read: 8 }), true);
  assert.equal(cmd('adc.read', { target: '\t' }), true);
  assert.equal(cmd('i2c.read', { target: 'env' }), true);
  assert.equal(cmd('i2c.read', { target: 'env', read: 0 }), true);
  assert.equal(cmd('i2c.read', { target: 'env', read: 65 }), true);
  assert.equal(cmd('i2c.read', { target: 'env', read: 2.5 }), true);
  assert.equal(cmd('i2c.write', { target: 'env' }), true);
  assert.equal(cmd('i2c.write', { target: 'env', write: [] }), true);
  assert.equal(cmd('i2c.write', { target: 'env', write: Array.from({ length: 65 }, () => 0) }), true);
  assert.equal(cmd('i2c.write', { target: 'env', write: [0x100] }), true);
  assert.equal(cmd('i2c.write', { target: 'env', write: [-1] }), true);
  assert.equal(cmd('i2c.write', { target: 'env', write: ['1'] }), true);
  assert.equal(cmd('pwm', { pin: 5 }, { safe: 0 }), true, 'pwm needs us');
  assert.equal(cmd('pwm', { pin: 5, us: 'fast' }, { safe: 0 }), true);
  assert.equal(cmd('pwm', { pin: 5, us: 20001 }, { safe: 0 }), true);
  assert.equal(cmd('pwm', { pin: 5, us: -1 }, { safe: 0 }), true);
  assert.equal(cmd('pin.write', { pin: 5, level: 1 }), true, 'a write needs safe');
  assert.equal(cmd('pin.write', { pin: 5, level: 1 }, { safe: 2 }), true);
  assert.equal(cmd('device.sample', { device: 'env' }), true, 'device ops stay off the shared wire');
});

test('a configure vector is not in the shared C file until the bridge app exists', () => {
  const vectors = JSON.parse(readFileSync(new URL('../firmware/test/brain-messages.json', import.meta.url), 'utf8'));
  const types = new Set(vectors.map((/** @type {{ type: string | null }} */ v) => v.type));
  assert.equal(types.has('configure'), false);
  assert.equal(types.has('configured'), false);
});
