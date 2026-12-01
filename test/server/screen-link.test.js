import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import WebSocket from 'ws';
import { createScreenLink } from '../../server/screen-link.js';
import { PROTOCOL, SCREEN_PATH } from '../../core/protocol.js';

/** @param {Partial<Parameters<typeof createScreenLink>[0]>} [opts] */
async function rig(opts = {}) {
  const http = createServer();
  /** @type {string[]} */ const logged = [];
  const link = createScreenLink({
    server: http,
    admit: (/** @type {string} */ t) => (t === 'bad' ? 'token' : { id: t, name: `n-${t}` }),
    log: (line) => logged.push(line),
    pingMs: 50,
    ...opts,
  });
  await new Promise((r) => http.listen(0, () => r(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (http.address()).port;
  return {
    link, logged,
    url: `ws://127.0.0.1:${port}${SCREEN_PATH}`,
    close: () => { link.close(); http.close(); },
  };
}

/**
 * Connect, say hello, resolve with the first reply (welcome or reject).
 * `screen` is left out of the message when undefined: an old firmware's hello.
 */
async function hello(/** @type {string} */ url, protocol = PROTOCOL, token = 'a', /** @type {any} */ screen = undefined) {
  const ws = new WebSocket(url);
  /** @type {any[]} */ const texts = [];
  /** @type {Buffer[]} */ const frames = [];
  ws.on('message', (d, bin) => {
    if (bin) { frames.push(/** @type {Buffer} */ (d)); return; }
    const msg = JSON.parse(String(d));
    texts.push(msg);
    // A real screen answers pings; without this the watchdog (50 ms here)
    // hangs up in the middle of a test that waits.
    if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
  });
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ type: 'hello', protocol, token, ...(screen === undefined ? {} : { screen }) }));
  await until(() => texts.length > 0);
  return { ws, texts, frames };
}

