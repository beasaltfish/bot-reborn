// One contract for a manifest, whether it ships in the repository or a person
// wrote it: the fields the brain runs, and the two a person reads (examples,
// wiring) are judged here so the loader, the catalogue and the tests agree.

import test from 'node:test';
import assert from 'node:assert/strict';
import { manifestProblem, bodyFrom, normalizeManifest } from '../core/plugin-manifest.js';
import { bodyProblem } from '../core/bodies.js';

const led = () => ({
  id: 'led-module', label: { en: 'LED module', zh: 'LED 模块' },
  parts: ['esp32', 'led-5mm', 'resistor'],
  resources: [{ kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 }],
  commands: [{ name: 'led_on', args: { type: 'object', properties: {} }, timeoutMs: 500,
    run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }] }],
});

/** The action that switches the LED on, as an example a manifest carries. */
const lightUp = () => ({
  name: 'light_up', label: { en: 'Light up', zh: '点亮' }, say: 'Turn the LED on.',
  args: { type: 'object', properties: {} }, run: [{ command: 'led_on' }],
});

/** A v2 manifest: the four sections, plus what a person reads. */
const screen = () => ({
  id: 'led-screen', label: { en: 'LED screen', zh: 'LED 屏幕' }, preset: 'none',
  hardware: {
    capabilities: ['hear', 'speak', 'show'],
    ways: [{ source: 'board', needs: [{ part: 'board' }, { part: 'mic' }, { part: 'amp' }, { part: 'screen' }] }],
    channels: ['audio-in', 'audio-out', 'screen'],
    resources: structuredClone(led().resources),
  },
  tools: {
    examples: [lightUp()],
    commands: structuredClone(led().commands),
    triggers: [{ on: 'button', action: 'light_up' }],
  },
  display: { anims: 'pet', caption: { lines: 2, maxChars: 40 } },
  constraints: ['You cannot move.'],
  parts: ['esp32', 'led-5mm', 'resistor'],
  wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] },
  note: { en: 'Bench.', zh: '台面。' },
});

test('an example that calls an undeclared command is refused', () => {
  const m = { ...led(), examples: [{ name: 'wave', say: 'Wave.', run: [{ command: 'nope' }] }] };
  assert.match(manifestProblem(m) ?? '', /unknown command "nope"/);
});

test('a wiring pin the resources do not declare is refused', () => {
  const m = { ...led(), wiring: { links: [{ a: 'esp:GPIO9', b: 'led:A' }] } };
  assert.match(manifestProblem(m) ?? '', /GPIO9.*not declared/);
});

test('examples and wiring that fit are accepted', () => {
  const m = { ...led(),
    examples: [{ name: 'light_up', say: 'Turn it on.', run: [{ command: 'led_on' }] }],
    wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] }, note: { en: 'Bench.', zh: '台面。' } };
  assert.equal(manifestProblem(m), null);
  const body = bodyFrom(m);
  assert.deepEqual(body.wiring, m.wiring);
  assert.deepEqual(body.note, m.note);
});

test('a v1 flat manifest is read as sections in memory', () => {
  const m = { ...led(), examples: [lightUp()], wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] } };
  const read = /** @type {any} */ (normalizeManifest(m));
  assert.ok(read.manifest);
  const normalized = read.manifest;

  // The flat keys are folded into the sections, not duplicated beside them.
  assert.deepEqual(normalized.hardware.resources, m.resources);
  assert.deepEqual(normalized.hardware.capabilities, ['hear', 'speak']);
  assert.deepEqual(normalized.tools.examples, m.examples);
  assert.deepEqual(normalized.tools.commands, m.commands);
  for (const flat of ['resources', 'commands', 'examples', 'capabilities', 'ways', 'channels']) {
    assert.equal(Object.hasOwn(normalized, flat), false, flat);
  }
  // Reading the same data twice changes nothing.
  assert.deepEqual(/** @type {any} */ (normalizeManifest(normalized)).manifest, normalized);

  // A flat file still builds the body it always did; what it did not say is
  // the voice-only shape.
  assert.equal(manifestProblem(m), null);
  const body = bodyFrom(m);
  assert.deepEqual(body.actions, m.examples);
  assert.deepEqual(body.resources, m.resources);
  assert.deepEqual(body.commands, m.commands);
  assert.deepEqual(body.wiring, m.wiring);
  assert.deepEqual(body.capabilities, ['hear', 'speak']);
  assert.deepEqual(body.channels, ['audio-in', 'audio-out']);
  assert.deepEqual(body.ways.map((way) => way.source), ['board']);
});

