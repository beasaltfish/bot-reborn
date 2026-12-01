import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createBrainServer } from '../../server/brain-server.js';
import { renderEarcons } from '../../server/audio/render.js';
import { PROTOCOL, SCREEN_PATH } from '../../core/protocol.js';
import { registerPlugins } from '../../core/bodies.js';
import { loadPlugins } from '../../server/plugin-bodies.js';
import { fakeFetch, until, tempCharacters } from './helpers.js';
import { manifest } from '../fixtures/plugin.js';

/** Ears that hear one loud second after `frames` frames, once. */
function onceEars(frames = 5) {
  let n = 0;
  return {
    kws: { accept: () => [] },
    vad: {
      accept() { n++; }, detected: false, clear() {},
      drain: () => (n === frames ? [new Float32Array(16000).map((_, i) => 0.3 * Math.sin(i / 5))] : []),
    },
  };
}

/** @param {number} port @param {string} token */
async function body(port, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/body`);
  /** @type {any[]} */ const msgs = [];
  ws.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(String(d));
    if (m.type === 'ping') return ws.send(JSON.stringify({ type: 'pong' }));
    msgs.push(m);
  });
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL, token }));
  await until(() => msgs.length > 0);
  return { ws, msgs };
}

test('a body with its character\'s token is welcomed by name and told its state', async () => {
  const chars = tempCharacters();
  const a = chars.add('a');
  const server = createBrainServer({
    dir: chars.dir, fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => onceEars(), log: () => {},
  });
  const port = await server.listen(0);
  const b = await body(port, a.token);
  assert.deepEqual(b.msgs[0], { type: 'welcome', name: 'a' });
  await until(() => b.msgs.some((m) => m.type === 'state' && m.state === 'LISTENING'));
  b.ws.close();
  await server.close();
});

test('a wrong token and an unfinished character are told why', async () => {
  const chars = tempCharacters();
  const half = chars.add('half', (cfg) => { cfg.tts.apiKey = ''; });
  const server = createBrainServer({
    dir: chars.dir, sfx: new Map(), earcons: renderEarcons(), log: () => {},
    makeEars: () => { throw new Error('no robot expected'); },
  });
  const port = await server.listen(0);
  const wrong = await body(port, '0'.repeat(32));
  assert.deepEqual(wrong.msgs[0], { type: 'reject', reason: 'token' });
  const unfinished = await body(port, half.token);
  assert.deepEqual(unfinished.msgs[0], { type: 'reject', reason: 'unconfigured' });
  wrong.ws.close(); unfinished.ws.close();
  await server.close();
});

test('two characters talk at once, each with its own voice and key', async () => {
  const chars = tempCharacters();
  const a = chars.add('a', (cfg) => { cfg.tts.voice = 'alloy'; cfg.llm.apiKey = 'key-a'; });
  const b = chars.add('b', (cfg) => { cfg.tts.voice = 'nova'; cfg.llm.apiKey = 'key-b'; });
  const fetch = fakeFetch();
  /** @type {string[]} */ const auth = [];
  const spy = /** @type {typeof fetch} */ (async (url, init) => {
    if (String(url).endsWith('/chat/completions')) auth.push(String(/** @type {any} */ (init?.headers)?.Authorization));
    return fetch(url, init);
  });
  const server = createBrainServer({
    dir: chars.dir, fetch: spy, sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => onceEars(), log: () => {}, slackMs: 0,
  });
  const port = await server.listen(0);
  const ba = await body(port, a.token);
  const bb = await body(port, b.token);
  for (const x of [ba, bb]) await until(() => x.msgs.some((m) => m.state === 'LISTENING'));
  await new Promise((r) => setTimeout(r, 150));      // the wake earcon's gate
  const frame = new Uint8Array(3200);
  await until(() => {
    ba.ws.send(frame); bb.ws.send(frame);
    return fetch.calls.filter((c) => c.url.endsWith('/audio/speech')).length === 2;
  }, 5000);
  const voices = fetch.calls.filter((c) => c.url.endsWith('/audio/speech')).map((c) => c.body.voice).sort();
  assert.deepEqual(voices, ['alloy', 'nova']);
  assert.deepEqual(auth.sort(), ['Bearer key-a', 'Bearer key-b']);
  ba.ws.close(); bb.ws.close();
  await server.close();
});

test('a dry-run character answers a body with no car, and only the brain sees the move', async () => {
  const chars = tempCharacters();
  const a = chars.add('a', (cfg) => { cfg.body.id = 'dry-run'; });
  /** @type {string[]} */ const lines = [];
  const server = createBrainServer({
    dir: chars.dir, fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => onceEars(), log: (l) => lines.push(l), slackMs: 0,
  });
  const port = await server.listen(0);
  const b = await body(port, a.token);
  await until(() => b.msgs.some((m) => m.state === 'LISTENING'));
  await new Promise((r) => setTimeout(r, 150));      // the wake earcon's gate
  const frame = new Uint8Array(3200);
  await until(() => { b.ws.send(frame); return lines.some((l) => l.includes('dry-run: move')); });
  assert.ok(lines.includes('[a] dry-run: move forward/straight 600ms'));
  assert.ok(!b.msgs.some((m) => m.type === 'move'));
  b.ws.close();
  await server.close();
});

/**
 * A screen client: hello, then collect binary frames.
 * @param {number} port @param {string} token @param {{ w: number, h: number }} [size]
 */
async function screen(port, token, size = undefined) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${SCREEN_PATH}`);
  /** @type {any[]} */ const texts = [];
  /** @type {Buffer[]} */ const frames = [];
  ws.on('message', (d, bin) => {
    if (bin) { frames.push(/** @type {Buffer} */ (d)); return; }
    const msg = JSON.parse(String(d));
    texts.push(msg);
    if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
  });
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL, token, ...(size === undefined ? {} : { screen: size }) }));
  return { ws, texts, frames };
}

