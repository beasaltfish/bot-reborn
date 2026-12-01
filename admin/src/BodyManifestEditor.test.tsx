// The bench half of a body, edited in the admin: a pin number and the examples
// the model reads. A save always writes a new body, never over one that exists.
// What it writes is the v2 manifest: `hardware` and `tools` sections, with the
// fields this form does not edit kept as they came in.

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TEMPLATES, registerPlugins } from '../../core/bodies.js';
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
  over: Partial<ReturnType<typeof wired>> & Record<string, unknown> = {},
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
  hardware: { resources: [{ kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 }] },
  tools: {
    commands: [{ name: 'led_on', run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }], timeoutMs: 500 }],
    examples: [{ name: 'light_up', label: { en: 'Light up', zh: '点亮' }, say: 'On.', run: [{ command: 'led_on' }] }],
  },
  behaviors: [{ on: { resource: 'led', level: 'high' }, run: [{ command: 'led_on' }] }],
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
    expect(body.hardware).toEqual({ resources: [{ kind: 'gpio', name: 'led', gpio: 6, direction: 'output', safe: 0 }] });
    expect(body.tools).toEqual(source.tools);
    expect(body.behaviors).toEqual(source.behaviors);
    expect(body.ending).toBe('Turn it off');
    expect(body.adoptable).toBe(false);
    expect(body.display).toEqual({ anims: 'led' });
    expect(body.constraints).toEqual(['The LED is on GPIO5.']);
    expect(body.note).toEqual(source.note);
    expect(body.vendor).toEqual({ board: 'acme' });
    // Neither a default the file did not declare nor a resolved field.
    expect(body.hardware).not.toHaveProperty('capabilities');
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
});