test('a v1 manifest that names show but no channels is given the screen channel', () => {
  // Until 2026-11-30 a flat manifest could say `capabilities` without
  // `channels`. Filling in the voice-only pair made `crossProblem` refuse a
  // body its author wrote correctly ("show needs the screen channel").
  const m = {
    ...led(),
    capabilities: ['hear', 'speak', 'show'],
    ways: [{ source: 'board', needs: [{ part: 'board' }, { part: 'mic' }, { part: 'amp' }, { part: 'screen' }] }],
    examples: [lightUp()],
  };
  const normalized = /** @type {any} */ (normalizeManifest(m)).manifest;
  assert.deepEqual(normalized.hardware.channels, ['audio-in', 'audio-out', 'screen']);
  assert.equal(manifestProblem(m), null);
  const body = bodyFrom(m);
  assert.deepEqual(body.channels, ['audio-in', 'audio-out', 'screen']);
});

test('a v2 nested manifest round-trips through normalize and builds the same body', () => {
  const m = screen();
  assert.equal(manifestProblem(m), null);
  assert.deepEqual(/** @type {any} */ (normalizeManifest(m)).manifest, m);

  const body = bodyFrom(m);
  assert.deepEqual(body.capabilities, m.hardware.capabilities);
  assert.deepEqual(body.ways, m.hardware.ways);
  assert.deepEqual(body.channels, m.hardware.channels);
  assert.deepEqual(body.resources, m.hardware.resources);
  assert.deepEqual(body.actions, m.tools.examples);
  assert.deepEqual(body.commands, m.tools.commands);
  assert.deepEqual(body.triggers, m.tools.triggers);
  assert.deepEqual(body.display, m.display);
  assert.deepEqual(body.constraints, m.constraints);
  assert.deepEqual(body.wiring, m.wiring);
  assert.deepEqual(body.note, m.note);
});

test('a manifest with caption null is accepted and keeps its animation', () => {
  const m = { ...screen(), display: { anims: 'pet', caption: null } };
  assert.deepEqual(/** @type {any} */ (normalizeManifest(m)).manifest.display, m.display);
  assert.equal(manifestProblem(m), null);
  const body = bodyFrom(m);
  assert.deepEqual(body.display, m.display);
  assert.equal(bodyProblem(body), null);
});

test('a section that is not an object is refused by its own name', () => {
  assert.match(manifestProblem({ ...led(), hardware: 'pins' }) ?? '', /hardware must be an object/);
  assert.match(manifestProblem({ ...led(), tools: ['led_on'] }) ?? '', /tools must be an object/);
});

test('a trigger that names a missing action is refused under the trigger field', () => {
  const m = /** @type {any} */ (screen());
  m.tools.triggers = [{ on: 'button', action: 'nope' }];
  const problem = manifestProblem(m) ?? '';
  assert.match(problem, /tools\.triggers/);
  assert.match(problem, /nope/);
  assert.doesNotMatch(problem, /examples:/);
});

test('a key this stage does not know is kept inside its section', () => {
  const m = /** @type {any} */ (screen());
  m.hardware.speed = 'fast';
  m.tools.timeoutMs = 5;
  const normalized = /** @type {any} */ (normalizeManifest(m)).manifest;
  assert.equal(normalized.hardware.speed, 'fast');
  assert.equal(normalized.tools.timeoutMs, 5);
  // The body still reads only what it knows, and the manifest still loads.
  assert.equal(manifestProblem(m), null);
});