/**
 * A plugin body whose screen is its own `frames/` directory: one lying rest,
 * each frame's bytes `<tag><n>`, so a screen says which body drew it.
 * @param {string} root
 * @param {string} id
 * @param {string} tag
 * @param {number} [frames]
 */
function pluginWithFrames(root, id, tag, frames = 1) {
  const dir = join(root, id);
  mkdirSync(join(dir, 'frames', '320x240', 'rest-lie'), { recursive: true });
  for (let i = 0; i < frames; i++) {
    writeFileSync(join(dir, 'frames', '320x240', 'rest-lie', `${String(i).padStart(3, '0')}.jpg`), `${tag}${i}`);
  }
  writeFileSync(join(dir, 'frames', 'manifest.json'), JSON.stringify({
    sizes: ['320x240'],
    anims: { 'rest-lie': { fps: 10, loop: true, frames } },
  }));
  writeFileSync(join(dir, 'body.json'), JSON.stringify(manifest(id, {
    capabilities: ['hear', 'speak', 'show'],
    channels: ['audio-in', 'audio-out', 'screen'],
    display: { anims: id },
  })));
}

/**
 * A plugin that names a custom screen but ships no `frames/` beside it.
 * @param {string} root
 * @param {string} id
 */
function pluginWithoutFrames(root, id) {
  mkdirSync(join(root, id), { recursive: true });
  writeFileSync(join(root, id, 'body.json'), JSON.stringify(manifest(id, {
    capabilities: ['hear', 'speak', 'show'],
    channels: ['audio-in', 'audio-out', 'screen'],
    display: { anims: id },
  })));
}

test('a body whose own frames are missing still connects, draws nothing, and says so once', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-frames-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  pluginWithoutFrames(root, 'ghost-dog');
  registerPlugins(loadPlugins(root).bodies);
  t.after(() => registerPlugins({}));

  const chars = tempCharacters();
  const a = chars.add('a', (cfg) => { cfg.body = { id: 'a', template: 'ghost-dog' }; });
  /** @type {string[]} */ const lines = [];
  const server = createBrainServer({
    dir: chars.dir, fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => onceEars(), log: (line) => lines.push(line),
    // A builtin dog is loaded: a source that failed must not quietly become it.
    petFrames: new Map([['rest-lie', {
      fps: 10, loop: true, count: 1, bySize: new Map([['320x240', [Buffer.from('i0')]]]),
    }]]),
  });
  const port = await server.listen(0);
  const s = await screen(port, a.token);
  const b = await body(port, a.token);
  await until(() => b.msgs.some((m) => m.state === 'LISTENING'));
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(s.frames, [], 'a missing source drew the builtin dog');
  const said = lines.filter((line) => /no frames directory/.test(line));
  assert.equal(said.length, 1, `expected one line, got ${JSON.stringify(lines)}`);
  assert.match(said[0], /^\[a\] .*no frames directory for ghost-dog/);
  b.ws.close(); s.ws.close();
  await server.close();
});

