import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request, createServer } from 'node:http';
import WebSocket from 'ws';
import sharp from 'sharp';
import { createBrainServer } from '../../server/brain-server.js';
import { createAdminApi, setupIdFor } from '../../server/admin-api.js';
import { loadPlugins } from '../../server/plugin-bodies.js';
import { createDistPages, FIXTURES_DIR } from '../../server/dist-pages.js';
import { renderEarcons } from '../../server/audio/render.js';
import { connectFakeBody } from '../../server/fake-body.js';
import { PROTOCOL } from '../../core/protocol.js';
import { TEMPLATES, registerPlugins } from '../../core/bodies.js';
import { tempCharacters, fakeFetch, until } from './helpers.js';

const W = { 'X-Bot-Reborn': '1', 'Content-Type': 'application/json' };

function dist() {
  const d = mkdtempSync(join(tmpdir(), 'dist-'));
  mkdirSync(join(d, 'admin'));
  writeFileSync(join(d, 'admin', 'index.html'), '<!doctype html><title>admin</title>');
  mkdirSync(join(d, 'assets'));
  writeFileSync(join(d, 'assets', 'app.js'), 'console.log(1)');
  return d;
}

/**
 * A modules directory holding this repository's LED module, and an empty
 * bodies directory beside it: what an install writes must not be the real home.
 * @returns {{ modulesDir: string, bodiesDir: string }}
 */
function moduleDirs() {
  const root = mkdtempSync(join(tmpdir(), 'modules-'));
  const modulesDir = join(root, 'modules');
  mkdirSync(join(modulesDir, 'led-module'), { recursive: true });
  writeFileSync(join(modulesDir, 'led-module', 'module.json'),
    readFileSync(new URL('../../modules/led-module/module.json', import.meta.url)));
  return { modulesDir, bodiesDir: join(root, 'bodies') };
}

async function rig(chars = tempCharacters(), dirs = {}) {
  const server = createBrainServer({
    dir: chars.dir, pages: () => createDistPages({ dist: dist(), fixtures: FIXTURES_DIR }), fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => ({ kws: { accept: () => [] }, vad: { accept() {}, detected: false, drain: () => [], clear() {} } }),
    log: () => {},
    ...dirs,
  });
  const port = await server.listen(0);
  const base = `http://127.0.0.1:${port}`;
  /** @param {string} path @param {RequestInit} [init] */
  const call = async (path, init) => {
    const r = await fetch(base + path, init);
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body, type: r.headers.get('content-type') };
  };
  return { chars, server, port, call };
}

test('the list has names, readiness and presence — never keys or tokens', async () => {
  const r = await rig();
  const a = r.chars.add('a');
  const { status, body } = await r.call('/api/characters');
  assert.equal(status, 200);
  assert.deepEqual(body, [{
    id: 'a', name: 'a', ready: true, online: false,
    motion: 'toy', verbs: ['drive', 'halt', 'voice'], setupId: setupIdFor(a.token),
    // The workbench asks which body this is and which tools it has; names and a
    // template are not enough to answer either.
    bodyId: 'toy', actionNames: ['move', 'cruise', 'stop', 'play_sound'],
  }]);
  await r.server.close();
});

test('the plugin bodies the server loaded are offered to the admin', async (t) => {
  // The registry is process-wide and filled at startup; a test fills it the
  // same way the loader would, then the API reads it.
  const example = {
    name: 'point_it', label: { en: 'Point it', zh: '指向' }, say: 'Point the servo.',
    run: [{ command: 'point' }],
  };
  const note = { en: 'Bench.', zh: '台面。' };
  registerPlugins({
    'my-servo': {
      ...structuredClone(TEMPLATES.none),
      id: 'my-servo',
      label: { en: 'Servo', zh: '舵机' },
      parts: ['esp32', 'sg90'],
      commands: [{ name: 'point', run: [{ op: 'pin.write', args: { pin: 'sig', value: 1 } }], timeoutMs: 100 }],
      resources: [{ kind: 'gpio', name: 'sig', gpio: 5, direction: 'output', safe: 0 }],
      actions: [example],
      note,
    },
  });
  t.after(() => registerPlugins({}));
  const r = await rig();
  t.after(() => r.server.close());
  const { status, body } = await r.call('/api/bodies');
  assert.equal(status, 200);
  assert.deepEqual(body, [{
    id: 'my-servo',
    label: { en: 'Servo', zh: '舵机' },
    parts: ['esp32', 'sg90'],
    commands: [{ name: 'point', run: [{ op: 'pin.write', args: { pin: 'sig', value: 1 } }], timeoutMs: 100 }],
    resources: [{ kind: 'gpio', name: 'sig', gpio: 5, direction: 'output', safe: 0 }],
    // The manifest's tools and the bench's sentence travel too: the page reads
    // the examples an adoption would write and the note a card shows.
    examples: [example],
    note,
  }]);
});

