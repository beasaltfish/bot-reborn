// A protocol-3 body is told what the brain expects it to own before any op is
// sent, and an ops bridge that has not said yes is refused (body plugins design
// §6: one bridge, one handshake, and no command to a body that cannot take it).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { startRobot } from '../../server/robot.js';
import { connectFakeBody } from '../../server/fake-body.js';
import { renderEarcons } from '../../server/audio/render.js';
import { registerPlugins } from '../../core/bodies.js';
import { encode, parse } from '../../core/protocol.js';
import { readyConfig, fakeFetch, until } from './helpers.js';
import {
  PRESSED_ACTION, isPressedCommand, pluginBody, readResources,
} from '../fixtures/plugin.js';

/** @param {number} protocol */
function fakeConn(protocol) {
  /** @type {any[]} */ const sent = [];
  /** @type {Uint8Array[]} */ const audio = [];
  /** @type {Record<string, Function[]>} */ const h = { audio: [], msg: [], close: [] };
  return {
    sent,
    audio,
    conn: /** @type {any} */ ({
      open: true,
      protocol,
      send: (/** @type {any} */ m) => sent.push(m),
      sendAudio: (/** @type {Uint8Array} */ b) => audio.push(b),
      onAudio: (/** @type {Function} */ f) => h.audio.push(f),
      onMessage: (/** @type {Function} */ f) => h.msg.push(f),
      onClose: (/** @type {Function} */ f) => h.close.push(f),
      close() {},
    }),
    message: (/** @type {any} */ m) => h.msg.forEach((f) => f(m)),
    feed: () => h.audio.forEach((f) => f(new Uint8Array(3200))),
  };
}

/** A VAD the test hands segments to; the next frame drains them into a turn. */
function fakeEars() {
  /** @type {Float32Array[]} */ let queue = [];
  return {
    say() { queue.push(new Float32Array(16000).map((_, i) => 0.3 * Math.sin(i / 5))); },
    ears: {
      kws: { accept: () => [] },
      vad: { accept() {}, detected: false, drain() { const q = queue; queue = []; return q; }, clear() { queue = []; } },
    },
  };
}

/**
 * A command step without `returns`: its failure lands in the turn's trace.
 * @type {import('../../core/bodies.js').Action}
 */
const POLL_ACTION = {
  name: 'poll',
  label: { en: 'Poll', zh: '读' },
  say: 'Read whether the button is pressed right now.',
  args: { type: 'object', properties: {} },
  run: [{ command: 'is_pressed' }],
};

/**
 * The resources the bridge has to own, with the two fields only the brain reads:
 * `driver` names a decoder here and `part` is the simulator's wiring.
 */
/** @type {import('../../core/io-program.js').Resource[]} */
const RESOURCES = [
  ...readResources,
  { kind: 'i2c', name: 'env', sda: 1, scl: 2, address: 118, driver: 'bme280', part: 'bme280' },
];

/**
 * What `configure` leaves of `RESOURCES`: the same entry, minus driver and part.
 * @type {import('../../core/io-program.js').Resource[]}
 */
const WIRED_RESOURCES = [
  ...readResources,
  { kind: 'i2c', name: 'env', sda: 1, scl: 2, address: 118 },
];

/**
 * @param {{ protocol?: number, action?: import('../../core/bodies.js').Action,
 *           fetchOpts?: Parameters<typeof fakeFetch>[0] }} [opts]
 */
function rig({ protocol = 3, action = POLL_ACTION, fetchOpts = {} } = {}) {
  const c = fakeConn(protocol);
  const e = fakeEars();
  const fetch = fakeFetch({ tool: { name: action.name, args: {} }, ...fetchOpts });
  /** @type {string[]} */ const logged = [];
  const config = readyConfig();
  config.body = /** @type {any} */ ({ id: 'my-servo', actions: [action] });
  const robot = startRobot(c.conn, {
    config, fetch, ears: e.ears, sfx: new Map(), earcons: renderEarcons(),
    log: (l) => logged.push(l), slackMs: 0,
  });
  /** One utterance, fed until the session takes it. */
  const speak = async () => {
    e.say();
    await until(() => { c.feed(); return c.sent.some((m) => m.type === 'state' && m.state === 'THINKING'); }, 3000,
      () => `no THINKING; sent ${JSON.stringify(c.sent)}`);
  };
  return { ...c, robot, fetch, logged, speak };
}

