// The bench half of a body, edited in the admin: a pin number and the examples
// the model reads. A save always writes a new body, never over one that exists.
// What it writes is the v2 manifest: `hardware` and `tools` sections, with the
// fields this form does not edit kept as they came in.

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TEMPLATES, registerPlugins } from '../../core/bodies.js';
import { profileById } from '../../sim/devices/profiles.js';
import { PARTS } from '../../sim/parts.js';
import { BodyManifestEditor, PART_OF } from './BodyManifestEditor';

const wired = () => ({
  ...structuredClone(TEMPLATES.none),
  id: 'led-module',
  template: 'led-module',
  label: { en: 'LED module', zh: 'LED 模块' },
  parts: ['esp32', 'led-5mm'],
  resources: [{ kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 }],
  commands: [{ name: 'led_on', run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }], timeoutMs: 500 }],
  actions: [{ name: 'light_up', label: { en: 'Light up', zh: '点亮' }, say: 'On.', run: [{ command: 'led_on' }] }],
  wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] },
});

const renderEditor = (
  over: Record<string, any> = {},
  manifest?: Record<string, any>,
) => {
  const body = { ...wired(), ...over };
  render(
    <BodyManifestEditor
      body={/** @type {any} */ (body)}
      manifest={manifest}
      resources={body.resources}
      commands={body.commands}
      actions={/** @type {any} */ (body.actions)}
      wiring={body.wiring}
      parts={body.parts}
    />,
  );
  return body;
};

/** The manifest `/api/bodies` now sends with a plugin: the file as loaded,
 * sections and all. */
const carried = () => ({
  id: 'led-module',
  adoptable: false,
  ending: 'Turn it off',
  label: { en: 'LED module', zh: 'LED 模块' },
  parts: ['esp32', 'led-5mm'],
  hardware: {
    capabilities: ['show'],
    channels: ['screen'],
    resources: [{ kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 }],
  },
  tools: {
    commands: [{ name: 'led_on', run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }], timeoutMs: 500 }],
    examples: [{ name: 'light_up', label: { en: 'Light up', zh: '点亮' }, say: 'On.', run: [{ command: 'led_on' }] }],
  },
  // A clock rule: the server refuses a level trigger on an output, and this
  // fixture is a file the brain would accept.
  behaviors: [{ on: { everyMs: 1000 }, run: [{ command: 'led_on' }] }],
  display: { anims: 'led' },
  constraints: ['The LED is on GPIO5.'],
  note: { en: 'On the bench.', zh: '在台子上。' },
  wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] },
  vendor: { board: 'acme' },
  // Resolved, not file fields: a save must never write them back.
  template: 'made-up',
  fixedTools: ['set_reply_language'],
});

const sent = () => JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);

beforeEach(() => {
  registerPlugins({});
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'bench-led' }) })) as any;
});