test('two bodies with their own frames each stream their own, with no leak', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-frames-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  pluginWithFrames(root, 'dog-a', 'a');
  pluginWithFrames(root, 'dog-b', 'b');
  registerPlugins(loadPlugins(root).bodies);
  t.after(() => registerPlugins({}));

  const chars = tempCharacters();
  const a = chars.add('a', (cfg) => { cfg.body = { id: 'a', template: 'dog-a' }; });
  const b = chars.add('b', (cfg) => { cfg.body = { id: 'b', template: 'dog-b' }; });
  const server = createBrainServer({
    dir: chars.dir, fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => onceEars(), log: () => {},
    // Present, and different from both: neither custom body may fall back to it.
    petFrames: new Map([['rest-lie', {
      fps: 10, loop: true, count: 1, bySize: new Map([['320x240', [Buffer.from('i0')]]]),
    }]]),
  });
  const port = await server.listen(0);
  const sa = await screen(port, a.token);
  const sb = await screen(port, b.token);
  const ba = await body(port, a.token);
  const bb = await body(port, b.token);
  await until(() => sa.frames.length > 0 && sb.frames.length > 0);
  assert.equal(sa.frames[0].toString(), 'a0');
  assert.equal(sb.frames[0].toString(), 'b0');
  ba.ws.close(); bb.ws.close(); sa.ws.close(); sb.ws.close();
  await server.close();
});

test('/screen is taken by the screen link, welcomes a token, and streams the pet', async () => {
  const chars = tempCharacters();
  const a = chars.add('a', (cfg) => { cfg.body.id = 'pet'; });
  const server = createBrainServer({
    dir: chars.dir, fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => onceEars(), log: () => {},
    petFrames: new Map([['rest-lie', {
      fps: 10, loop: true, count: 2,
      bySize: new Map([
        ['320x240', [Buffer.from('i0'), Buffer.from('i1')]],
        ['240x240', [Buffer.from('j0'), Buffer.from('j1')]],
      ]),
    }]]),
  });
  const port = await server.listen(0);
  const s = await screen(port, a.token);
  await until(() => s.texts.length > 0);
  assert.deepEqual(s.texts[0], { type: 'welcome', name: 'a' }, 'the upgrade was not answered with a 400');

  // Before its body is up there is nothing to animate; once it is, frames flow.
  assert.equal(s.frames.length, 0);
  const b = await body(port, a.token);
  await until(() => s.frames.length > 0);
  assert.equal(s.frames[0].toString(), 'i0');
  assert.deepEqual(b.msgs[0], { type: 'welcome', name: 'a' });
  b.ws.close(); s.ws.close();
  await server.close();
});

test('two screens of one character each get their own size', async () => {
  const chars = tempCharacters();
  const a = chars.add('a', (cfg) => { cfg.body.id = 'pet'; });
  const server = createBrainServer({
    dir: chars.dir, fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => onceEars(), log: () => {},
    petFrames: new Map([['rest-lie', {
      fps: 10, loop: true, count: 2,
      bySize: new Map([
        ['320x240', [Buffer.from('i0'), Buffer.from('i1')]],
        ['240x240', [Buffer.from('j0'), Buffer.from('j1')]],
      ]),
    }]]),
  });
  const port = await server.listen(0);
  const wide = await screen(port, a.token, { w: 320, h: 240 });
  const square = await screen(port, a.token, { w: 240, h: 240 });
  const b = await body(port, a.token);
  await until(() => wide.frames.length > 0 && square.frames.length > 0);
  assert.equal(wide.frames[0].toString(), 'i0');
  assert.equal(square.frames[0].toString(), 'j0', 'the same frame, in the square screen\'s own size');
  b.ws.close(); wide.ws.close(); square.ws.close();
  await server.close();
});

test('a screen with a bad token is refused, and the body path still takes its own', async () => {
  const chars = tempCharacters();
  const a = chars.add('a');
  const server = createBrainServer({
    dir: chars.dir, fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => onceEars(), log: () => {},
  });
  const port = await server.listen(0);
  const s = await screen(port, '0'.repeat(32));
  await until(() => s.texts.length > 0);
  assert.deepEqual(s.texts[0], { type: 'reject', reason: 'token' });
  const b = await body(port, a.token);
  assert.deepEqual(b.msgs[0], { type: 'welcome', name: 'a' });
  b.ws.close(); s.ws.close();
  await server.close();
});