const configureOf = (/** @type {any[]} */ sent) => sent.find((m) => m.type === 'configure');
const cmds = (/** @type {any[]} */ sent) => sent.filter((m) => m.type === 'cmd');

test('configure and configured have bounded shapes, and only cross one way', () => {
  const configure = {
    type: 'configure',
    capabilities: ['hear', 'speak'],
    channels: ['audio-in', 'audio-out'],
    resources: [{ kind: 'gpio', name: 'sig', gpio: 5 }],
  };
  assert.ok(parse(encode(configure), 'brain'));
  assert.equal(parse(encode(configure), 'body'), null, 'a body does not configure a brain');
  for (const bad of [
    { ...configure, capabilities: 'hear' },
    { ...configure, capabilities: [1] },
    { ...configure, channels: [null] },
    { ...configure, resources: [null] },
    { ...configure, resources: [[]] },
    { ...configure, resources: ['gpio'] },
  ]) {
    assert.equal(parse(encode(bad), 'brain'), null, JSON.stringify(bad));
  }
  assert.equal(parse(encode({ type: 'configured', ok: true }), 'body').type, 'configured');
  assert.equal(parse(encode({ type: 'configured', ok: false, error: 'no pins' }), 'body').type, 'configured');
  assert.equal(parse(encode({ type: 'configured', ok: 'yes' }), 'body'), null);
  assert.equal(parse(encode({ type: 'configured', ok: true, error: 3 }), 'body'), null);
  assert.equal(parse(encode({ type: 'configured', ok: true }), 'brain'), null, 'a brain does not answer itself');
});

test('a device resource stays local and never reaches configure', (t) => {
  // The bridge vocabulary is gpio/i2c/adc; a `device` entry would make the
  // firmware refuse the whole table as an unknown kind, and the body would
  // install but no op would ever be allowed.
  const resources = [
    {
      kind: 'device', name: 'panel', driver: 'bme280-display', part: 'bme280-i2c',
      sda: 1, scl: 2, address: 119,
    },
    ...readResources,
  ];
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [isPressedCommand], resources }) });
  t.after(() => registerPlugins({}));
  const r = rig();
  try {
    assert.deepEqual(configureOf(r.sent).resources, readResources);
    assert.ok(!/** @type {any[]} */ (configureOf(r.sent).resources)
      .some((/** @type {any} */ resource) => resource.kind === 'device'));
  } finally {
    r.robot.stop();
  }
});

test('a configure too large for the bridge is logged and not sent', (t) => {
  // The firmware drops a frame over its 4 KB budget whole. Sending one anyway
  // would leave the brain waiting for a `configured` that never comes, and
  // every op refused with no reason on the body's side.
  const resources = readResources.map((resource) => ({ ...resource, note: 'x'.repeat(3000) }));
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [isPressedCommand], resources }) });
  t.after(() => registerPlugins({}));
  const r = rig();
  try {
    assert.equal(configureOf(r.sent), undefined, 'an oversized configure must not reach the wire');
    assert.ok(r.logged.some((line) => line.includes('configure is too large for the bridge')),
      `no size refusal in ${JSON.stringify(r.logged)}`);
  } finally {
    r.robot.stop();
  }
});

test('a protocol-3 body is sent configure with its resources before any op', (t) => {
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [isPressedCommand], resources: RESOURCES }) });
  t.after(() => registerPlugins({}));
  const r = rig();
  try {
    assert.deepEqual(r.sent[0], {
      type: 'configure',
      capabilities: ['hear', 'speak'],
      channels: ['audio-in', 'audio-out'],
      // `driver` and `part` stay here: the bridge has nothing to do with either.
      resources: WIRED_RESOURCES,
    }, 'configure is the first thing the robot sends');
    assert.deepEqual(cmds(r.sent), [], 'no op before the body has configured');
    assert.equal(r.sent.filter((m) => m.type === 'configure').length, 1, 'configure is sent once');
  } finally {
    r.robot.stop();
  }
});