test('a plugin body is offered with the manifest it was loaded from', async (t) => {
  // A bench body is not just its resolved body: adoptable, ending, behaviors
  // and display only exist in the file. The page saves a plugin back, so the
  // file has to travel with the row.
  const file = JSON.parse(readFileSync(
    new URL('../../sim/bodies/button-led/body.json', import.meta.url), 'utf8',
  ));
  file.vendor = { board: 'acme' };
  const dir = mkdtempSync(join(tmpdir(), 'plugin-manifest-'));
  mkdirSync(join(dir, 'button-led'));
  writeFileSync(join(dir, 'button-led', 'body.json'), JSON.stringify(file));
  const { bodies, problems } = loadPlugins(dir);
  assert.deepEqual(problems, []);
  registerPlugins(bodies);
  t.after(() => { registerPlugins({}); rmSync(dir, { recursive: true, force: true }); });
  const r = await rig();
  t.after(() => r.server.close());

  const row = (await r.call('/api/bodies')).body[0];
  assert.equal(row.id, 'button-led');
  // The fields the page already read are still there.
  assert.deepEqual(row.parts, file.parts);
  assert.deepEqual(row.wiring, file.wiring);
  // And the manifest the save merges into keeps what the resolved body drops.
  assert.equal(row.manifest.adoptable, false);
  assert.equal(row.manifest.ending, 'Press the button');
  assert.equal(row.manifest.behaviors.length, 2);
  assert.equal(row.manifest.behaviors[0].run[0].command, 'led_on');
  assert.deepEqual(row.manifest.vendor, { board: 'acme' });
  // The file named no abilities, so the page is not handed the voice-only
  // defaults as if the author had written them.
  assert.equal('capabilities' in row.manifest.hardware, false);
  assert.equal('template' in row.manifest, false);
  assert.equal('fixedTools' in row.manifest, false);
});

test('with no plugin installed, the admin is offered none', async (t) => {
  registerPlugins({});
  const r = await rig();
  t.after(() => r.server.close());
  assert.deepEqual((await r.call('/api/bodies')).body, []);
});

test('modules are listed with their examples, then installed', async (t) => {
  registerPlugins({});
  t.after(() => registerPlugins({}));
  const r = await rig(tempCharacters(), moduleDirs());
  t.after(() => r.server.close());
  const list = (await r.call('/api/modules')).body;
  assert.equal(list[0].id, 'led-module');
  assert.equal(list[0].installed, false);
  assert.equal(list[0].examples.length, 2);
  assert.deepEqual(list[0].commands, ['led_on', 'led_off']);
  assert.deepEqual(list[0].note, { en: 'Works on the bench; the board needs the bridge firmware.', zh: '模拟器里可用；真板需要 bridge 固件。' });
  assert.deepEqual(list[0].parts, ['esp32', 'led-5mm', 'resistor']);

  const posted = await r.call('/api/modules/led-module/install', { method: 'POST', headers: W });
  assert.equal(posted.status, 200);
  assert.equal(posted.body.body.id, 'led-module');

  const after = (await r.call('/api/modules')).body;
  assert.equal(after[0].installed, true);
  const bodies = (await r.call('/api/bodies')).body;
  assert.deepEqual(bodies.map((/** @type {any} */ b) => b.id), ['led-module']);
});

test('modules and bodies both carry the wiring', async (t) => {
  registerPlugins({});
  t.after(() => registerPlugins({}));
  const r = await rig(tempCharacters(), moduleDirs());
  t.after(() => r.server.close());
  const listed = (await r.call('/api/modules')).body;
  assert.deepEqual(listed[0].wiring.links.map((/** @type {any} */ l) => l.a), ['esp:GPIO5', 'r:2', 'led:K']);

  // The other half of the catalogue: the body an install wrote, read back. Its
  // wiring travels with it, or the workbench cannot draw its project.
  await r.call('/api/modules/led-module/install', { method: 'POST', headers: W });
  const bodies = (await r.call('/api/bodies')).body;
  assert.deepEqual(bodies[0].wiring.links.map((/** @type {any} */ l) => l.a), ['esp:GPIO5', 'r:2', 'led:K']);
  // Parts travel too: a body with no parts is a body the workbench cannot draw
  // a project for, and a save that copies it would be refused as empty.
  assert.deepEqual(bodies[0].parts, ['esp32', 'led-5mm', 'resistor']);
});

test('the module list is read-only and an install needs the page header', async (t) => {
  registerPlugins({});
  t.after(() => registerPlugins({}));
  const r = await rig(tempCharacters(), moduleDirs());
  t.after(() => r.server.close());
  const written = await r.call('/api/modules', { method: 'POST', headers: W });
  assert.equal(written.status, 405);
  // A non-GET without the header is refused before routing, as everywhere else.
  const bare = await r.call('/api/modules', { method: 'POST' });
  assert.equal(bare.status, 403);
});

test('an unknown module is a 404, not a path', async (t) => {
  registerPlugins({});
  t.after(() => registerPlugins({}));
  const r = await rig(tempCharacters(), moduleDirs());
  t.after(() => r.server.close());
  const res = await r.call('/api/modules/../../etc/install', { method: 'POST', headers: W });
  assert.equal(res.status, 404);
  // A percent-encoded dot segment is folded away by URL normalisation, so this
  // request never reaches the module route: the 404 is the missing path, not
  // the installer refusing a traversal. The route itself looks the id up in the
  // catalogue and never joins it to a directory.
  const encoded = await r.call('/api/modules/%2e%2e/install', { method: 'POST', headers: W });
  assert.equal(encoded.status, 404);
});