/** A body that talks to an i2c sensor and an adc input. */
const env = () => ({
  id: 'env-sensor', label: { en: 'Environment sensor', zh: '环境传感器' },
  parts: ['esp32', 'bme280'],
  resources: [
    { name: 'env', kind: 'i2c', sda: 8, scl: 9, address: 118, speed: 400000, driver: 'bme280' },
    { name: 'light', kind: 'adc', gpio: 3, atten: '11db' },
  ],
  commands: [
    { name: 'env_read', timeoutMs: 400, returns: true,
      run: [
        { op: 'i2c.write', args: { target: 'env', write: [136] } },
        { op: 'i2c.read', args: { target: 'env', read: 26 } },
        { op: 'i2c.write', args: { target: 'env', write: [225] } },
        { op: 'i2c.read', args: { target: 'env', read: 7 } },
        { op: 'i2c.write', args: { target: 'env', write: [247] } },
        { op: 'i2c.read', args: { target: 'env', read: 8 } },
      ] },
    { name: 'light_read', timeoutMs: 200, returns: true,
      run: [{ op: 'adc.read', args: { target: 'light' } }] },
  ],
});

test('i2c and adc resources with matching commands are accepted', () => {
  assert.equal(manifestProblem(env()), null);
  assert.deepEqual(bodyFrom(env()).resources, env().resources);
});

test('an i2c address outside 0..127 is refused', () => {
  const m = { ...env(), resources: [{ ...env().resources[0], address: 128 }, env().resources[1]] };
  assert.match(manifestProblem(m) ?? '', /i2c "env" needs an address 0\.\.127/);
});

test('i2c pins are in range and different', () => {
  const badPin = { ...env(), resources: [{ ...env().resources[0], sda: 49 }, env().resources[1]] };
  assert.match(manifestProblem(badPin) ?? '', /i2c "env" needs an sda gpio number/);
  const samePin = { ...env(), resources: [{ ...env().resources[0], sda: 9 }, env().resources[1]] };
  assert.match(manifestProblem(samePin) ?? '', /i2c "env" needs different sda and scl/);
});

test('an adc atten is one of the four gains', () => {
  const m = { ...env(), resources: [env().resources[0], { ...env().resources[1], atten: '20db' }] };
  assert.match(manifestProblem(m) ?? '', /adc "light" atten must be one of/);
});

test('an adc gpio outside 0..48 is refused', () => {
  const m = { ...env(), resources: [env().resources[0], { ...env().resources[1], gpio: 49 }] };
  assert.match(manifestProblem(m) ?? '', /adc "light" needs a gpio number/);
});

test('an i2c speed is a positive whole number', () => {
  const m = { ...env(), resources: [{ ...env().resources[0], speed: 1.5 }, env().resources[1]] };
  assert.match(manifestProblem(m) ?? '', /i2c "env" speed must be a positive whole number/);
});

test('two devices on one pin pair must share one speed', () => {
  const other = { ...env().resources[0], name: 'env2', address: 119, driver: undefined, speed: 100000 };
  const m = { ...env(), resources: [env().resources[0], other, env().resources[1]] };
  assert.match(manifestProblem(m) ?? '',
    /i2c resources on sda 8, scl 9 must share one speed/);
});

test('two resources at one bus endpoint are refused', () => {
  const other = { ...env().resources[0], name: 'env2' };
  const m = { ...env(), resources: [env().resources[0], other, env().resources[1]] };
  assert.match(manifestProblem(m) ?? '',
    /two i2c resources use sda 8, scl 9 at address 118/);
});

test('a bme280 program with a 6-byte read is refused at load', () => {
  const m = {
    ...env(),
    commands: [{
      name: 'env_read', timeoutMs: 400, returns: true,
      run: [
        { op: 'i2c.write', args: { target: 'env', write: [136] } },
        { op: 'i2c.read', args: { target: 'env', read: 6 } },
      ],
    }],
  };
  assert.match(manifestProblem(m) ?? '',
    /driver "bme280" needs reads of 26\+8 or 26\+7\+8 bytes/);
});