test('until the body says configured, an op is refused and the trace says why', async (t) => {
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [isPressedCommand], resources: readResources }) });
  t.after(() => registerPlugins({}));
  const r = rig();
  try {
    await r.speak();
    await until(() => r.logged.some((l) => l.includes('bridge is not configured')), 3000,
      () => `no refusal in ${JSON.stringify(r.logged)}`);
    assert.deepEqual(cmds(r.sent), [], 'a refused op must not reach the wire');
  } finally {
    r.robot.stop();
  }
});

test('a returning read refused before the ack is both the model’s error and a trace line', async (t) => {
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [{ ...isPressedCommand, timeoutMs: 1000 }], resources: readResources }) });
  t.after(() => registerPlugins({}));
  const r = rig({ action: PRESSED_ACTION, fetchOpts: { tool: { name: 'pressed', args: {} }, once: true, reply: 'It is not configured.' } });
  try {
    await r.speak();
    await until(() => r.fetch.calls.filter((c) => c.url.endsWith('/chat/completions')).length === 2, 3000,
      () => `chats ${r.fetch.calls.filter((c) => c.url.endsWith('/chat/completions')).length}`);
    const second = r.fetch.calls.filter((c) => c.url.endsWith('/chat/completions'))[1];
    const tool = second.body.messages.find((/** @type {any} */ m) => m.role === 'tool');
    assert.equal(tool.content, 'error: bridge is not configured', 'the model is told the read did not run');
    await until(() => r.logged.some((l) => l.includes('[turn] io failed') && l.includes('bridge is not configured')), 3000,
      () => `no refusal in ${JSON.stringify(r.logged)}`);
    assert.deepEqual(cmds(r.sent), [], 'a refused op must not reach the wire');
  } finally {
    r.robot.stop();
  }
});

test('a refused configure is logged, and ops stay refused', async (t) => {
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [isPressedCommand], resources: readResources }) });
  t.after(() => registerPlugins({}));
  const r = rig();
  try {
    r.message({ type: 'configured', ok: false, error: 'no driver for env' });
    assert.ok(r.logged.some((l) => l.includes('configure') && l.includes('no driver for env')),
      `the refusal was not logged: ${JSON.stringify(r.logged)}`);

    await r.speak();
    await until(() => r.logged.some((l) => l.includes('bridge is not configured')), 3000);
    assert.deepEqual(cmds(r.sent), []);
    assert.equal(r.sent.filter((m) => m.type === 'configure').length, 1, 'a refusal is not retried');
  } finally {
    r.robot.stop();
  }
});

test('a refusal is terminal: a later ok:true on the same connection does not open the gate', async (t) => {
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [isPressedCommand], resources: readResources }) });
  t.after(() => registerPlugins({}));
  const r = rig();
  try {
    r.message({ type: 'configured', ok: false, error: 'no driver for env' });
    r.message({ type: 'configured', ok: true });
    await r.speak();
    await until(() => r.logged.some((l) => l.includes('bridge is not configured')), 3000);
    assert.deepEqual(cmds(r.sent), [], 'the refused connection must stay refused');
  } finally {
    r.robot.stop();
  }
});

test('a body whose resources changed after configure refuses the op', async (t) => {
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [{ ...isPressedCommand, timeoutMs: 1000 }], resources: readResources }) });
  t.after(() => registerPlugins({}));
  const r = rig({ action: PRESSED_ACTION, fetchOpts: { tool: { name: 'pressed', args: {} }, once: true, reply: 'It changed.' } });
  try {
    r.message({ type: 'configured', ok: true });
    // An install re-registers the same body with a different pin table, while
    // the bridge still holds what configure sent.
    registerPlugins({ 'my-servo': pluginBody({
      id: 'my-servo',
      commands: [{ ...isPressedCommand, timeoutMs: 1000 }],
      resources: readResources.map((resource) => resource.name === 'button' ? { ...resource, gpio: 6 } : resource),
    }) });
    await r.speak();
    await until(() => r.logged.some((l) => l.includes('body changed; re-pair')), 3000,
      () => `no guard line in ${JSON.stringify(r.logged)}`);
    assert.deepEqual(cmds(r.sent), [], 'the changed body must not reach the wire');
  } finally {
    r.robot.stop();
  }
});