test('the setup id is a stable, non-secret fingerprint; the list leaks no credentials', async () => {
  const r = await rig();
  const a = r.chars.add('a', (cfg) => { cfg.llm.apiKey = 'secret-llm-key'; });
  const list = (await r.call('/api/characters')).body;
  const detail = (await r.call('/api/characters/a')).body;

  assert.match(list[0].setupId, /^[0-9a-f]{64}$/);
  assert.equal(list[0].setupId, setupIdFor(a.token));
  assert.equal(list[0].setupId, detail.setupId);
  assert.notEqual(list[0].setupId, a.token);
  assert.equal(list[0].setupId.includes(a.token), false);

  // The list is what the page polls: it must never carry the token or a key.
  assert.equal('token' in list[0], false);
  assert.equal('endpoints' in list[0], false);
  assert.equal(JSON.stringify(list).includes(a.token), false);
  assert.equal(JSON.stringify(list).includes(a.config.llm.apiKey), false);
  await r.server.close();
});

test('the summary carries when a body was first seen and first spoke, and only for that body', async () => {
  const chars = tempCharacters();
  chars.add('a');
  chars.add('b');
  const presence = {
    /** @param {string} id */
    of: (id) => (id === 'a' ? { lastSeenAt: 111, lastSpokeAt: 222 } : {}),
  };
  const server = createServer(createAdminApi({
    dir: chars.dir, link: { online: () => [], kick: () => false }, presence,
  }));
  await new Promise((resolve) => server.listen(0, () => resolve(undefined)));
  try {
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    const body = await (await fetch(`http://127.0.0.1:${port}/api/characters`)).json();
    const a = body.find((/** @type {any} */ c) => c.id === 'a');
    const b = body.find((/** @type {any} */ c) => c.id === 'b');
    assert.equal(a.lastSeenAt, 111);
    assert.equal(a.lastSpokeAt, 222);
    assert.equal('lastSeenAt' in b, false);
    assert.equal('lastSpokeAt' in b, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a body that connects is seen, a spoken reply is heard, and the wake beep is neither', async () => {
  const chars = tempCharacters();
  const me = chars.add('me');
  /** @type {Float32Array[]} */
  let segments = [];
  const server = createBrainServer({
    dir: chars.dir, pages: () => createDistPages({ dist: dist(), fixtures: FIXTURES_DIR }), fetch: fakeFetch(), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => ({
      kws: { accept: () => [] },
      vad: {
        accept() {}, detected: false,
        drain() { const q = segments; segments = []; return q; },
        clear() { segments = []; },
      },
    }),
    log: () => {},
  });
  const port = await server.listen(0);
  const body = await connectFakeBody(`ws://127.0.0.1:${port}/body`, { token: me.token });
  /** @returns {Promise<any[]>} */
  const list = async () => (await (await fetch(`http://127.0.0.1:${port}/api/characters`)).json());
  try {
    await body.waitFor((m) => m.type === 'state' && m.state === 'LISTENING');
    const seen = await list();
    assert.equal(typeof seen[0].lastSeenAt, 'number');
    assert.equal(seen[0].lastSpokeAt, undefined, 'the wake earcon is not speech');

    segments = [new Float32Array(16000).map((_, i) => 0.3 * Math.sin(i / 5))];
    // The wake earcon shuts the ears for its own length; keep feeding frames
    // the way a body does until the queued segment is taken.
    const deadline = Date.now() + 3000;
    while (!body.messages.some((m) => m.type === 'state' && m.state === 'THINKING')) {
      if (Date.now() > deadline) throw new Error(`no THINKING; got ${JSON.stringify(body.messages)}`);
      await body.sendPcm(new Int16Array(1600), { paceMs: 0 });
      await new Promise((r) => setTimeout(r, 20));
    }
    await body.waitFor((m) => m.type === 'state' && m.state === 'LISTENING'
      && body.messages.some((x) => x.state === 'SPEAKING'), 10000);
    const heard = await list();
    assert.equal(typeof heard[0].lastSpokeAt, 'number');
  } finally {
    body.close();
    await server.close();
  }
});

test('a caption preview answers with JPEG bytes, not JSON', async () => {
  const r = await rig();
  try {
    const res = await fetch(`http://127.0.0.1:${r.port}/api/screen/preview`, {
      method: 'POST', headers: W,
      body: JSON.stringify({ text: 'Hello 世界, this is a caption', lines: 2, maxChars: 18 }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const bytes = Buffer.from(await res.arrayBuffer());
    // A JPEG starts with SOI and ends with EOI; anything else is an error page.
    assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
    assert.deepEqual([...bytes.subarray(-2)], [0xff, 0xd9]);
    assert.ok(bytes.length > 500, `a frame, not a stub (${bytes.length} bytes)`);
  } finally {
    await r.server.close();
  }
});

test('a caption preview defaults to 320x240 and honours an explicit size', async () => {
  const r = await rig();
  try {
    /** @param {any} body */
    const frame = async (body) => {
      const res = await fetch(`http://127.0.0.1:${r.port}/api/screen/preview`, {
        method: 'POST', headers: W, body: JSON.stringify(body),
      });
      assert.equal(res.status, 200);
      return sharp(Buffer.from(await res.arrayBuffer())).metadata();
    };
    // The no-size request is the author's 320×240 panel.
    const byDefault = await frame({ text: 'One line', lines: 1, maxChars: 20 });
    assert.equal(byDefault.width, 320);
    assert.equal(byDefault.height, 240);
    // And the size in the body really selects the frame: a handler that always
    // drew the default would pass the magic-byte test and fail here.
    const small = await frame({ text: 'One line', lines: 1, maxChars: 20, size: '160x128' });
    assert.equal(small.width, 160);
    assert.equal(small.height, 128);
  } finally {
    await r.server.close();
  }
});

test('a caption preview refuses a wrong method and a body that is not JSON', async () => {
  const r = await rig();
  try {
    const wrong = await fetch(`http://127.0.0.1:${r.port}/api/screen/preview`);
    assert.equal(wrong.status, 405);
    assert.match(wrong.headers.get('content-type') ?? '', /^application\/json/);
    assert.equal(typeof (await wrong.json()).error, 'string');

    const notJson = await fetch(`http://127.0.0.1:${r.port}/api/screen/preview`, {
      method: 'POST', headers: W, body: 'not json',
    });
    assert.equal(notJson.status, 400);
    assert.match(notJson.headers.get('content-type') ?? '', /^application\/json/);
    assert.equal(typeof (await notJson.json()).error, 'string');
  } finally {
    await r.server.close();
  }
});

test('a caption preview refuses a bad size, limits or text with 400 JSON', async () => {
  const r = await rig();
  try {
    /** @param {any} body */
    const post = async (body) => {
      const res = await fetch(`http://127.0.0.1:${r.port}/api/screen/preview`, {
        method: 'POST', headers: W, body: JSON.stringify(body),
      });
      const type = res.headers.get('content-type') ?? '';
      assert.match(type, /^application\/json/, `${JSON.stringify(body)} is not JSON`);
      return { status: res.status, body: await res.json() };
    };
    const good = { text: 'hi', lines: 2, maxChars: 20 };
    const cases = [
      { ...good, size: '999x999' },
      { ...good, size: 320 },
      { ...good, lines: 0 },
      { ...good, lines: 5 },
      { ...good, lines: 1.5 },
      { ...good, maxChars: 9 },
      { ...good, maxChars: 201 },
      { ...good, maxChars: '20' },
      { ...good, text: '' },
      { ...good, text: '   ' },
      { ...good, text: 42 },
      { ...good, text: 'x'.repeat(1001) },
    ];
    for (const body of cases) {
      const out = await post(body);
      assert.equal(out.status, 400, JSON.stringify(body));
      assert.equal(typeof out.body.error, 'string', JSON.stringify(body));
      assert.ok(out.body.error.length > 0);
    }
  } finally {
    await r.server.close();
  }
});

test('a renderer that cannot draw answers 502, not a crash', async () => {
  const chars = tempCharacters();
  const server = createServer(createAdminApi({
    dir: chars.dir, link: { online: () => [], kick: () => false },
    captionRenderer: { render: async () => { throw new Error('sharp is unhappy'); } },
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  try {
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/screen/preview`, {
      method: 'POST', headers: W,
      body: JSON.stringify({ text: 'hi', lines: 1, maxChars: 20 }),
    });
    assert.equal(res.status, 502);
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
    const body = await res.json();
    assert.equal(typeof body.error, 'string');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a renderer whose image library cannot load answers 501 with its sentence', async () => {
  const chars = tempCharacters();
  const server = createServer(createAdminApi({
    dir: chars.dir, link: { online: () => [], kick: () => false },
    captionRenderer: {
      render: async () => { throw new Error('caption: the image renderer (sharp) could not load: nope'); },
    },
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  try {
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/screen/preview`, {
      method: 'POST', headers: W,
      body: JSON.stringify({ text: 'hi', lines: 1, maxChars: 20 }),
    });
    assert.equal(res.status, 501);
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
    const body = await res.json();
    assert.match(body.error, /sharp\) could not load: nope/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a new brain has not met anyone, even a body the last one met', async () => {
  const chars = tempCharacters();
  const a = chars.add('a');
  const first = await rig(chars);
  const body = await connectFakeBody(`ws://127.0.0.1:${first.port}/body`, { token: a.token });
  try {
    await body.waitFor((m) => m.type === 'state');
    assert.equal(typeof (await first.call('/api/characters')).body[0].lastSeenAt, 'number');
  } finally {
    body.close();
    await first.server.close();
  }

  const second = await rig(chars);
  try {
    assert.equal((await second.call('/api/characters')).body[0].lastSeenAt, undefined);
  } finally {
    await second.server.close();
  }
});

test('deleting and recreating a name keeps its id but not its setup identity or presence', async () => {
  const r = await rig();
  const first = r.chars.add('again');
  const body = await connectFakeBody(`ws://127.0.0.1:${r.port}/body`, { token: first.token });
  try {
    await until(() => body.messages.some((m) => m.type === 'state'));
    const before = (await r.call('/api/characters')).body[0];
    assert.equal(before.id, 'again');
    assert.equal(typeof before.lastSeenAt, 'number');

    await r.call('/api/characters/again', { method: 'DELETE', headers: W });
    await until(() => body.halted !== null);
    const made = await r.call('/api/characters', { method: 'POST', headers: W, body: JSON.stringify({ name: 'again' }) });
    assert.equal(made.body.id, 'again');
    assert.notEqual(made.body.token, first.token);

    const after = (await r.call('/api/characters')).body[0];
    assert.equal(after.id, 'again');
    assert.notEqual(after.setupId, before.setupId);
    assert.equal(after.lastSeenAt, undefined, 'the old generation’s presence must not follow the name');
    assert.equal(after.lastSpokeAt, undefined);
  } finally {
    body.close();
    await r.server.close();
  }
});

/** @param {string} url @param {Record<string, unknown>} hello */
async function sayHello(url, hello) {
  const ws = new WebSocket(url);
  /** @type {any[]} */ const msgs = [];
  ws.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(String(d));
    if (m.type === 'ping') return ws.send(JSON.stringify({ type: 'pong' }));
    msgs.push(m);
  });
  await new Promise((res) => ws.once('open', res));
  ws.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL, ...hello }));
  await until(() => msgs.length > 0);
  return { ws, msgs };
}

test('a connected phone says so without changing how the character moves, and the marker clears on reconnect', async () => {
  const r = await rig();
  const car = r.chars.add('car', (cfg) => { cfg.body.id = 'toy'; });
  const phone = await sayHello(`ws://127.0.0.1:${r.port}/body`, { token: car.token, body: 'phone' });
  try {
    assert.equal(phone.msgs[0].type, 'welcome');
    const withPhone = (await r.call('/api/characters')).body[0];
    assert.equal(withPhone.motion, 'toy');
    assert.equal(withPhone.bodyKind, 'phone');

    phone.ws.close();
    await until(() => phone.ws.readyState === WebSocket.CLOSED);
    await new Promise((res) => setTimeout(res, 50));

    const board = await sayHello(`ws://127.0.0.1:${r.port}/body`, { token: car.token });
    assert.equal(board.msgs[0].type, 'welcome');
    const afterBoard = (await r.call('/api/characters')).body[0];
    assert.equal('bodyKind' in afterBoard, false, 'an unmarked body must not inherit the last marker');
    board.ws.close();
  } finally {
    phone.ws.close();
    await r.server.close();
  }
});

test('the phone marker is ignored when admission fails', async () => {
  const r = await rig();
  const car = r.chars.add('car');
  const bad = await sayHello(`ws://127.0.0.1:${r.port}/body`, { token: '0'.repeat(32), body: 'phone' });
  try {
    assert.deepEqual(bad.msgs[0], { type: 'reject', reason: 'token' });
    const list = (await r.call('/api/characters')).body;
    assert.equal(list[0].id, car.id);
    assert.equal('bodyKind' in list[0], false);
  } finally {
    bad.ws.close();
    await r.server.close();
  }
});

test('the list says how each character moves, so the bench can tell a pet', async () => {
  const r = await rig();
  r.chars.add('petty', (cfg) => { cfg.body.id = 'pet'; });
  const { body } = await r.call('/api/characters');
  assert.equal(body[0].motion, 'pet');
  await r.server.close();
});

test('a body of its own answers with the template it follows', async (t) => {
  const r = await rig();
  t.after(() => r.server.close());
  r.chars.add('dog', (cfg) => { cfg.body.id = 'my-dog'; cfg.body.template = 'pet'; });
  const { body } = await r.call('/api/characters');
  assert.equal(body[0].motion, 'pet');
});

test('an old config with no template answers voice only, like the brain', async (t) => {
  const r = await rig();
  t.after(() => r.server.close());
  r.chars.add('bot', (cfg) => { cfg.body = { id: 'my-bot' }; });
  const { body } = await r.call('/api/characters');
  assert.equal(body[0].motion, 'none');
  assert.equal('template' in body[0], false, 'the list never rewrites the stored identity');
});

test('the list carries verbs for the simulator, not action names', async () => {
  const r = await rig();
  r.chars.add('petty', (cfg) => { cfg.body.id = 'pet'; });
  const { body } = await r.call('/api/characters');
  const pet = body[0];

  // What the bench asks is "can it pose?", so the list names the verb `pose`,
  // never the action that runs it.
  assert.ok(pet.verbs.includes('pose'));
  assert.ok(pet.verbs.includes('voice'), 'a bark is the voice verb');
  assert.equal(pet.verbs.includes('draw_card'), false);
  assert.equal(pet.verbs.includes('move'), false, 'no action name reaches the list');
  // The id stays beside it: an old tab still reads `motion`.
  assert.equal(pet.motion, 'pet');

  // A body's own actions answer for it, not its template: this one is called
  // `toy` and has no toy actions at all.
  r.chars.add('cards', (cfg) => {
    cfg.body.id = 'toy';
    cfg.body.actions = [{ name: 'sit', run: [{ verb: 'pose', args: { pose: 'sit' } }] }];
  });
  const toy = (await r.call('/api/characters')).body.find((/** @type {any} */ c) => c.id === 'cards');
  assert.deepEqual(toy.verbs, ['pose']);
  assert.equal(toy.motion, 'toy', 'the template name is beside it, not instead of it');
  await r.server.close();
});

test('create, read, patch by deep merge, rename without moving, delete', async () => {
  const r = await rig();
  const made = await r.call('/api/characters', { method: 'POST', headers: W, body: JSON.stringify({ name: 'rex' }) });
  assert.equal(made.status, 201);
  assert.match(made.body.token, /^[0-9a-f]{32}$/);
  const patched = await r.call('/api/characters/rex', {
    method: 'PATCH', headers: W, body: JSON.stringify({ name: '小黑', config: { tts: { voice: 'nova' } } }),
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.id, 'rex');
  assert.equal(patched.body.name, '小黑');
  assert.equal(patched.body.config.tts.voice, 'nova');
  assert.equal(patched.body.config.tts.model, made.body.config.tts.model);   // a sibling, untouched
  const read = await r.call('/api/characters/rex');
  assert.equal(read.body.token, made.body.token);
  const gone = await r.call('/api/characters/rex', { method: 'DELETE', headers: W });
  assert.equal(gone.status, 200);
  assert.equal((await r.call('/api/characters/rex')).status, 404);
  await r.server.close();
});

test('bad input is a 400 with a reason, an unknown id a 404', async () => {
  const r = await rig();
  r.chars.add('a');
  const dup = await r.call('/api/characters', { method: 'POST', headers: W, body: JSON.stringify({ name: 'a' }) });
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /already exists/);
  const bad = await r.call('/api/characters', { method: 'POST', headers: W, body: JSON.stringify({ name: '../x' }) });
  assert.equal(bad.status, 400);
  const junk = await r.call('/api/characters', { method: 'POST', headers: W, body: '{not json' });
  assert.equal(junk.status, 400);
  assert.equal((await r.call('/api/characters/nobody')).status, 404);
  await r.server.close();
});

test('a write without the custom header is refused, so another page cannot make one', async () => {
  const r = await rig();
  const res = await r.call('/api/characters', {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ name: 'x' }),
  });
  assert.equal(res.status, 403);
  assert.deepEqual((await r.call('/api/characters')).body, []);
  await r.server.close();
});

test('a request naming another host is refused, page and API alike', async () => {
  const r = await rig();
  for (const path of ['/', '/api/characters']) {
    const status = await new Promise((resolve) => {
      request({ host: '127.0.0.1', port: r.port, path, headers: { Host: 'evil.example' } },
        (res) => { res.resume(); resolve(res.statusCode); }).end();
    });
    assert.equal(status, 403, path);
  }
  await r.server.close();
});

test('re-keying an online character drops its body, and the old token no longer works', async () => {
  const r = await rig();
  const a = r.chars.add('a');
  const url = `ws://127.0.0.1:${r.port}/body`;
  const body = await connectFakeBody(url, { token: a.token });
  await until(() => body.messages.some((m) => m.type === 'state'));
  assert.equal((await r.call('/api/characters')).body[0].online, true);
  const res = await r.call('/api/characters/a/token', { method: 'POST', headers: W });
  assert.notEqual(res.body.token, a.token);
  await until(() => body.halted !== null);
  await assert.rejects(connectFakeBody(url, { token: a.token }), /reject.*token|"reason":"token"/);
  await r.server.close();
});

test('deleting an online character drops its body', async () => {
  const r = await rig();
  const a = r.chars.add('a');
  const body = await connectFakeBody(`ws://127.0.0.1:${r.port}/body`, { token: a.token });
  await until(() => body.messages.some((m) => m.type === 'state'));
  await r.call('/api/characters/a', { method: 'DELETE', headers: W });
  await until(() => body.halted !== null);
  await r.server.close();
});

test('the page, its assets and the check clips are served; nothing outside them is', async () => {
  const r = await rig();
  const page = await r.call('/');
  assert.equal(page.status, 200);
  assert.match(String(page.type), /text\/html/);
  assert.match(String((await r.call('/assets/app.js')).type), /javascript/);
  const clip = await r.call('/fixtures/check-en.wav');
  assert.equal(clip.status, 200);
  assert.match(String(clip.type), /audio\/wav/);
  assert.equal((await r.call('/fixtures/../../package.json')).status, 404);
  assert.equal((await r.call('/%2e%2e/package.json')).status, 404);
  assert.equal((await r.call('/fixtures/mine.wav')).status, 404);
  await r.server.close();
});

test('an empty characters directory still serves an empty list', async () => {
  const r = await rig();
  assert.deepEqual((await r.call('/api/characters')).body, []);
  await r.server.close();
});

test('an unbuilt page says how to build it', async () => {
  const chars = tempCharacters();
  const server = createBrainServer({
    dir: chars.dir, pages: () => createDistPages({ dist: join(tmpdir(), 'no-such-dist'), fixtures: FIXTURES_DIR }), sfx: new Map(), earcons: renderEarcons(),
    makeEars: () => { throw new Error('no body'); }, log: () => {},
  });
  const port = await server.listen(0);
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 503);
  assert.match(await res.text(), /npm run build/);
  await server.close();
});

