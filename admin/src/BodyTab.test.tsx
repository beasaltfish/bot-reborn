import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TEMPLATES, pluginBodies, registerPlugins, resolveBody } from '../../core/bodies.js';
import { BodyTab } from './BodyTab';
import { installFakeApi } from './test/fakeApi';
import type { BodyAction, Detail, Patch } from './types';

const detail = (id: 'toy' | 'pet' | 'tarot' | 'dry-run' | 'none' = 'pet'): Detail => ({
  id: 'A', name: 'A', token: 'ab'.repeat(16), config: {
    stt: { baseURL: '', apiKey: '', model: '', prompt: '' },
    llm: { baseURL: '', apiKey: '', model: '' },
    tts: { baseURL: '', apiKey: '', model: '', voice: '' },
    reflex: { baseURL: '', apiKey: '', model: '', enabled: true, threshold: 0.8, state: '', question: null },
    lang: 'en', replyLang: null, bargeIn: true, wakeWord: false,
    body: { id }, persona: '',
  }, endpoints: [], savedReflexes: [], online: false,
});

const renderTab = (d = detail(), update = vi.fn()) => render(<BodyTab detail={d} update={update} />);

/** The brain's answers, by path; anything unlisted is a miss, as on a brain
 * that predates the endpoint. */
const fetchMock = (routes: Record<string, unknown>) => vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
  const path = String(input);
  if (!(path in routes)) return { ok: false, json: async () => ({}) };
  return { ok: true, json: async () => routes[path] };
}));

/** A bench body as `/api/bodies` sends it now: the flat fields the page reads,
 * plus the manifest the file was. The save must keep every one of them. */
const BUTTON = {
  label: { en: 'Button and LED', zh: '按钮与 LED' },
  parts: ['esp32', 'button-module', 'led-5mm'],
  commands: [
    { name: 'led_on', run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }], timeoutMs: 500 },
    { name: 'led_off', run: [{ op: 'pin.write', args: { pin: 'led', level: 0 } }], timeoutMs: 500 },
  ],
  resources: [
    { kind: 'gpio', name: 'button', gpio: 4, direction: 'input' },
    { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
  ],
  examples: [{ name: 'light_up', label: { en: 'Light up', zh: '点亮' }, say: 'On.', run: [{ command: 'led_on' }] }],
  wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] },
  note: { en: 'On the bench.', zh: '在台子上。' },
  manifest: {
    id: 'button-led',
    adoptable: false,
    ending: 'Press the button',
    label: { en: 'Button and LED', zh: '按钮与 LED' },
    parts: ['esp32', 'button-module', 'led-5mm'],
    hardware: {
      capabilities: ['hear', 'speak', 'show'],
      ways: [{ source: 'board', needs: [{ part: 'board' }] }],
      channels: ['audio-in', 'audio-out', 'screen'],
      resources: [
        { kind: 'gpio', name: 'button', gpio: 4, direction: 'input' },
        { kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 },
      ],
    },
    tools: {
      commands: [
        { name: 'led_on', run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }], timeoutMs: 500 },
        { name: 'led_off', run: [{ op: 'pin.write', args: { pin: 'led', level: 0 } }], timeoutMs: 500 },
      ],
      examples: [{ name: 'light_up', label: { en: 'Light up', zh: '点亮' }, say: 'On.', run: [{ command: 'led_on' }] }],
    },
    behaviors: [{ on: { resource: 'button', level: 'low' }, run: [{ command: 'led_on' }] }],
    display: { anims: 'button-led' },
    constraints: ['The LED is on GPIO5.'],
    wiring: { links: [{ a: 'esp:GPIO5', b: 'led:A' }] },
    note: { en: 'On the bench.', zh: '在台子上。' },
    vendor: { board: 'acme' },
  },
};
const BUTTON_BODY = { id: 'button-led', ...BUTTON };

/** One plugin as `/api/bodies` sends it: enough to build the body again. */
const SERVO = {
  id: 'my-servo',
  label: { en: 'Servo', zh: '舵机' },
  commands: [{ name: 'point', run: [{ op: 'pin.write', args: { pin: 'sig', level: 1 } }], timeoutMs: 100 }],
  resources: [{ kind: 'gpio', name: 'sig', gpio: 5, direction: 'output', safe: 0 }],
};

/** A character that already follows the plugin: the card must come up checked.
 * `template` holds a plugin id there, exactly as the page writes it. */
const servoDetail = (): Detail => {
  const d = detail();
  d.config.body = { id: 'my-servo', template: 'my-servo' };
  return d;
};

/** One module as `/api/modules` lists it, with the body the install answers. */
const LED = {
  id: 'led-module',
  label: { en: 'LED module', zh: 'LED 模块' },
  parts: ['esp32', 'led-5mm', 'resistor'],
  note: { en: 'Works on the bench and on the board.', zh: '模拟器与真板都可用。' },
  examples: [
    { name: 'light_up', label: { en: 'Light up', zh: '点亮' }, say: 'Turn the desk LED on.', run: [{ command: 'led_on' }] },
    { name: 'light_down', label: { en: 'Light down', zh: '熄灭' }, say: 'Turn the desk LED off.', run: [{ command: 'led_off' }] },
  ],
  commands: ['led_on', 'led_off'],
};

/** `/api/bodies`' answer once the module's body exists in the brain. */
const LED_BODY = {
  id: 'led-module',
  label: LED.label,
  commands: [
    { name: 'led_on', run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }], timeoutMs: 500 },
    { name: 'led_off', run: [{ op: 'pin.write', args: { pin: 'led', level: 0 } }], timeoutMs: 500 },
  ],
  resources: [{ kind: 'gpio', name: 'led', gpio: 5, direction: 'output', safe: 0 }],
};

/**
 * A brain that lists one module, installs it, and only then lists its body —
 * with the call log, so the order the page asks in can be checked. The board
 * does not exist before the install, as in a brain that just started.
 */