test('an i2c driver is a non-empty name', () => {
  const m = { ...env(), resources: [{ ...env().resources[0], driver: '' }, env().resources[1]] };
  assert.match(manifestProblem(m) ?? '', /i2c "env" driver must be a name/);
});

test('an i2c driver this brain cannot decode is refused at load', () => {
  // A typo used to load and then read bytes nobody could interpret.
  const m = { ...env(), resources: [{ ...env().resources[0], driver: 'sht31' }, env().resources[1]] };
  assert.match(manifestProblem(m) ?? '', /i2c "env" driver "sht31" is not one this brain knows/);
});

test('a reserved resource name is refused by the loader', () => {
  for (const name of ['__proto__', 'constructor', 'prototype']) {
    const m = { ...env(), resources: [{ ...env().resources[0], name }, env().resources[1]] };
    assert.match(manifestProblem(m) ?? '', new RegExp(`resource name "${name}" is reserved`), name);
  }
});

test('two resources with one name are refused, whatever their kinds', () => {
  const m = { ...env(), resources: [env().resources[0], { ...env().resources[1], name: 'env' }] };
  assert.match(manifestProblem(m) ?? '', /two resources are called env/);
});

test('a resource name fits the bridge name buffer: 23 bytes at most', () => {
  /** @param {string} name */
  const named = (name) => ({
    ...env(),
    resources: [...env().resources, { kind: 'gpio', name, gpio: 6, direction: 'input' }],
  });
  assert.equal(manifestProblem(named('n'.repeat(23))), null);
  assert.match(manifestProblem(named('n'.repeat(24))) ?? '',
    /a resource name is at most 23 bytes/);
  // Twelve é are twelve characters but 24 UTF-8 bytes: the bridge's buffer
  // cannot hold them, so the loader refuses them before install.
  assert.match(manifestProblem(named('é'.repeat(12))) ?? '',
    /a resource name is at most 23 bytes/);
});

test('a device name is not held to the bridge buffer', () => {
  // `device` resources stay local to the brain and are filtered out of
  // `configure`, so their names never reach the bridge's 24-byte field.
  const m = {
    ...env(),
    commands: [],
    resources: [
      { name: 'd'.repeat(30), kind: 'device', driver: 'hc-sr04', trig: 5, echo: 6 },
      env().resources[1],
    ],
  };
  assert.equal(manifestProblem(m), null);
});

test('gpio, adc and i2c cannot claim the same pin', () => {
  // The bridge's table refuses a pin shared across kinds; the loader must
  // refuse it before install, or a valid plugin would fail at pairing.
  const m = {
    ...env(),
    commands: [],
    resources: [
      { name: 'led', kind: 'gpio', gpio: 8, direction: 'input' },
      { name: 'light', kind: 'adc', gpio: 8 },
    ],
  };
  assert.match(manifestProblem(m) ?? '', /"light" shares gpio 8 with "led"/);

  const bus = {
    ...env(),
    commands: [],
    resources: [
      { name: 'led', kind: 'gpio', gpio: 8, direction: 'input' },
      { name: 'env', kind: 'i2c', sda: 8, scl: 9, address: 118 },
    ],
  };
  assert.match(manifestProblem(bus) ?? '', /"env" shares gpio 8 with "led"/);

  const adc = {
    ...env(),
    commands: [],
    resources: [
      { name: 'light', kind: 'adc', gpio: 9 },
      { name: 'env', kind: 'i2c', sda: 8, scl: 9, address: 118 },
    ],
  };
  assert.match(manifestProblem(adc) ?? '', /"env" shares gpio 9 with "light"/);

  const twoBuses = {
    ...env(),
    commands: [],
    resources: [
      { name: 'env', kind: 'i2c', sda: 8, scl: 9, address: 118 },
      { name: 'other', kind: 'i2c', sda: 9, scl: 10, address: 119 },
    ],
  };
  assert.match(manifestProblem(twoBuses) ?? '', /"other" shares gpio 9 with "env"/);
});