test('the page learns where a phone can reach this brain', async () => {
  const chars = tempCharacters();
  const server = createBrainServer({
    dir: chars.dir, sfx: new Map(), earcons: renderEarcons(), log: () => {},
    makeEars: () => { throw new Error('no robot expected'); },
    addresses: () => ['192.168.1.5', '10.0.0.7'],
  });
  const port = await server.listen(0);
  const r = await fetch(`http://127.0.0.1:${port}/api/lan`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { port, addresses: ['192.168.1.5', '10.0.0.7'] });
  await server.close();
});

test('the phone addresses are the Wi-Fi ones: private, not tunnels, not bridges', async () => {
  const { lanAddressesFrom } = await import('../../server/admin-api.js');
  /** @param {string} address @param {boolean} [internal] */
  const v4 = (address, internal = false) => ({ family: 'IPv4', internal, address });
  const ifaces = {
    lo0: [v4('127.0.0.1', true)],
    en0: [v4('192.168.3.79')],
    bridge100: [v4('192.168.139.3')],
    bridge101: [v4('192.168.97.0')],
    utun7: [v4('198.18.0.1')],
    tailscale0: [v4('100.101.2.3')],
    en5: [v4('10.0.0.7'), { family: 'IPv6', internal: false, address: 'fe80::1' }],
    eth1: [v4('172.20.1.1'), v4('8.8.8.8')],
  };
  assert.deepEqual(lanAddressesFrom(ifaces), ['192.168.3.79', '10.0.0.7', '172.20.1.1']);
});