async function until(/** @type {() => boolean} */ pred, ms = 2000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

test('a screen with a token is welcomed, then gets frames as binary', async () => {
  const r = await rig();
  const s = await hello(r.url);
  assert.deepEqual(s.texts[0], { type: 'welcome', name: 'n-a' });
  r.link.show('a', () => Buffer.from('jpg'));
  await until(() => s.frames.length === 1);
  assert.equal(s.frames[0].toString(), 'jpg');
  s.ws.close();
  r.close();
});

test('a hello without a size is a 320×240 screen', async () => {
  const r = await rig();
  const s = await hello(r.url);
  /** @type {string[]} */ const asked = [];
  r.link.show('a', (size) => { asked.push(size); return Buffer.from(size); });
  assert.deepEqual(asked, ['320x240'], 'the old firmware sends no screen field');
  await until(() => s.frames.length === 1);
  assert.equal(s.frames[0].toString(), '320x240');
  s.ws.close();
  r.close();
});

test('two screens of different sizes each get their own picture', async () => {
  const r = await rig();
  const wide = await hello(r.url, PROTOCOL, 'a', { w: 320, h: 240 });
  const square = await hello(r.url, PROTOCOL, 'a', { w: 240, h: 240 });
  r.link.show('a', (size) => Buffer.from(size));
  await until(() => wide.frames.length === 1 && square.frames.length === 1);
  assert.equal(wide.frames[0].toString(), '320x240');
  assert.equal(square.frames[0].toString(), '240x240');
  wide.ws.close(); square.ws.close();
  r.close();
});

test('a malformed size is refused', async () => {
  const r = await rig();
  const bad = [{ w: '320', h: 240 }, { w: 0, h: 240 }, { w: 320 }, [320, 240], { w: 4096, h: 240 }];
  for (const screen of bad) {
    const s = await hello(r.url, PROTOCOL, 'a', screen);
    assert.deepEqual(s.texts[0], { type: 'reject', reason: 'screen' }, JSON.stringify(screen));
    s.ws.close();
  }
  assert.equal(r.link.count('a'), 0);
  r.close();
});

test('a size with no frames stays connected, blank, and is logged once', async () => {
  const r = await rig();
  const s = await hello(r.url, PROTOCOL, 'a', { w: 480, h: 320 });
  assert.deepEqual(s.texts[0], { type: 'welcome', name: 'n-a' });
  for (let i = 0; i < 5; i++) r.link.show('a', () => undefined);
  await new Promise((res) => setTimeout(res, 100));
  assert.equal(s.frames.length, 0);
  assert.equal(r.link.count('a'), 1, 'the screen is not disconnected');
  assert.equal(r.logged.filter((l) => l.includes('480x320')).length, 1, 'one line, not one per frame');
  s.ws.close();
  r.close();
});

test('a blank that finishes after a source change is dropped, and a later tick sends', async () => {
  /** @type {{ release: ((jpeg: Buffer) => void) | null }} */
  const pending = { release: null };
  const r = await rig({
    renderBlank: () => new Promise((resolve) => { pending.release = resolve; }),
  });
  const s = await hello(r.url);
  let current = true;
  const stale = r.link.blank('a', () => current);
  current = false;
  const firstRender = pending.release;
  assert.ok(firstRender, 'the tick started a render');
  firstRender(Buffer.from('stale'));
  await stale;
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(s.frames.length, 0, 'a blank for a replaced source is not sent');

  // The next tick, with the source still missing, does send.
  const live = r.link.blank('a', () => true);
  const secondRender = pending.release;
  assert.ok(secondRender, 'the second tick started a render');
  secondRender(Buffer.from('blank'));
  await live;
  await until(() => s.frames.length === 1);
  assert.equal(s.frames[0].toString(), 'blank');
  s.ws.close();
  r.close();
});

test('a protocol 2 board keeps its screen on a protocol 3 brain', async () => {
  const r = await rig();
  const old = await hello(r.url, 2, 'a', { w: 320, h: 240 });
  assert.deepEqual(old.texts[0], { type: 'welcome', name: 'n-a' });
  old.ws.close();
  r.close();
});

test('a bad token, a wrong protocol and a stranger origin are refused', async () => {
  const r = await rig({ allowedOrigins: ['http://ok.test'] });
  const badToken = await hello(r.url, PROTOCOL, 'bad');
  assert.deepEqual(badToken.texts[0], { type: 'reject', reason: 'token' });
  const badProtocol = await hello(r.url, PROTOCOL + 1);
  assert.deepEqual(badProtocol.texts[0], { type: 'reject', reason: 'protocol' });
  const stranger = new WebSocket(r.url, { origin: 'http://evil.test' });
  /** @type {any[]} */ const strangerMsgs = [];
  stranger.on('message', (d, bin) => { if (!bin) strangerMsgs.push(JSON.parse(String(d))); });
  await new Promise((res) => stranger.once('open', res));
  stranger.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL, token: 'a' }));
  await until(() => strangerMsgs.length > 0);
  assert.deepEqual(strangerMsgs[0], { type: 'reject', reason: 'origin' });
  for (const ws of [badToken.ws, badProtocol.ws, stranger]) ws.close();
  r.close();
});

test('several screens on one character all get the frame', async () => {
  const r = await rig();
  const one = await hello(r.url);
  const two = await hello(r.url);
  assert.equal(r.link.count('a'), 2);
  r.link.show('a', () => Buffer.from('x'));
  await until(() => one.frames.length === 1 && two.frames.length === 1);
  one.ws.close(); two.ws.close();
  r.close();
});

test('a frame for a character with no screen is a no-op', async () => {
  const r = await rig();
  assert.equal(r.link.count('nobody'), 0);
  r.link.show('nobody', () => Buffer.from('x'));
  r.close();
});

test('a frame is skipped when the socket is over its buffer, never queued', async () => {
  // A socket that is genuinely backed up cannot be built from the client side
  // without private APIs: ws reports the kernel's bufferedAmount, which drains
  // as fast as localhost can take 64 kB. So the threshold itself is the lever:
  // with maxBuffered below any possible bufferedAmount, every frame must be
  // skipped rather than queued. The behaviour under a real stall is the same
  // line of code — spec §5 wants frames dropped, not latency accumulated.
  const r = await rig({ maxBuffered: -1 });
  const s = await hello(r.url);
  try {
    assert.deepEqual(s.texts[0], { type: 'welcome', name: 'n-a' });
    for (let i = 0; i < 5; i++) r.link.show('a', () => Buffer.alloc(1024, i));
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(s.frames.length, 0, 'nothing was queued');
  } finally {
    s.ws.close();
    r.close();
  }
});

test('a closed screen is forgotten', async () => {
  const r = await rig();
  const s = await hello(r.url);
  assert.equal(r.link.count('a'), 1);
  s.ws.close();
  await until(() => r.link.count('a') === 0);
  r.close();
});