test('two i2c devices may share one bus pair', () => {
  const m = {
    ...env(),
    resources: [
      env().resources[0],
      { ...env().resources[0], name: 'env2', address: 119, driver: undefined },
      env().resources[1],
    ],
  };
  assert.equal(manifestProblem(m), null);
});

test('a gpio pin is 0..48, as the bridge table holds it', () => {
  const m = { ...env(), commands: [], resources: [{ name: 'led', kind: 'gpio', gpio: 49, direction: 'input' }] };
  assert.match(manifestProblem(m) ?? '', /a gpio number must be 0\.\.48/);
});

test('the resource table holds at most 16 gpio/adc pins', () => {
  /** @type {any[]} */ const resources = [];
  for (let i = 0; i < 17; i++) {
    resources.push({ name: `p${i}`, kind: 'gpio', gpio: i, direction: 'input' });
  }
  const m = { ...env(), commands: [], resources };
  assert.match(manifestProblem(m) ?? '', /the table has too many pins/);
  assert.equal(manifestProblem({ ...m, resources: resources.slice(0, 16) }), null);
});

test('the resource table holds at most 8 i2c devices', () => {
  /** @type {any[]} */ const resources = [];
  for (let i = 0; i < 9; i++) {
    resources.push({ name: `d${i}`, kind: 'i2c', sda: 8, scl: 9, address: 100 + i });
  }
  const m = { ...env(), commands: [], resources };
  assert.match(manifestProblem(m) ?? '', /the table has too many i2c devices/);
  assert.equal(manifestProblem({ ...m, resources: resources.slice(0, 8) }), null);
});

test('the resource table holds at most 8 adc inputs', () => {
  /** @type {any[]} */ const resources = [];
  for (let i = 0; i < 9; i++) {
    resources.push({ name: `a${i}`, kind: 'adc', gpio: i });
  }
  const m = { ...env(), commands: [], resources };
  assert.match(manifestProblem(m) ?? '', /the table has too many adc inputs/);
  assert.equal(manifestProblem({ ...m, resources: resources.slice(0, 8) }), null);
});

test('a resource kind this stage does not know is refused by name', () => {
  const m = { ...env(), resources: [{ name: 'bus', kind: 'spi', sda: 8, scl: 9 }] };
  assert.match(manifestProblem(m) ?? '', /resource "bus" is not a gpio pin, an i2c device or an adc input/);
});

test('wiring may name an i2c resource’s sda and scl', () => {
  const m = {
    ...env(),
    wiring: { links: [
      { a: 'esp:GPIO8', b: 'env:SDA' },
      { a: 'esp:GPIO9', b: 'env:SCL' },
    ] },
  };
  assert.equal(manifestProblem(m), null);
});

test('a wiring pin no resource declares is refused', () => {
  const m = { ...env(), wiring: { links: [{ a: 'esp:GPIO7', b: 'env:SDA' }] } };
  assert.match(manifestProblem(m) ?? '', /GPIO7.*not declared/);
});

test('wiring may name an adc resource’s gpio', () => {
  const m = { ...env(), wiring: { links: [{ a: 'esp:GPIO3', b: 'light:AO' }] } };
  assert.equal(manifestProblem(m), null);
});

test('a device resource’s pins still count as declared for wiring', () => {
  const m = {
    id: 'sonar', label: { en: 'Sonar', zh: '声呐' },
    parts: ['esp32', 'hc-sr04'],
    resources: [{ name: 'sonar', kind: 'device', driver: 'hc-sr04', trig: 5, echo: 6 }],
    commands: [{ name: 'measure', timeoutMs: 500, run: [{ op: 'device.measure', args: { device: 'sonar' } }] }],
    wiring: { links: [
      { a: 'esp:GPIO5', b: 'sonar:TRIG' },
      { a: 'esp:GPIO6', b: 'sonar:ECHO' },
    ] },
  };
  assert.equal(manifestProblem(m), null);
});