test('saved reflexes come back with the character, and are checked before they are written', async () => {
  const { REFLEX_PRESETS } = await import('../../core/reflex-presets.js');
  const r = await rig();
  await r.call('/api/characters', { method: 'POST', headers: W, body: JSON.stringify({ name: 'rex' }) });
  const fresh = await r.call('/api/characters/rex');
  assert.deepEqual(fresh.body.savedReflexes, []);
  const saved = { name: 'Mine', threshold: 0.7, state: fresh.body.config.reflex.state, question: REFLEX_PRESETS[1].question };
  const ok = await r.call('/api/characters/rex', { method: 'PATCH', headers: W, body: JSON.stringify({ savedReflexes: [saved] }) });
  assert.deepEqual(ok.body.savedReflexes, [saved]);
  const bad = await r.call('/api/characters/rex', { method: 'PATCH', headers: W, body: JSON.stringify({ savedReflexes: [{ ...saved, question: null }] }) });
  assert.equal(bad.status, 400);
  await r.server.close();
});

test('endpoints are kept per character, and checked before they are written', async () => {
  const r = await rig();
  await r.call('/api/characters', { method: 'POST', headers: W, body: JSON.stringify({ name: 'rex' }) });
  const groq = { id: 'groq', name: 'Groq', baseURL: 'https://api.groq.com/openai/v1', apiKey: 'gsk-1' };
  const first = await r.call('/api/characters/rex', {
    method: 'PATCH', headers: W, body: JSON.stringify({ endpoints: [groq] }),
  });
  assert.equal(first.status, 200);
  const mine = { id: 'ep-1', name: 'Home', baseURL: 'http://10.0.0.5:11434/v1', apiKey: 'k', custom: true };
  const second = await r.call('/api/characters/rex', {
    method: 'PATCH', headers: W, body: JSON.stringify({ endpoints: [groq, mine] }),
  });
  assert.deepEqual(second.body.endpoints, [groq, mine]);
  assert.equal(second.body.config.llm.apiKey, '', 'the layers are not touched by the list');
  const bad = await r.call('/api/characters/rex', { method: 'PATCH', headers: W, body: JSON.stringify({ endpoints: [{ id: 'a', name: 'a', baseURL: 'x', apiKey: 3 }] }) });
  assert.equal(bad.status, 400);
  const many = Array.from({ length: 51 }, (_, i) => ({ id: `ep-${i}`, name: 'n', baseURL: 'http://x', apiKey: '', custom: true }));
  const tooMany = await r.call('/api/characters/rex', { method: 'PATCH', headers: W, body: JSON.stringify({ endpoints: many }) });
  assert.equal(tooMany.status, 400);
  await r.server.close();
});