const moduleFetch = ({ installError, refreshFails = false, examples, rows, initiallyInstalled = false, bodyExamples }: {
  installError?: string;
  /** The install wrote the body, but `/api/bodies` cannot be read back. */
  refreshFails?: boolean;
  /** The examples the install answers with, when not the module's own. */
  examples?: unknown;
  /** The `/api/modules` rows, when the test is about a malformed catalogue. */
  rows?: unknown[];
  /** A brain where the body was installed before this page was opened. */
  initiallyInstalled?: boolean;
  /** Examples on the `/api/bodies` row, for a body that is also a plugin. */
  bodyExamples?: BodyAction[];
} = {}) => {
  const calls: string[] = [];
  let installed = initiallyInstalled;
  const answer = (ok: boolean, body: unknown) => ({ ok, json: async () => body });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${path}`);
    if (path === '/api/modules') return answer(true, rows ?? [{ ...LED, installed }]);
    if (path === '/api/modules/led-module/install') {
      if (installError) return answer(false, { error: installError });
      installed = true;
      return answer(true, { body: LED_BODY, examples: examples ?? LED.examples });
    }
    if (path === '/api/bodies') {
      if (!installed) return answer(true, []);
      return refreshFails ? answer(false, {}) : answer(true, [{ ...LED_BODY, ...(bodyExamples ? { examples: bodyExamples } : {}) }]);
    }
    return answer(false, {});
  }));
  return calls;
};

afterEach(() => {
  vi.unstubAllGlobals();
  // The registry is process-wide and BodyTab fills it from the brain: the next
  // test starts from an empty one, as a page with no plugins would.
  registerPlugins({});
});

describe('BodyTab', () => {
  it('shows a card per body with what it needs and what it does', () => {
    renderTab(detail());
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    const pet = screen.getByRole('radio', { name: /pet on a screen/i });
    expect(pet).toBeChecked();
    const card = within(pet.closest('.body-card') as HTMLElement);
    expect(card.getByText(/hears you · speaks · shows/)).toBeVisible();
  });

  it('keeps the bench-only dry run out of the picker unless it is asked for', () => {
    renderTab(detail('toy'));
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(screen.queryByRole('radio', { name: /dry run/i })).toBeNull();
  });

  it('shows the dry run for a bench run', () => {
    window.history.replaceState({}, '', '/?bench');
    try {
      renderTab(detail('toy'));
      expect(screen.getAllByRole('radio')).toHaveLength(5);
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('never hides the body that is already chosen', () => {
    renderTab(detail('dry-run'));
    expect(screen.getByRole('radio', { name: /dry run/i })).toBeChecked();
  });

  it('never spends a line on what a body cannot do', () => {
    renderTab(detail());
    expect(screen.queryByText(/cannot/i)).toBeNull();
  });

  it('says the body is a set of capabilities, not a firmware', () => {
    renderTab(detail());
    expect(screen.getByText(/not the firmware/i)).toBeInTheDocument();
  });

  it('a voice-only body is a board with ears and a voice, and nothing else', () => {
    renderTab(detail('none'));
    const voice = screen.getByRole('radio', { name: /voice only/i });
    expect(voice).toBeChecked();
    const card = within(voice.closest('.body-card') as HTMLElement);
    expect(card.getByText(/ESP32-S3 board · microphone · speaker amp/)).toBeVisible();
  });

  it('a body that runs on a board says so, once', () => {
    renderTab(detail('toy'));
    expect(screen.getByText(/flash it once/i)).toBeInTheDocument();
    expect(screen.getAllByText(/flash it once/i)).toHaveLength(1);
  });

  it('does not offer the phone body yet', () => {
    installFakeApi();
    renderTab(detail('toy'));
    expect(screen.queryByText(/\/phone\/#token=/)).toBeNull();
    expect(screen.queryByText(/scan the QR code/i)).toBeNull();
  });

  it('picking a body writes its id and the template it follows', async () => {
    const update = vi.fn();
    renderTab(detail('none'), update);
    await userEvent.click(screen.getByRole('radio', { name: /toy on wheels/i }));
    expect(update).toHaveBeenCalledWith({ config: { body: { id: 'toy', template: 'toy' } } });
  });

  it('keeps a body of one’s own when switching template', async () => {
    const update = vi.fn();
    const d = detail();
    d.config.body = { id: 'my-dog', template: 'pet' };
    render(<BodyTab detail={d} update={update} />);
    await userEvent.click(screen.getByRole('radio', { name: /^voice only/i }));
    expect(update).toHaveBeenCalledWith({ config: { body: { template: 'none' } } });
  });

  it('does not mistake a property name for a template when keeping a body of one’s own', async () => {
    const update = vi.fn();
    const d = detail();
    // `TEMPLATES.constructor` is a function: a property read would call this a
    // template id and overwrite it.
    d.config.body = { id: 'constructor', template: 'pet' };
    render(<BodyTab detail={d} update={update} />);
    await userEvent.click(screen.getByRole('radio', { name: /^voice only/i }));
    expect(update).toHaveBeenCalledWith({ config: { body: { template: 'none' } } });
  });

  it('a config with no template resolves like the brain: voice only, not a missing body', () => {
    const d = detail();
    d.config.body = { id: 'my-bot' };
    renderTab(d);
    expect(screen.getByRole('radio', { name: /^voice only/i })).toBeChecked();
  });

  it('draws the fallback rather than an Object property for a body named after one', () => {
    const d = detail();
    d.config.body = { id: 'constructor' };
    render(<BodyTab detail={d} update={vi.fn()} />);
    expect(screen.getByRole('img', { name: 'Voice only' })).toBeInTheDocument();
  });

  it('keeps actions the body switched to can still run', async () => {
    const update = vi.fn();
    const d = detail('none');
    d.config.body.tools = structuredClone(TEMPLATES.none.actions) as BodyAction[];
    renderTab(d, update);
    // `play_sound` needs only the voice, which the pet has too.
    await userEvent.click(screen.getByRole('radio', { name: /pet on a screen/i }));
    expect(update).toHaveBeenCalledWith({ config: { body: { id: 'pet', template: 'pet' } } });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('clears a copied pose when switching to a voice-only body, and says so', async () => {
    const update = vi.fn();
    const d = detail('pet');
    d.config.body.tools = structuredClone(TEMPLATES.pet.actions) as BodyAction[];
    renderTab(d, update);
    // The pose needs a screen the voice-only body does not have: saving the
    // merge would leave a body `bodyProblem` refuses.
    await userEvent.click(screen.getByRole('radio', { name: /voice only/i }));
    expect(update).toHaveBeenCalledWith({
      config: { body: { id: 'none', template: 'none', tools: null, triggers: null } },
    });
    expect(screen.getByRole('status')).toHaveTextContent(/cannot run the actions or triggers/i);
    expect(screen.getByRole('status')).toHaveTextContent(/needs show/);
  });

  it('writes a switch as tools: null and carries no legacy prompts key', async () => {
    const update = vi.fn();
    const d = detail('pet');
    d.config.body.tools = structuredClone(TEMPLATES.pet.actions) as BodyAction[];
    // A character file written before the split: `prompts` is read by the brain
    // on load and is not the page's to keep. Switching must not re-send it.
    d.config.body.prompts = { rules: ['a fact'] };
    renderTab(d, update);
    await userEvent.click(screen.getByRole('radio', { name: /voice only/i }));
    const patch = update.mock.calls[0][0] as Patch;
    expect(patch.config?.body).toEqual({ id: 'none', template: 'none', tools: null, triggers: null });
    expect(patch.config?.body).not.toHaveProperty('prompts');
  });

  it('keeps a closed caption through a switch to a screen-less body and back', async () => {
    // Turning a caption off writes `{ caption: null }`. Keeping that override
    // while switching to a voice-only body must not make `bodyProblem` refuse
    // every later switch; the removal names nothing to draw.
    const update = vi.fn();
    const pet = detail('pet');
    pet.config.body = { id: 'pet', display: { caption: null } };
    const view = render(<BodyTab detail={pet} update={update} />);
    await userEvent.click(screen.getByRole('radio', { name: /voice only/i }));
    expect(update).toHaveBeenCalledWith({ config: { body: { id: 'none', template: 'none' } } });
    expect(screen.queryByRole('alert')).toBeNull();

    // And back: the same removal is still a valid override on a screen body.
    const updateBack = vi.fn();
    const none = detail('none');
    none.config.body = { id: 'none', template: 'none', display: { caption: null } };
    view.rerender(<BodyTab detail={none} update={updateBack} />);
    await userEvent.click(screen.getByRole('radio', { name: /pet on a screen/i }));
    expect(updateBack).toHaveBeenCalledWith({ config: { body: { id: 'pet', template: 'pet' } } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('draws the chosen body with the frames the brain has, and says it is not a simulation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ pet: [], tarot: ['320x240/back.jpg'] }) })));
    renderTab(detail('tarot'));
    expect(await screen.findByRole('img', { name: 'Tarot reader' })).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByTestId('body-preview').querySelector('image')?.getAttribute('href'))
      .toBe('/preview/tarot/320x240/back.jpg'));
    expect(screen.getByText(/not a simulation/i)).toBeInTheDocument();
  });

  it('lists a plugin body from the brain beside the built-in cards', async () => {
    fetchMock({ '/api/bodies': [SERVO] });
    renderTab(detail());
    expect(await screen.findByText('Servo')).toBeVisible();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    const radio = screen.getByRole('radio', { name: /servo/i });
    const card = within(radio.closest('.body-card') as HTMLElement);
    // A manifest that names no hardware is the voice-only shape, shown as the
    // abilities it gives rather than as a category.
    expect(card.getByText(/hears you · speaks/i)).toBeVisible();
    expect(card.getByText(/point/)).toBeVisible();
  });

  it('shows the abilities a plugin manifest declares, not voice-only', async () => {
    const screenPlugin = {
      id: 'screen-plugin',
      label: { en: 'Screen plugin', zh: '屏幕插件' },
      commands: [],
      resources: [],
      manifest: {
        id: 'screen-plugin',
        hardware: {
          capabilities: ['hear', 'speak', 'show'],
          ways: [{ source: 'board', needs: [{ part: 'board' }, { part: 'screen' }] }],
          channels: ['audio-in', 'audio-out', 'screen'],
        },
      },
    };
    fetchMock({ '/api/bodies': [screenPlugin] });
    renderTab(detail());
    const radio = await screen.findByRole('radio', { name: /screen plugin/i });
    const card = within(radio.closest('.body-card') as HTMLElement);
    expect(card.getByText(/hears you · speaks · shows/)).toBeVisible();
    expect(card.queryByText(/voice only/i)).toBeNull();
    expect(card.getByText(/ESP32-S3 board · SPI colour screen/)).toBeVisible();
  });

  it('derives the channels of a plugin that declares show without them', async () => {
    // The loader strips default channels the file never wrote, so `/api/bodies`
    // can send `show` with no `screen` channel. The page must derive the same
    // channels the server normalizer would, or `bodyProblem` refuses a body the
    // brain accepted and the card cannot be picked.
    const row = {
      id: 'show-plugin',
      label: { en: 'Show plugin', zh: '显示插件' },
      commands: [],
      resources: [],
      manifest: {
        id: 'show-plugin',
        hardware: {
          capabilities: ['hear', 'speak', 'show'],
          ways: [{ source: 'board', needs: [{ part: 'board' }, { part: 'screen' }] }],
        },
      },
    };
    fetchMock({ '/api/bodies': [row] });
    const update = vi.fn();
    renderTab(detail('none'), update);
    await userEvent.click(await screen.findByRole('radio', { name: /show plugin/i }));
    expect(update).toHaveBeenCalledWith({ config: { body: { id: 'show-plugin', template: 'show-plugin' } } });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows a plugin caption the manifest enabled, with its limits', async () => {
    // The resolved plugin body must carry the manifest's display, or the page
    // draws a server-enabled caption as off with the default limits.
    const row = structuredClone(BUTTON_BODY);
    (row.manifest as any).display = { anims: 'button-led', caption: { lines: 3, maxChars: 60 } };
    fetchMock({ '/api/bodies': [row] });
    const d = detail();
    d.config.body = { id: 'button-led', template: 'button-led' };
    render(<BodyTab detail={d} update={vi.fn()} />);
    await screen.findByRole('radio', { name: /button and led/i });
    expect(screen.getByRole('checkbox', { name: /caption/i })).toBeChecked();
    expect(screen.getByLabelText(/^lines$/i)).toHaveValue(3);
    expect(screen.getByLabelText(/characters per line/i)).toHaveValue(60);
  });

  it('shows an inherited caption removal in a plugin manifest as off', async () => {
    const row = structuredClone(BUTTON_BODY);
    (row.manifest as any).display = { anims: 'button-led', caption: null };
    fetchMock({ '/api/bodies': [row] });
    const d = detail();
    d.config.body = { id: 'button-led', template: 'button-led' };
    render(<BodyTab detail={d} update={vi.fn()} />);
    await screen.findByRole('radio', { name: /button and led/i });
    expect(screen.getByRole('checkbox', { name: /caption/i })).not.toBeChecked();
    expect(screen.getByLabelText(/^lines$/i)).toHaveValue(2);
  });

  it('renders a plugin way that names no needs', async () => {
    // `needs` is optional in a manifest way; a row without it must draw an
    // empty shopping list, not throw.
    const row = {
      id: 'bare-way',
      label: { en: 'Bare way', zh: '无需求' },
      commands: [],
      resources: [],
      manifest: {
        id: 'bare-way',
        hardware: {
          capabilities: ['hear', 'speak'],
          ways: [{ source: 'board' }],
          channels: ['audio-in', 'audio-out'],
        },
      },
    };
    fetchMock({ '/api/bodies': [row] });
    renderTab(detail());
    const radio = await screen.findByRole('radio', { name: /bare way/i });
    const card = within(radio.closest('.body-card') as HTMLElement);
    expect(card.getByText('nothing')).toBeVisible();
  });

  it('picking a plugin body writes its id and the template it follows', async () => {
    fetchMock({ '/api/bodies': [SERVO] });
    const update = vi.fn();
    renderTab(detail('none'), update);
    await userEvent.click(await screen.findByRole('radio', { name: /servo/i }));
    expect(update).toHaveBeenCalledWith({ config: { body: { id: 'my-servo', template: 'my-servo' } } });
  });

  /** A plugin that brings example actions, as `/api/bodies` sends it. */
  const servoExamples = () => [{
    name: 'point_at', label: { en: 'Point', zh: '指' }, say: 'Point at something.', run: [{ command: 'point' }],
  }];

  /** The card a body's radio lives in, looked up fresh after every render. */
  const cardOf = (name: string) => within(
    screen.getByRole('radio', { name }).closest('.body-card') as HTMLElement,
  );

  it('offers a plugin body\'s examples without picking that body', async () => {
    fetchMock({ '/api/bodies': [{ ...SERVO, examples: servoExamples() }] });
    const update = vi.fn();
    renderTab(detail(), update);
    const radio = await screen.findByRole('radio', { name: 'Servo' });
    await userEvent.click(cardOf('Servo').getByRole('button', { name: /add its examples/i }));
    // The card's controls sit beside its label: a click on the button must not
    // switch the body, and the examples are still a question, not a write.
    expect(radio).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Pet on a screen' })).toBeChecked();
    expect(update).not.toHaveBeenCalled();
    // One example reads as one: the plural table copy would say "actions".
    expect(cardOf('Servo').getByRole('button', { name: 'Add 1 example action' })).toBeVisible();
  });

  it('closes a plugin question on cancel without switching the body', async () => {
    fetchMock({ '/api/bodies': [{ ...SERVO, examples: servoExamples() }] });
    const update = vi.fn();
    renderTab(detail(), update);
    await screen.findByRole('radio', { name: 'Servo' });
    await userEvent.click(cardOf('Servo').getByRole('button', { name: /add its examples/i }));
    await userEvent.click(cardOf('Servo').getByRole('button', { name: 'Cancel' }));
    // Cancel promises no change: no PATCH, the pet is still the body, and the
    // question is gone while the card can still ask again.
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Pet on a screen' })).toBeChecked();
    expect(screen.queryByRole('button', { name: /add 1 example action/i })).toBeNull();
    expect(cardOf('Servo').getByRole('button', { name: /add its examples/i })).toBeVisible();
  });

  it('does not pick the body when a card\'s control strip is clicked', async () => {
    fetchMock({ '/api/bodies': [{ ...SERVO, examples: servoExamples() }] });
    const update = vi.fn();
    renderTab(detail(), update);
    const radio = await screen.findByRole('radio', { name: 'Servo' });
    // The strip's padding is not a control; a near-miss on it must not switch
    // the body.
    await userEvent.click(radio.closest('.body-card')?.querySelector('.toggle') as HTMLElement);
    expect(radio).not.toBeChecked();
    expect(update).not.toHaveBeenCalled();
  });

  it('names a plugin card\'s radio by the body alone, not by its controls', async () => {
    fetchMock({ '/api/bodies': [{ ...SERVO, examples: servoExamples() }] });
    renderTab(detail());
    // A label wrapping the buttons would name the radio "Servo … Add its
    // examples": the name is the body, and the card's controls are siblings.
    const radio = await screen.findByRole('radio', { name: 'Servo' });
    expect(cardOf('Servo').getByRole('button', { name: /add its examples/i })).toBeVisible();
    expect(radio).not.toHaveAccessibleName(/add its examples/i);
  });

  it('still picks a plugin body when the text of its card is clicked', async () => {
    fetchMock({ '/api/bodies': [SERVO] });
    const update = vi.fn();
    renderTab(detail('none'), update);
    await screen.findByRole('radio', { name: 'Servo' });
    await userEvent.click(cardOf('Servo').getByText('Servo'));
    expect(update).toHaveBeenCalledWith({ config: { body: { id: 'my-servo', template: 'my-servo' } } });
  });

  it('adopts the plugin examples the person confirmed', async () => {
    fetchMock({ '/api/bodies': [{ ...SERVO, examples: servoExamples() }] });
    const update = vi.fn();
    renderTab(detail(), update);
    await screen.findByRole('radio', { name: 'Servo' });
    await userEvent.click(cardOf('Servo').getByRole('button', { name: /add its examples/i }));
    await userEvent.click(cardOf('Servo').getByRole('button', { name: 'Add 1 example action' }));
    // One write, and it is the adoption: the body follows the plugin.
    expect(update).toHaveBeenCalledTimes(1);
    const last = update.mock.calls.at(-1)?.[0] as Patch;
    expect(last.config?.body?.template).toBe('my-servo');
    expect(last.config?.body?.tools?.map((action) => action.name)).toEqual(['point_at']);
  });

  it('offers each plugin card its own examples, not another card\'s', async () => {
    const lamp = {
      ...SERVO,
      id: 'my-lamp',
      label: { en: 'Lamp', zh: '灯' },
      examples: [
        { name: 'lamp_on', label: { en: 'On', zh: '开' }, say: 'On.', run: [{ command: 'point' }] },
        { name: 'lamp_off', label: { en: 'Off', zh: '关' }, say: 'Off.', run: [{ command: 'point' }] },
      ],
    };
    fetchMock({ '/api/bodies': [{ ...SERVO, examples: servoExamples() }, lamp] });
    const update = vi.fn();
    renderTab(detail(), update);
    await screen.findByRole('radio', { name: 'Lamp' });

    await userEvent.click(cardOf('Servo').getByRole('button', { name: /add its examples/i }));
    expect(cardOf('Servo').getByRole('button', { name: 'Add 1 example action' })).toBeVisible();
    // The lamp has not been asked about: its card shows no question.
    expect(cardOf('Lamp').queryByRole('button', { name: /example action/i })).toBeNull();

    await userEvent.click(cardOf('Lamp').getByRole('button', { name: /add its examples/i }));
    expect(cardOf('Lamp').getByRole('button', { name: 'Add 2 example actions' })).toBeVisible();
    // The servo's question belonged to the servo's card, so it is gone now.
    expect(cardOf('Servo').queryByRole('button', { name: /example action/i })).toBeNull();

    await userEvent.click(cardOf('Lamp').getByRole('button', { name: 'Add 2 example actions' }));
    const last = update.mock.calls.at(-1)?.[0] as Patch;
    expect(last.config?.body?.template).toBe('my-lamp');
    expect(last.config?.body?.tools?.map((action) => action.name)).toEqual(['lamp_on', 'lamp_off']);
  });

  it('drops an unanswered examples question when another body is picked', async () => {
    fetchMock({ '/api/bodies': [{ ...SERVO, examples: servoExamples() }] });
    const update = vi.fn();
    renderTab(detail(), update);
    await screen.findByRole('radio', { name: 'Servo' });
    await userEvent.click(cardOf('Servo').getByRole('button', { name: /add its examples/i }));
    expect(cardOf('Servo').getByRole('button', { name: /add 1 example action/i })).toBeVisible();
    await userEvent.click(screen.getByRole('radio', { name: 'Voice only' }));
    // The question belonged to the card that asked; it must not stay open
    // under a body that was just switched to.
    expect(screen.queryByRole('button', { name: /add 1 example action/i })).toBeNull();
    expect(update).toHaveBeenCalledWith({ config: { body: { id: 'none', template: 'none' } } });
  });

  it('offers no examples button for a plugin that brings none', async () => {
    fetchMock({ '/api/bodies': [SERVO, { ...SERVO, id: 'empty-plugin', label: { en: 'Empty', zh: '空' }, examples: [] }] });
    renderTab(detail());
    const plain = await screen.findByRole('radio', { name: /servo/i });
    expect(within(plain.closest('.body-card') as HTMLElement).queryByRole('button', { name: /add its examples/i })).toBeNull();
    const empty = screen.getByRole('radio', { name: /empty/i });
    expect(within(empty.closest('.body-card') as HTMLElement).queryByRole('button', { name: /add its examples/i })).toBeNull();
  });

  it('marks the plugin body checked when the config already follows it', async () => {
    fetchMock({ '/api/bodies': [SERVO] });
    renderTab(servoDetail());
    // The page must register the plugin before resolving: an empty registry
    // sends `my-servo` back to `none`, and the wrong radio wins.
    expect(await screen.findByRole('radio', { name: /servo/i })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^voice only/i })).not.toBeChecked();
  });

  it('hands a plugin body\'s parts, wiring and note to the manifest editor', async () => {
    const body = {
      ...SERVO,
      parts: ['esp32', 'servo'],
      examples: [{ name: 'point_at', label: { en: 'Point', zh: '指' }, say: 'Point.', run: [{ command: 'point' }] }],
      wiring: { links: [{ a: 'esp:GPIO5', b: 'servo:SIG' }] },
      note: { en: 'A servo on the bench.', zh: '台子上的舵机。' },
    };
    fetchMock({ '/api/bodies': [body] });
    renderTab(servoDetail());
    await screen.findByRole('radio', { name: /servo/i });
    await userEvent.click(screen.getByText(/Pins and examples of my-servo/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-servo');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const call = (globalThis.fetch as any).mock.calls.find((entry: any[]) => String(entry[0]) === '/api/bodies/save');
    const sent = JSON.parse(call[1].body);
    // The save is the v2 manifest: the plugin's own tools, and the bench half
    // the page must not drop.
    expect(sent.tools.examples.map((action: any) => action.name)).toEqual(['point_at']);
    expect(sent.hardware.resources[0].name).toBe('sig');
    expect(sent.parts).toEqual(['esp32', 'servo']);
    expect(sent.wiring.links[0].b).toBe('servo:SIG');
    expect(sent.note).toEqual({ en: 'A servo on the bench.', zh: '台子上的舵机。' });
  });

  it('saves a plugin body with every field the page received', async () => {
    fetchMock({ '/api/bodies': [BUTTON_BODY] });
    const d = detail();
    d.config.body = { id: 'button-led', template: 'button-led' };
    renderTab(d);
    await screen.findByRole('radio', { name: /button and led/i });
    await userEvent.click(screen.getByText(/Pins and examples of button-led/));
    await userEvent.type(screen.getByLabelText(/Save as/), 'bench-button');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
    const call = (globalThis.fetch as any).mock.calls.find((entry: any[]) => String(entry[0]) === '/api/bodies/save');
    const sent = JSON.parse(call[1].body);
    // Everything but the chosen name is the manifest the brain sent: the
    // behaviors, ending, adoptable marker, display and constraints a resolved
    // body alone cannot tell the page about.
    expect(sent).toEqual({ ...BUTTON.manifest, id: 'bench-button' });
    expect(sent).not.toHaveProperty('template');
    expect(sent).not.toHaveProperty('fixedTools');
  });

  it('accepts an action that calls a plugin command, and refuses one that does not', async () => {
    fetchMock({ '/api/bodies': [SERVO] });
    const update = vi.fn();
    renderTab(servoDetail(), update);
    await screen.findByRole('radio', { name: /servo/i });
    const action = (command: string) => [{
      name: 'point_at', label: { en: 'Point', zh: '指' }, say: 'Point at something.', run: [{ command }],
    }];
    const box = screen.getByLabelText('Actions') as HTMLTextAreaElement;

    fireEvent.change(box, { target: { value: JSON.stringify(action('point'), null, 2) } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(update).toHaveBeenCalledWith({ config: { body: { tools: action('point') } } });

    fireEvent.change(box, { target: { value: JSON.stringify(action('nope'), null, 2) } });
    expect(screen.getByRole('alert')).toHaveTextContent(/unknown command "nope"/);
  });

  it('leaves the built-in cards exactly as they are when the plugin list fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    renderTab(detail());
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(screen.queryByText('Servo')).toBeNull();
  });

  it('clears the browser plugin registry when the brain lists none', async () => {
    // The registry is process-wide: a page that already found a plugin (or a
    // previous test) holds one body, and an empty answer must replace it rather
    // than merge into it. Without this the `my-servo` card outlives the plugin.
    registerPlugins({ 'my-servo': { ...structuredClone(TEMPLATES.none), id: 'my-servo', label: { en: 'Servo', zh: '舵机' } } });
    fetchMock({ '/api/bodies': [] });
    renderTab(detail());
    await vi.waitFor(() => expect(pluginBodies()).toEqual({}));
    expect(screen.getAllByRole('radio')).toHaveLength(4);
  });

  it('offers the chosen body\'s actions under the cards, as the template has them', () => {
    renderTab(detail('tarot'));
    const box = screen.getByLabelText('Actions') as HTMLTextAreaElement;
    expect(JSON.parse(box.value)).toEqual(TEMPLATES.tarot.actions);
    expect(screen.getByText(/these are the template/i)).toBeInTheDocument();
  });

  it('tells a plugin body it is simulator-only, not that it can be flashed', async () => {
    // The body firmware has no command channel: reusing the board line here
    // promised a flash that would produce a body which cannot answer a `cmd`.
    fetchMock({ '/api/bodies': [SERVO] });
    renderTab(servoDetail());
    await screen.findByRole('radio', { name: /servo/i });

    expect(screen.getByText(/simulator only — no board firmware/i)).toBeInTheDocument();
    expect(screen.getByText(/wiring the pins it names/i)).toBeInTheDocument();
    expect(screen.queryByText(/flash it once from set up a board/i)).toBeNull();
  });

  it('a body with no art is still drawn, without a broken picture in it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ pet: [], tarot: [] }) })));
    renderTab(detail('tarot'));
    expect(await screen.findByRole('img', { name: 'Tarot reader' })).toBeInTheDocument();
    expect(screen.getByTestId('body-preview').querySelector('image')).toBeNull();
    expect(screen.getByTestId('body-preview').querySelector('[data-part="screen"]')).not.toBeNull();
  });

  it('lists the modules with what they are made of and how many actions they bring', async () => {
    moduleFetch();
    renderTab(detail());
    const name = await screen.findByText('LED module');
    const card = within(name.closest('.module-card') as HTMLElement);
    expect(card.getByText(/led-5mm/)).toBeVisible();
    expect(card.getByText(/2 example actions/i)).toBeVisible();
    expect(card.getByText(/2 commands/i)).toBeVisible();
    expect(card.getByText(/works on the bench/i)).toBeVisible();
    expect(card.getByRole('button', { name: /add to this character/i })).toBeVisible();
  });

  it('installs, refreshes the body list, then adopts with the confirmed examples', async () => {
    const calls = moduleFetch();
    // Registration must already have happened when the PATCH is handed over:
    // this assertion runs inside the mock, at write time.
    const update = vi.fn((_patch: Patch) => {
      expect(pluginBodies()).toHaveProperty('led-module');
    });
    renderTab(detail(), update);
    await userEvent.click(await screen.findByRole('button', { name: /add to this character/i }));
    await userEvent.click(screen.getByRole('button', { name: /add 2 example actions/i }));
    const patch = update.mock.calls[0][0] as Patch;
    expect(patch.config?.body).toEqual(expect.objectContaining({ template: 'led-module' }));
    // The confirmed examples are the point of the step, not just the template.
    expect(patch.config?.body?.tools?.map((action) => action.name)).toEqual(['light_up', 'light_down']);
    const installed = calls.indexOf('POST /api/modules/led-module/install');
    const refresh = calls.indexOf('GET /api/bodies', installed + 1);
    expect(installed).toBeGreaterThan(-1);
    expect(refresh).toBeGreaterThan(installed);
  });

  it('adopting keeps the actions the module can run and says what it left behind', async () => {
    moduleFetch();
    const d = detail('toy');
    d.config.body.tools = structuredClone(TEMPLATES.toy.actions) as BodyAction[];
    // Stored triggers are raw: the one naming a dropped action must not reach
    // the next read of the actions editor.
    d.config.body.triggers = [
      { on: 'shake', action: 'move' },
      { on: 'button', action: 'play_sound' },
    ];
    const update = vi.fn();
    renderTab(d, update);
    await userEvent.click(await screen.findByRole('button', { name: /add to this character/i }));
    await userEvent.click(screen.getByRole('button', { name: /add 2 example actions/i }));
    const patch = update.mock.calls[0][0] as Patch;
    // The toy drives; a voice-only module body does not. A sound needs only the
    // voice, so it is carried over with the module's own examples.
    expect(patch.config?.body?.tools?.map((action) => action.name))
      .toEqual(['play_sound', 'light_up', 'light_down']);
    expect(patch.config?.body?.triggers).toEqual([{ on: 'button', action: 'play_sound' }]);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(/cannot run these actions/i);
    expect(status).toHaveTextContent(/move, cruise, stop/);
  });

  it('does not write an adoption the module body still refuses, and says why', async () => {
    // An example that takes the tool-writing action's name: the merged body is
    // refused, so nothing may be written — the sentence is the whole result.
    moduleFetch({ examples: [{ name: 'set_reply_language', label: { en: 'x', zh: 'x' }, say: 'x', run: [] }] });
    const update = vi.fn();
    renderTab(detail(), update);
    await userEvent.click(await screen.findByRole('button', { name: /add to this character/i }));
    await userEvent.click(screen.getByRole('button', { name: /add 1 example action/i }));
    expect(screen.getByRole('status')).toHaveTextContent(/set_reply_language is the tool that writes config/i);
    expect(update).not.toHaveBeenCalled();
  });

  it('marks the module installed and keeps a per-character entry', async () => {
    moduleFetch();
    renderTab(detail());
    await userEvent.click(await screen.findByRole('button', { name: /add to this character/i }));
    const section = (await screen.findByRole('heading', { name: 'Modules' })).closest('section') as HTMLElement;
    const card = within(section).getAllByText('LED module')[0].closest('.module-card') as HTMLElement;
    expect(within(card).getByText(/installed/i)).toBeVisible();
    expect(within(card).queryByRole('button', { name: /add to this character/i })).toBeNull();
    // Installed is body-level; the examples are still this character's choice.
    expect(within(card).getByRole('button', { name: /add its examples/i })).toBeVisible();
    expect(within(card).getByRole('button', { name: /reinstall/i })).toBeVisible();
    expect(card).toHaveTextContent(/connected body must pair again/i);
  });

  it('offers the examples to a second character whose page has no entry yet', async () => {
    // The body is on the brain; this page just opened and its plugin registry
    // is empty. Clicking adds the examples without a second install.
    const calls = moduleFetch({ initiallyInstalled: true });
    const update = vi.fn();
    renderTab(detail(), update);
    await userEvent.click(await screen.findByRole('button', { name: /add its examples/i }));
    await userEvent.click(screen.getByRole('button', { name: /add 2 example actions/i }));
    expect(calls).toContain('GET /api/bodies');
    expect(calls.some((call) => call.startsWith('POST'))).toBe(false);
    const patch = update.mock.calls[0][0] as Patch;
    expect(patch.config?.body?.template).toBe('led-module');
    expect(patch.config?.body?.tools?.map((action) => action.name)).toEqual(['light_up', 'light_down']);
  });

  it('says one example action in the module hint, not "1 example actions"', async () => {
    const one = LED.examples.slice(0, 1);
    moduleFetch({ rows: [{ ...LED, installed: true, examples: one }] });
    renderTab(detail());
    const card = (await screen.findByText('LED module')).closest('.module-card') as HTMLElement;
    expect(within(card).getByText('1 example action')).toBeVisible();
    expect(within(card).queryByText(/1 example actions/i)).toBeNull();
  });

  it('asks one question for a body that is both a module and a plugin card', async () => {
    // The module panel and `/api/bodies` both name `led-module`: one body, two
    // cards. Whichever card asks, the confirmation is drawn once, under it.
    moduleFetch({ initiallyInstalled: true, bodyExamples: LED.examples });
    renderTab(detail());
    await screen.findByRole('radio', { name: 'LED module' });
    const moduleCard = () => within(
      (screen.getByRole('heading', { name: 'Modules' }).closest('section') as HTMLElement),
    ).getAllByText('LED module')[0].closest('.module-card') as HTMLElement;
    const pluginCard = () => screen.getByRole('radio', { name: 'LED module' }).closest('.body-card') as HTMLElement;
    expect(screen.getAllByRole('button', { name: /add its examples/i })).toHaveLength(2);

    await userEvent.click(within(moduleCard()).getByRole('button', { name: /add its examples/i }));
    expect(within(moduleCard()).getByRole('button', { name: /add 2 example actions/i })).toBeVisible();
    expect(within(pluginCard()).queryByRole('button', { name: /add 2 example actions/i })).toBeNull();
    expect(screen.getAllByRole('button', { name: /add 2 example actions/i })).toHaveLength(1);

    // The plugin card's own button moves the question under itself instead.
    await userEvent.click(within(pluginCard()).getByRole('button', { name: /add its examples/i }));
    expect(within(pluginCard()).getByRole('button', { name: /add 2 example actions/i })).toBeVisible();
    expect(within(moduleCard()).queryByRole('button', { name: /add 2 example actions/i })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^cancel$/i })).toHaveLength(1);
  });

  it('reports a plugin card\'s failed body reload outside the module panel', async () => {
    // The page lists the body, then its registry is replaced (a reload in
    // another tab reads the same). Asking needs a re-read, and the brain cannot
    // give one: the sentence must still be shown, with no module panel to sit in.
    let listed = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === '/api/bodies') {
        listed += 1;
        return listed === 1
          ? { ok: true, json: async () => [{ ...SERVO, examples: servoExamples() }] }
          : { ok: false, json: async () => ({}) };
      }
      return { ok: false, json: async () => ({}) };
    }));
    const update = vi.fn();
    renderTab(detail(), update);
    await screen.findByRole('radio', { name: 'Servo' });
    registerPlugins({});
    await userEvent.click(cardOf('Servo').getByRole('button', { name: /add its examples/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reload/i);
    expect(screen.queryByRole('heading', { name: 'Modules' })).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it('still offers the examples after a cancel and a reload', async () => {
    moduleFetch();
    const first = render(<BodyTab detail={detail()} update={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: /add to this character/i }));
    await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    first.unmount();
    // A fresh page starts with the body installed and no registry entry of its
    // own: the per-character entry must still be there.
    registerPlugins({});
    const update = vi.fn();
    renderTab(detail(), update);
    await userEvent.click(await screen.findByRole('button', { name: /add its examples/i }));
    await userEvent.click(screen.getByRole('button', { name: /add 2 example actions/i }));
    const patch = update.mock.calls[0][0] as Patch;
    expect(patch.config?.body?.tools?.map((action) => action.name))
      .toEqual(['light_up', 'light_down']);
  });

  it('still switches the body when the examples are turned down', async () => {
    moduleFetch();
    const update = vi.fn();
    renderTab(detail(), update);
    await userEvent.click(await screen.findByRole('button', { name: /add to this character/i }));
    await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(update).toHaveBeenCalledWith({
      config: { body: { id: 'led-module', template: 'led-module', tools: [] } },
    });
  });

  it('shows why an install failed, and writes nothing', async () => {
    moduleFetch({ installError: 'led-module was refused by the plugin loader' });
    const update = vi.fn();
    renderTab(detail(), update);
    await userEvent.click(await screen.findByRole('button', { name: /add to this character/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/refused by the plugin loader/);
    expect(update).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /example actions/i })).toBeNull();
  });

  it('says the body is installed but this page could not reload it', async () => {
    // The brain wrote the body but `/api/bodies` failed. It is installed, so
    // "could not install" would be false; the entry stays so a reload can finish
    // the adoption.
    moduleFetch({ refreshFails: true });
    const update = vi.fn();
    renderTab(detail(), update);
    await userEvent.click(await screen.findByRole('button', { name: /add to this character/i }));
    expect(await screen.findByRole('alert'))
      .toHaveTextContent(/installed, but this page could not reload it/i);
    expect(screen.queryByRole('button', { name: /example actions/i })).toBeNull();
    const section = (await screen.findByRole('heading', { name: 'Modules' })).closest('section') as HTMLElement;
    const card = within(section).getAllByText('LED module')[0].closest('.module-card') as HTMLElement;
    expect(within(card).getByText(/^installed$/i)).toBeVisible();
    expect(within(card).getByRole('button', { name: /add its examples/i })).toBeVisible();
    expect(update).not.toHaveBeenCalled();
  });

  it('skips a module row whose examples are not a list', async () => {
    moduleFetch({ rows: [{ ...LED, examples: undefined }] });
    renderTab(detail());
    // The panel is empty, so the page keeps exactly the body cards it had.
    await vi.waitFor(() => expect(pluginBodies()).toEqual({}));
    expect(screen.queryByText('LED module')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Modules' })).toBeNull();
  });
});

describe('BodyTab: save any body as a new body', () => {
  /** The body `/api/bodies` lists once a template was saved as `my-pet`. */
  const SAVED_PET = {
    id: 'my-pet',
    label: { en: 'My pet', zh: '我的宠物' },
    commands: [],
    resources: [],
    manifest: { display: { anims: 'pet' } },
  };

  /** A brain that lists nothing, accepts one save, and lists the saved body
   * afterwards. `refreshFails` is a brain that wrote the body but cannot read
   * the list back; `listsSaved: false` is a list that comes back without it. */
  const saveFetch = ({ refreshFails = false, listsSaved = true }: {
    refreshFails?: boolean;
    listsSaved?: boolean;
  } = {}) => {
    const calls: Array<{ method: string; path: string }> = [];
    let reads = 0;
    let saved = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, path });
      const answer = (ok: boolean, body: unknown) => ({ ok, json: async () => body });
      if (path === '/api/bodies') {
        reads += 1;
        if (reads > 1 && refreshFails) return answer(false, {});
        return answer(true, saved && listsSaved ? [SAVED_PET] : []);
      }
      if (path === '/api/bodies/save') {
        saved = true;
        return answer(true, { id: 'my-pet' });
      }
      return answer(false, {});
    }));
    return calls;
  };

  const saveAs = async (summary: RegExp, id: string) => {
    await userEvent.click(screen.getByText(summary));
    await userEvent.type(screen.getByLabelText(/Save as/), id);
    await userEvent.click(screen.getByRole('button', { name: 'Save as a new body' }));
  };

  it('offers Save as a new body for a template with no pins of its own', () => {
    renderTab(detail('pet'));
    expect(screen.getByText(/Pins and examples of pet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save as a new body' })).toBeEnabled();
  });

  it('offers it for every template, not only the one with resources', () => {
    renderTab(detail('tarot'));
    expect(screen.getByText(/Pins and examples of tarot/)).toBeInTheDocument();
  });

  it('saves a template with its capabilities, ways, channels, display, constraints and actions', async () => {
    saveFetch();
    renderTab(detail('tarot'));
    await saveAs(/Pins and examples of tarot/, 'my-tarot');
    const call = (globalThis.fetch as any).mock.calls.find((entry: any[]) => String(entry[0]) === '/api/bodies/save');
    const sent = JSON.parse(call[1].body);
    // The template is the only copy of the manifest there is: what the card
    // promised must be what the file says, or the saved body is a different one.
    expect(sent.hardware.capabilities).toEqual(TEMPLATES.tarot.capabilities);
    expect(sent.hardware.ways).toEqual(TEMPLATES.tarot.ways);
    expect(sent.hardware.channels).toEqual(TEMPLATES.tarot.channels);
    expect(sent.hardware.resources).toEqual([]);
    expect(sent.tools.examples.map((action: any) => action.name))
      .toEqual(TEMPLATES.tarot.actions.map((action) => action.name));
    expect(sent.tools.triggers).toEqual(TEMPLATES.tarot.triggers);
    expect(sent.display).toEqual(TEMPLATES.tarot.display);
    expect(sent.constraints).toEqual(TEMPLATES.tarot.constraints);
    // A manifest needs a parts list and a template names its bill of materials
    // in its ways: the required gear travels as the catalogue's part ids, and
    // the optional wand does not travel at all.
    expect(sent.parts).toEqual(['esp32', 'inmp441', 'max98357a', 'ssd1306']);
    expect(sent).not.toHaveProperty('template');
  });

  it('saves a pet with the catalogue parts its ways name', async () => {
    saveFetch();
    renderTab(detail('pet'));
    await saveAs(/Pins and examples of pet/, 'my-pet');
    const call = (globalThis.fetch as any).mock.calls.find((entry: any[]) => String(entry[0]) === '/api/bodies/save');
    const sent = JSON.parse(call[1].body);
    // The shopping-list vocabulary is not the simulator's: "board" is an esp32.
    expect(sent.parts).toEqual(['esp32', 'inmp441', 'max98357a', 'ssd1306']);
  });

  it('after a save refreshes the registry, then switches the character to the saved body', async () => {
    const calls = saveFetch();
    const update = vi.fn();
    renderTab(detail('pet'), update);
    await saveAs(/Pins and examples of pet/, 'my-pet');
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    // The page now knows the body before the character follows it: the switch
    // is written against the refreshed list, not a name the page has never seen.
    expect(pluginBodies()).toHaveProperty('my-pet');
    expect(update).toHaveBeenCalledWith({
      config: {
        body: {
          id: 'my-pet', template: 'my-pet', tools: null, triggers: null, extraConstraints: null,
        },
      },
    });
    // `display: null` would remove the display itself, animation included, so
    // the switch must leave the saved body's own display alone.
    const patchBody = update.mock.calls[0][0].config.body;
    expect(patchBody).not.toHaveProperty('display');
    expect(resolveBody('my-pet', patchBody).display?.anims).toBe('pet');
    expect(screen.getByRole('status')).toHaveTextContent(/pair/i);
    const savedAt = calls.findIndex((call) => call.method === 'POST' && call.path === '/api/bodies/save');
    const refreshedAt = calls.findIndex((call, at) => at > savedAt && call.method === 'GET' && call.path === '/api/bodies');
    expect(savedAt).toBeGreaterThan(-1);
    expect(refreshedAt).toBeGreaterThan(savedAt);
  });

  it('a failed refresh writes nothing and says the body was saved but not reloaded', async () => {
    saveFetch({ refreshFails: true });
    const update = vi.fn();
    renderTab(detail('pet'), update);
    await saveAs(/Pins and examples of pet/, 'my-pet');
    // The save did happen, so "could not install" would be false: the sentence
    // names the save and the reload.
    expect(await screen.findByRole('alert'))
      .toHaveTextContent(/saved, but this page could not reload it/i);
    expect(screen.queryByText(/installed, but this page could not reload it/i)).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it('does not switch to a saved body the refreshed list does not carry', async () => {
    saveFetch({ listsSaved: false });
    const update = vi.fn();
    renderTab(detail('pet'), update);
    await saveAs(/Pins and examples of pet/, 'my-pet');
    expect(await screen.findByRole('alert'))
      .toHaveTextContent(/saved, but this page could not reload it/i);
    expect(update).not.toHaveBeenCalled();
  });

  it('keeps the save disabled for a body with no actions, and says why', () => {
    renderTab(detail('none'));
    expect(screen.getByText(/Pins and examples of none/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save as a new body' })).toBeDisabled();
    expect(screen.getByText(/at least one example action/i)).toBeInTheDocument();
  });

  it('keeps the save disabled for a body with no catalogue parts, and says why', () => {
    // The dry run is reached through no hardware at all: there is nothing for
    // the server's `parts` list, and the POST would be refused.
    const calls = saveFetch();
    renderTab(detail('dry-run'));
    expect(screen.getByText(/Pins and examples of dry-run/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save as a new body' })).toBeDisabled();
    expect(screen.getByText(/no parts to save/i)).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/bodies/save')).toBe(false);
  });
});
