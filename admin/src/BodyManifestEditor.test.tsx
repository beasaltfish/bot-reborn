// The bench half of a body, edited in the admin: a pin number and the examples
// the model reads. A save always writes a new body, never over one that exists.
// What it writes is the v2 manifest: `hardware` and `tools` sections, with the
// fields this form does not edit kept as they came in.

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TEMPLATES, registerPlugins } from '../../core/bodies.js';
import { BodyManifestEditor } from './BodyManifestEditor';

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

const renderEditor = (over: Partial<ReturnType<typeof wired>> & Record<string, unknown> = {}) => {
  const body = { ...wired(), ...over };
  render(
    <BodyManifestEditor
      body={/** @type {any} */ (body)}
      resources={body.resources}
      commands={body.commands}
      actions={/** @type {any} */ (body.actions)}
      wiring={body.wiring}
      parts={body.parts}
    />,
  );
  return body;
};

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

  it('keeps the fields this form does not edit', async () => {
    renderEditor({
      note: { en: 'On the bench.', zh: '在台子上。' },
      display: { anims: 'led' },
      constraints: ['The LED is on GPIO5.'],
      // A key no stage of this form knows yet belongs to whoever wrote it.
      vendor: { board: 'acme' },
    });
    await userEvent.click(screen.getByText(/Pins and examples of led-module/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-led');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const body = sent();
    expect(body.note).toEqual({ en: 'On the bench.', zh: '在台子上。' });
    expect(body.display).toEqual({ anims: 'led' });
    expect(body.constraints).toEqual(['The LED is on GPIO5.']);
    expect(body.vendor).toEqual({ board: 'acme' });
    expect(body.wiring).toEqual({ links: [{ a: 'esp:GPIO5', b: 'led:A' }] });
    // Capabilities, ways and channels travel inside the hardware section.
    expect(body.hardware.capabilities).toEqual(TEMPLATES.none.capabilities);
    expect(body.hardware.ways).toEqual(TEMPLATES.none.ways);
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