test('a body is adopted into a character over HTTP, and says what it dropped', async (t) => {
  registerPlugins({});
  t.after(() => registerPlugins({}));
  const r = await rig(tempCharacters(), moduleDirs());
  t.after(() => r.server.close());
  await r.call('/api/modules/led-module/install', { method: 'POST', headers: W });

  // A tarot character: its draw_card is not something the LED module can run.
  const tarot = r.chars.add('reader', (cfg) => {
    cfg.body = { template: 'tarot', actions: [{ name: 'draw_card', label: { en: 'Draw', zh: '抽牌' }, say: 'Draw.', run: [{ verb: 'draw' }] }] };
  });
  const before = JSON.parse(readFileSync(tarot.path, 'utf8'));
  assert.equal(before.config.body.template, 'tarot');

  const adopted = await r.call('/api/bodies/led-module/adopt', {
    method: 'POST', headers: W, body: JSON.stringify({ characterId: 'reader' }),
  });
  assert.equal(adopted.status, 200);
  assert.equal(adopted.body.body.template, 'led-module');
  assert.deepEqual(adopted.body.dropped, ['draw_card']);
  assert.deepEqual(adopted.body.body.tools.map((/** @type {any} */ a) => a.name), ['light_up', 'light_down']);

  const after = JSON.parse(readFileSync(tarot.path, 'utf8'));
  assert.equal(after.config.body.template, 'led-module');
  assert.equal(after.config.body.tools.length, 2);
});