describe('BodyManifestEditor', () => {
  it('saves the pins and the examples as hardware and tools sections', async () => {
    renderEditor();
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    await userEvent.clear(screen.getByLabelText(/gpio \(led\)/));
    await userEvent.type(screen.getByLabelText(/gpio \(led\)/), '6');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/bodies/save', expect.objectContaining({ method: 'POST' }));
    const body = sent();
    expect(body.hardware.resources[0].gpio).toBe(6);
    expect(body.tools.examples).toHaveLength(1);
    expect(body.tools.commands).toHaveLength(1);
    expect(body.id).toBe('bench-led');
    expect(body.parts).toEqual(['esp32', 'led-5mm']);
    // The flat v1 spellings are the server's to fold, not the page's to write.
    expect(body.resources).toBeUndefined();
    expect(body.examples).toBeUndefined();
    expect(body.commands).toBeUndefined();
    expect(await screen.findByText(/Saved as bench-led/)).toBeInTheDocument();
  });

  it('merges the edits into the manifest it was given', async () => {
    const source = carried();
    renderEditor({}, source);
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    await userEvent.clear(screen.getByLabelText(/gpio \(led\)/));
    await userEvent.type(screen.getByLabelText(/gpio \(led\)/), '6');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    // The edited field moved; every field the form does not edit is the file's.
    expect(body.id).toBe('bench-led');
    expect(body.hardware).toEqual({
      capabilities: ['show'],
      channels: ['screen'],
      resources: [{ kind: 'gpio', name: 'led', gpio: 6, direction: 'output', safe: 0 }],
    });
    expect(body.tools).toEqual(source.tools);
    expect(body.behaviors).toEqual(source.behaviors);
    expect(body.ending).toBe('Turn it off');
    expect(body.adoptable).toBe(false);
    expect(body.display).toEqual({ anims: 'led' });
    expect(body.constraints).toEqual(['The LED is on GPIO5.']);
    expect(body.note).toEqual(source.note);
    expect(body.vendor).toEqual({ board: 'acme' });
    // Neither a default the file did not declare nor a resolved field: the
    // voice-only ways and capabilities are not invented into the file.
    expect(body.hardware).not.toHaveProperty('ways');
    expect(body).not.toHaveProperty('template');
    expect(body).not.toHaveProperty('fixedTools');
  });

  it('says why a body with no example action cannot be saved', async () => {
    renderEditor({ actions: [] });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    expect(screen.getByRole('button', { name: 'Save as a new body' })).toBeDisabled();
  });

  it('needs a name before it writes anything', async () => {
    renderEditor();
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    expect(await screen.findByText(/Give the new body a name/)).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('the need-to-part table', () => {
  it('names only parts the simulator knows', () => {
    for (const [need, part] of Object.entries(PART_OF)) {
      expect(PARTS, `${need} -> ${part}`).toHaveProperty(part);
    }
  });
});

describe('a moved pin', () => {
  it('moves the wire that named it, or the loader refuses the body', async () => {
    renderEditor();
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    await userEvent.clear(screen.getByLabelText(/gpio \(led\)/));
    await userEvent.type(screen.getByLabelText(/gpio \(led\)/), '6');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    expect(body.wiring.links[0].a).toBe('esp:GPIO6');
    expect(body.hardware.resources[0].gpio).toBe(6);
  });

  it('pairs a row with its own pin after a row above it was removed', async () => {
    renderEditor({
      resources: [
        { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118 },
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
      ],
      wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] },
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    await userEvent.click(screen.getByRole('button', { name: 'Remove (env)' }));
    await userEvent.clear(screen.getByLabelText(/gpio \(led\)/));
    await userEvent.type(screen.getByLabelText(/gpio \(led\)/), '6');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    expect(body.hardware.resources).toEqual([{ kind: 'gpio', name: 'led', gpio: 6, direction: 'output', safe: 0 }]);
    expect(body.wiring.links[0].a).toBe('esp:GPIO6');
  });
});

describe('typed resources', () => {
  it('adds and saves an i2c device with its bus and address', async () => {
    renderEditor();
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-env');
    await userEvent.selectOptions(screen.getByLabelText(/new resource/), 'i2c');
    await userEvent.click(screen.getByRole('button', { name: 'Add resource' }));
    const name = screen.getByLabelText(/name \(i2c1\)/);
    await userEvent.clear(name);
    await userEvent.type(name, 'env');
    for (const [field, value] of [['sda', '8'], ['scl', '9'], ['address', '118']] as const) {
      const input = screen.getByLabelText(new RegExp(`^${field} \\(env\\)$`));
      await userEvent.clear(input);
      await userEvent.type(input, value);
    }
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    expect(body.hardware.resources).toEqual([
      { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
      { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118 },
    ]);
  });

  it('adds an adc input and saves it without the optional atten', async () => {
    renderEditor();
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-light');
    await userEvent.selectOptions(screen.getByLabelText(/new resource/), 'adc');
    await userEvent.click(screen.getByRole('button', { name: 'Add resource' }));
    const name = screen.getByLabelText(/name \(adc1\)/);
    await userEvent.clear(name);
    await userEvent.type(name, 'light');
    const gpio = screen.getByLabelText(/^gpio \(light\)$/);
    await userEvent.clear(gpio);
    await userEvent.type(gpio, '4');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    expect(body.hardware.resources).toEqual([
      { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
      { kind: 'adc', name: 'light', gpio: 4 },
    ]);
  });

  it('removes a row', async () => {
    renderEditor();
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    await userEvent.selectOptions(screen.getByLabelText(/new resource/), 'adc');
    await userEvent.click(screen.getByRole('button', { name: 'Add resource' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove (adc1)' }));
    expect(screen.queryByLabelText(/name \(adc1\)/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    expect(sent().hardware.resources).toHaveLength(1);
  });

  it('switches a gpio to an input and drops its safe value', async () => {
    // The command reads the pin, so the body is valid once the pin is an input:
    // the direction itself, not a write the loader refuses, is what this tests.
    renderEditor({
      commands: [{ name: 'read_led', run: [{ op: 'pin.read', args: { pin: 'led' } }], returns: true, timeoutMs: 500 }],
      actions: [{
        name: 'read_led',
        label: { en: 'Read', zh: '读取' },
        say: 'Reading.',
        returns: true,
        run: [{ command: 'read_led' }],
      }],
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    await userEvent.selectOptions(screen.getByLabelText(/direction \(led\)/), 'input');
    expect(screen.queryByLabelText(/safe \(led\)/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    expect(sent().hardware.resources[0]).toEqual({ kind: 'gpio', name: 'led', gpio: 5, direction: 'input' });
  });

  it('leaves an i2c pin’s wiring alone, so the wire is changed by hand', async () => {
    renderEditor({
      resources: [
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
        { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118 },
      ],
      wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] },
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-env');
    const sda = screen.getByLabelText(/sda \(env\)/);
    await userEvent.clear(sda);
    await userEvent.type(sda, '10');
    // An i2c row names its decoder: the loader refuses a driver this brain
    // does not have, so the select offers only the ones it does.
    await userEvent.selectOptions(screen.getByLabelText(/driver \(env\)/), 'bme280');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    expect(body.hardware.resources[1].sda).toBe(10);
    expect(body.hardware.resources[1].driver).toBe('bme280');
    expect(body.wiring.links).toEqual([{ a: 'esp:GPIO5', b: 'led:A' }]);
  });

  it('removes a row and the wires that named its pins', async () => {
    renderEditor({
      resources: [
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
        { kind: 'gpio', name: 'fan', gpio: 4, direction: 'output', safe: 0 },
      ],
      wiring: {
        links: [
          { a: 'esp:GPIO5', b: 'led:A' },
          { a: 'esp:GPIO4', b: 'fan:A' },
          { a: 'fan:K', b: 'esp:GND' },
        ],
      },
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    await userEvent.click(screen.getByRole('button', { name: 'Remove (fan)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    expect(body.hardware.resources).toEqual([
      { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
    ]);
    // The row's board wire is gone; the link between parts, which named no
    // pin of the row, is the person's and stays.
    expect(body.wiring.links).toEqual([
      { a: 'esp:GPIO5', b: 'led:A' },
      { a: 'fan:K', b: 'esp:GND' },
    ]);
  });
  it('keeps a shared i2c bus wired when one device is removed', async () => {
    renderEditor({
      resources: [
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
        { kind: 'i2c', name: 'env', sda: 1, scl: 2, address: 118 },
        { kind: 'i2c', name: 'oled', sda: 1, scl: 2, address: 60 },
      ],
      wiring: {
        links: [
          { a: 'esp:GPIO5', b: 'led:A' },
          { a: 'esp:GPIO1', b: 'env:SDA' },
          { a: 'esp:GPIO1', b: 'oled:SDA' },
          { a: 'esp:GPIO2', b: 'oled:SCL' },
        ],
      },
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-oled');
    await userEvent.click(screen.getByRole('button', { name: 'Remove (env)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    expect(body.hardware.resources.map((each: any) => each.name)).toEqual(['led', 'oled']);
    // The bus lines are still declared by `oled`, so its wires stay.
    expect(body.wiring.links).toContainEqual({ a: 'esp:GPIO1', b: 'oled:SDA' });
    expect(body.wiring.links).toContainEqual({ a: 'esp:GPIO2', b: 'oled:SCL' });
  });
});

describe('a new row’s defaults', () => {
  it('lands on the board’s free pins, and an i2c device on the profile’s bus', async () => {
    const profile = profileById('esp32-s3-bot-reborn');
    expect(profile).toBeDefined();
    renderEditor();
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-pins');
    for (const each of ['i2c', 'gpio', 'adc']) {
      await userEvent.selectOptions(screen.getByLabelText(/new resource/), each);
      await userEvent.click(screen.getByRole('button', { name: 'Add resource' }));
    }
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    // No refusal: the defaults are a body the loader accepts.
    expect(screen.queryByText(/server would refuse/)).toBeNull();
    expect(globalThis.fetch).toHaveBeenCalled();
    const resources = sent().hardware.resources;
    const added = (kind: string, name: string) => resources.find((each: any) => each.kind === kind && each.name === name);
    const bus = profile!.i2cBuses[0];
    expect(added('i2c', 'i2c1')).toMatchObject({
      sda: Number(bus.sda.slice('GPIO'.length)),
      scl: Number(bus.scl.slice('GPIO'.length)),
    });
    // A reserved pin (strapping, USB, GPIO45/46) is never the default: the
    // profile's pwm list is exactly the exposed pins it does not reserve.
    const gpio = added('gpio', 'gpio1');
    expect(profile!.pwmPins).toContain(`GPIO${gpio.gpio}`);
    const adc = added('adc', 'adc1');
    expect(profile!.adcPins).toContain(`GPIO${adc.gpio}`);
    expect(profile!.pwmPins).toContain(`GPIO${adc.gpio}`);
  });
});

describe('the server’s resource rules, before the POST', () => {
  const refuses = async (why: RegExp) => {
    expect(await screen.findByText(why)).toBeInTheDocument();
    expect(screen.getByText(/server would refuse/)).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  };

  it('refuses two resources with one name', async () => {
    renderEditor({
      resources: [
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
        { kind: 'gpio', name: 'fan', gpio: 4, direction: 'input' },
      ],
      wiring: undefined,
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    const fan = screen.getByLabelText(/name \(fan\)/);
    await userEvent.clear(fan);
    await userEvent.type(fan, 'led');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    await refuses(/two resources are called led/);
  });

  it('refuses two resources on one pin', async () => {
    renderEditor({
      resources: [
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
        { kind: 'gpio', name: 'fan', gpio: 4, direction: 'input' },
      ],
      wiring: undefined,
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    const gpio = screen.getByLabelText(/gpio \(fan\)/);
    await userEvent.clear(gpio);
    await userEvent.type(gpio, '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    await refuses(/"fan" shares gpio 5 with "led"/);
  });

  it('refuses an i2c address above 127', async () => {
    renderEditor({
      resources: [
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
        { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118 },
      ],
      wiring: undefined,
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-env');
    const address = screen.getByLabelText(/address \(env\)/);
    await userEvent.clear(address);
    await userEvent.type(address, '200');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    await refuses(/address 0\.\.127/);
  });

  it('refuses an i2c pin moved off a wire that still names it', async () => {
    renderEditor({
      resources: [
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
        { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118 },
      ],
      wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }, { a: 'esp:GPIO8', b: 'env:SDA' }] },
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-env');
    const sda = screen.getByLabelText(/sda \(env\)/);
    await userEvent.clear(sda);
    await userEvent.type(sda, '10');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    await refuses(/esp:GPIO8.*not declared by a resource/);
  });
});