test('the ack makes an op proceed, and the body’s result reaches the model', async (t) => {
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [{ ...isPressedCommand, timeoutMs: 1000 }], resources: readResources }) });
  t.after(() => registerPlugins({}));
  const r = rig({ action: PRESSED_ACTION, fetchOpts: { tool: { name: 'pressed', args: {} }, once: true, reply: 'It is pressed.' } });
  try {
    r.message({ type: 'configured', ok: true });
    await r.speak();
    await until(() => cmds(r.sent).length > 0, 3000, () => `sent ${JSON.stringify(r.sent)}`);
    const cmd = cmds(r.sent)[0];
    assert.deepEqual(cmd.args, { pin: 4 });
    r.message({ type: 'result', id: cmd.id, ok: true, value: 1 });
    await until(() => r.fetch.calls.filter((c) => c.url.endsWith('/chat/completions')).length === 2, 3000);
    const second = r.fetch.calls.filter((c) => c.url.endsWith('/chat/completions'))[1];
    const tool = second.body.messages.find((/** @type {any} */ m) => m.role === 'tool');
    assert.equal(tool.content, '1', 'the op value reached the model');
  } finally {
    r.robot.stop();
  }
});

test('a v2 body gets no configure and is not gated', async (t) => {
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [isPressedCommand], resources: readResources }) });
  t.after(() => registerPlugins({}));
  const r = rig({ protocol: 2 });
  try {
    assert.equal(configureOf(r.sent), undefined, 'a v2 body has no configure');
    await r.speak();
    await until(() => cmds(r.sent).length > 0, 3000, () => `sent ${JSON.stringify(r.sent)}`);
  } finally {
    r.robot.stop();
  }
});

// --- the reference body -----------------------------------------------------

/** A brain that welcomes, then answers whatever the test says. */
async function muteBrain() {
  const http = createServer();
  const wss = new WebSocketServer({ server: http, path: '/body' });
  /** @type {any[]} */ const got = [];
  /** @type {import('ws').WebSocket | null} */ let socket = null;
  wss.on('connection', (ws) => {
    socket = ws;
    ws.send(JSON.stringify({ type: 'welcome' }));
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data));
      got.push(msg);
      if (msg.type === 'hello') {
        ws.send(JSON.stringify({
          type: 'configure',
          capabilities: ['hear'],
          channels: ['audio-in'],
          resources: [{ kind: 'gpio', name: 'sig', gpio: 5 }],
        }));
      }
    });
  });
  await new Promise((r) => http.listen(0, () => r(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (http.address()).port;
  return {
    url: `ws://127.0.0.1:${port}/body`,
    got,
    close() { socket?.terminate(); wss.close(); http.close(); },
  };
}

test('the fake body answers configure with its ok in protocol 3, and ignores it in protocol 2', async () => {
  const brain = await muteBrain();
  try {
    const v3 = await connectFakeBody(brain.url, { token: 'a'.repeat(32), protocol: 3, watchdogMs: 5000 });
    await until(() => brain.got.some((m) => m.type === 'configured'), 2000,
      () => `the fake body did not answer: ${JSON.stringify(brain.got)}`);
    assert.deepEqual(brain.got.find((m) => m.type === 'configured'), { type: 'configured', ok: true });
    v3.close();
  } finally {
    brain.close();
  }

  const brain2 = await muteBrain();
  try {
    const v2 = await connectFakeBody(brain2.url, { token: 'a'.repeat(32), watchdogMs: 5000 });
    await until(() => brain2.got.some((m) => m.type === 'hello'), 2000);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(!brain2.got.some((m) => m.type === 'configured'), 'a v2 body must not answer a message it never gets');
    v2.close();
  } finally {
    brain2.close();
  }
});