test('a built-in body is adopted, and the template keeps its own actions', async (t) => {
  registerPlugins({});
  const r = await rig();
  t.after(() => r.server.close());
  const pet = r.chars.add('pet', (cfg) => { cfg.body = { id: 'none', template: 'none' }; });

  const adopted = await r.call('/api/bodies/pet/adopt', {
    method: 'POST', headers: W, body: JSON.stringify({ characterId: 'pet' }),
  });
  assert.equal(adopted.status, 200);
  // No tools of its own: null inherits the pet's pose and sound.
  assert.deepEqual(adopted.body.body, { id: 'pet', template: 'pet', tools: null });
  assert.deepEqual(adopted.body.dropped, []);

  const after = JSON.parse(readFileSync(pet.path, 'utf8'));
  assert.equal(after.config.body.template, 'pet');
  assert.equal(after.config.body.tools, null);

  const row = (await r.call('/api/characters')).body.find((/** @type {any} */ c) => c.id === 'pet');
  assert.equal(row.bodyId, 'pet');
  assert.deepEqual(row.actionNames, ['pose', 'play_sound']);
});

test('adopting a built-in body keeps the actions it can run and names the rest', async (t) => {
  registerPlugins({});
  const r = await rig();
  t.after(() => r.server.close());
  const pose = { name: 'pose', label: { en: 'Pose', zh: '摆姿势' }, say: 'Pose.', run: [{ verb: 'pose', args: { pose: 'sit' } }] };
  const move = { name: 'move', label: { en: 'Move', zh: '移动' }, say: 'Move.', run: [{ verb: 'drive', args: { drive: 'forward', steer: 'straight', ms: 500 } }] };
  const reader = r.chars.add('reader', (cfg) => { cfg.body = { template: 'tarot', actions: [pose, move] }; });

  const adopted = await r.call('/api/bodies/pet/adopt', {
    method: 'POST', headers: W, body: JSON.stringify({ characterId: 'reader' }),
  });
  assert.equal(adopted.status, 200);
  // A pet shows but does not drive: the pose survives, the move is named.
  assert.deepEqual(adopted.body.dropped, ['move']);
  assert.deepEqual(adopted.body.body.tools.map((/** @type {any} */ a) => a.name), ['pose']);

  const after = JSON.parse(readFileSync(reader.path, 'utf8'));
  assert.equal(after.config.body.template, 'pet');
  assert.deepEqual(after.config.body.tools.map((/** @type {any} */ a) => a.name), ['pose']);

  const row = (await r.call('/api/characters')).body.find((/** @type {any} */ c) => c.id === 'reader');
  assert.deepEqual(row.actionNames, ['pose']);
});

test('adopting needs an installed body and a real character', async (t) => {
  registerPlugins({});
  t.after(() => registerPlugins({}));
  const r = await rig(tempCharacters(), moduleDirs());
  t.after(() => r.server.close());
  r.chars.add('reader', () => {});

  // Not installed yet: the examples would read as unknown commands.
  const missing = await r.call('/api/bodies/led-module/adopt', {
    method: 'POST', headers: W, body: JSON.stringify({ characterId: 'reader' }),
  });
  assert.equal(missing.status, 404);

  await r.call('/api/modules/led-module/install', { method: 'POST', headers: W });
  const nobody = await r.call('/api/bodies/led-module/adopt', {
    method: 'POST', headers: W, body: JSON.stringify({ characterId: 'nobody' }),
  });
  assert.equal(nobody.status, 404);
  const bare = await r.call('/api/bodies/led-module/adopt', { method: 'POST', body: '{}' });
  assert.equal(bare.status, 403);
});

test('the character list says which body and which tools a character has', async (t) => {
  registerPlugins({});
  t.after(() => registerPlugins({}));
  const r = await rig(tempCharacters(), moduleDirs());
  t.after(() => r.server.close());
  await r.call('/api/modules/led-module/install', { method: 'POST', headers: W });
  r.chars.add('lamp', (cfg) => {
    cfg.body = {
      template: 'led-module',
      actions: [{ name: 'light_up', label: { en: 'Light up', zh: '点亮' }, say: 'On.', run: [{ command: 'led_on' }] }],
    };
  });
  const row = (await r.call('/api/characters')).body.find((/** @type {any} */ c) => c.id === 'lamp');
  assert.equal(row.bodyId, 'led-module');
  assert.deepEqual(row.actionNames, ['light_up']);
});
