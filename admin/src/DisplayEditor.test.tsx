// The Display section is the character's own caption override, not the body's
// manifest: these tests drive it through `BodyTab`, because what it writes and
// what it reads only make sense beside `resolveBody`.
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BodyTab } from './BodyTab';
import { bodyProblem, resolveBody } from '../../core/bodies.js';
import { characterById, createCharacter, patchCharacter } from '../../server/characters.js';
import type { Detail, Patch } from './types';

const detail = (id: 'pet' | 'tarot' | 'none' = 'pet'): Detail => ({
  id: 'A', name: 'A', token: 'ab'.repeat(16), config: {
    stt: { baseURL: '', apiKey: '', model: '', prompt: '' },
    llm: { baseURL: '', apiKey: '', model: '' },
    tts: { baseURL: '', apiKey: '', model: '', voice: '' },
    reflex: { baseURL: '', apiKey: '', model: '', enabled: true, threshold: 0.8, state: '', question: null },
    lang: 'en', replyLang: null, bargeIn: true, wakeWord: false,
    body: { id }, persona: '',
  }, endpoints: [], savedReflexes: [], online: false,
});

/** The brain's answers: the lists are empty, and the preview route answers with
 * bytes. The log is what the preview test reads. */
const stubBrain = (preview = new Blob(['jpeg'], { type: 'image/jpeg' })) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === '/api/screen/preview') {
      return { ok: true, blob: async () => preview, json: async () => ({}) };
    }
    if (url === '/api/bodies' || url === '/api/modules') return { ok: true, json: async () => [] };
    return { ok: false, json: async () => ({}) };
  }));
  return calls;
};

let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;

beforeEach(() => {
  createObjectURL = vi.fn(() => 'blob:caption-preview');
  revokeObjectURL = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL });
});

afterEach(() => {
  delete (URL as any).createObjectURL;
  delete (URL as any).revokeObjectURL;
  vi.unstubAllGlobals();
});

describe('Display editor', () => {
  /** The source line read as one sentence. The id sits in a nested <code>, so
   * this normalises the whole paragraph rather than matching a substring that
   * would pass even when the label and the id disagree. */
  const expectSource = (id: string) => {
    const line = screen.getByText(/^Animation source:$/).closest('p');
    expect(line?.textContent?.replace(/\s+/g, ' ').trim()).toBe(`Animation source: ${id}`);
  };

  it('turning the caption on writes the override and keeps the animation', async () => {
    stubBrain();
    const update = vi.fn();
    render(<BodyTab detail={detail('pet')} update={update} />);
    await userEvent.click(screen.getByRole('checkbox', { name: /caption/i }));
    expect(update).toHaveBeenCalledWith({
      config: { body: { display: { caption: { lines: 2, maxChars: 40 } } } },
    });
  });

  it('reads a stored caption null as off', () => {
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'pet', caption: null };
    render(<BodyTab detail={d} update={vi.fn()} />);
    expect(screen.getByRole('checkbox', { name: /caption/i })).not.toBeChecked();
  });

  it('turning the caption off writes the removal sentinel', async () => {
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'pet', caption: { lines: 3, maxChars: 60 } };
    const update = vi.fn();
    render(<BodyTab detail={d} update={update} />);
    await userEvent.click(screen.getByRole('checkbox', { name: /caption/i }));
    // The removal sentinel is null, not undefined: JSON would drop an absent
    // key and the server's deepMerge would keep the old caption object. Only
    // the caption is named — the template still supplies `anims`.
    expect((update.mock.calls[0][0] as Patch).config?.body?.display).toEqual({
      caption: null,
    });
  });

  it('a saved removal survives the server merge and the next load', () => {
    // The real path: what DisplayEditor writes, then patchCharacter's deepMerge,
    // then the read a reconnect does. Only `caption` is on disk; `anims`
    // comes back from the template through resolveBody.
    const dir = mkdtempSync(join(tmpdir(), 'bot-reborn-caption-'));
    try {
      const c = createCharacter('Rex', dir);
      patchCharacter(c.path, {
        config: { body: { id: 'pet', display: { caption: { lines: 2, maxChars: 40 } } } },
      });
      patchCharacter(c.path, { config: { body: { display: { caption: null } } } });

      const saved = characterById(c.id, dir);
      if (!saved) throw new Error('the character did not load back');
      expect(saved.config.body.display).toEqual({ caption: null });
      const resolved = resolveBody(saved.config.body.id, saved.config.body);
      expect(resolved.display).toEqual({ anims: 'pet', caption: null });
      expect(bodyProblem(resolved)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('changing a limit while the caption is on writes the new override', async () => {
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'pet', caption: { lines: 2, maxChars: 40 } };
    const update = vi.fn();
    render(<BodyTab detail={d} update={update} />);
    fireEvent.change(screen.getByLabelText(/^lines$/i), { target: { value: '3' } });
    expect(update).toHaveBeenCalledWith({
      config: { body: { display: { caption: { lines: 3, maxChars: 40 } } } },
    });
  });

  it('types a multi-digit limit as a draft instead of clamping each keystroke', () => {
    // Typing "24" over "40": the first "2" is below the floor and must not be
    // turned into 10, or the second keystroke would make it "104".
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'pet', caption: { lines: 2, maxChars: 40 } };
    const update = vi.fn();
    render(<BodyTab detail={d} update={update} />);
    const input = screen.getByLabelText(/characters per line/i);

    fireEvent.change(input, { target: { value: '2' } });
    expect(update).not.toHaveBeenCalled();
    expect(input).toHaveValue(2);

    fireEvent.change(input, { target: { value: '24' } });
    expect(update).toHaveBeenCalledWith({
      config: { body: { display: { caption: { lines: 2, maxChars: 24 } } } },
    });
  });

  it('clamps a draft on blur and writes only the committed value', () => {
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'pet', caption: { lines: 2, maxChars: 40 } };
    const update = vi.fn();
    render(<BodyTab detail={d} update={update} />);
    const lines = screen.getByLabelText(/^lines$/i);

    fireEvent.change(lines, { target: { value: '9' } });
    expect(update).not.toHaveBeenCalled();
    fireEvent.blur(lines);
    expect(lines).toHaveValue(4);
    expect(update).toHaveBeenCalledWith({
      config: { body: { display: { caption: { lines: 4, maxChars: 40 } } } },
    });
  });

  it('previews with the current text, limits and size, and shows the bytes', async () => {
    const calls = stubBrain();
    render(<BodyTab detail={detail('pet')} update={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/sample text/i), { target: { value: 'Hello 世界' } });
    fireEvent.change(screen.getByLabelText(/^lines$/i), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText(/characters per line/i), { target: { value: '24' } });
    fireEvent.change(screen.getByLabelText(/screen size/i), { target: { value: '160x128' } });
    await userEvent.click(screen.getByRole('button', { name: /^preview$/i }));

    const call = calls.find((entry) => entry.url === '/api/screen/preview');
    expect(call?.init?.method).toBe('POST');
    expect(JSON.parse(String(call?.init?.body))).toEqual({
      text: 'Hello 世界', lines: 3, maxChars: 24, size: '160x128',
    });
    expect(call?.init?.headers).toMatchObject({ 'X-Bot-Reborn': '1' });

    const image = await screen.findByRole('img', { name: /caption preview/i });
    expect(image).toHaveAttribute('src', 'blob:caption-preview');
    expect(createObjectURL).toHaveBeenCalledOnce();
  });

  it('previews after StrictMode has run the effect twice', async () => {
    // StrictMode's setup → cleanup → setup must not leave `live.current` false,
    // or every preview returns silently and the button stays on "Previewing…".
    stubBrain();
    render(
      <StrictMode>
        <BodyTab detail={detail('pet')} update={vi.fn()} />
      </StrictMode>,
    );
    fireEvent.change(screen.getByLabelText(/sample text/i), { target: { value: 'Hello' } });
    await userEvent.click(screen.getByRole('button', { name: /^preview$/i }));
    expect(await screen.findByRole('img', { name: /caption preview/i }))
      .toHaveAttribute('src', 'blob:caption-preview');
    expect(screen.getByRole('button', { name: /^preview$/i })).toBeEnabled();
  });

  it('revokes the preview URL when the section goes away', async () => {
    stubBrain();
    const view = render(<BodyTab detail={detail('pet')} update={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/sample text/i), { target: { value: 'Hello' } });
    await userEvent.click(screen.getByRole('button', { name: /^preview$/i }));
    await screen.findByRole('img', { name: /caption preview/i });
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:caption-preview');
  });

  it('does not create a preview URL after unmount', async () => {
    // The bytes are still in flight when the page goes away: there is no owner
    // left to revoke a URL, so none may be created.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/screen/preview') {
        return { ok: true, blob: async () => { await gate; return new Blob(['jpeg']); } };
      }
      if (url === '/api/bodies' || url === '/api/modules') return { ok: true, json: async () => [] };
      return { ok: false, json: async () => ({}) };
    }));
    const view = render(<BodyTab detail={detail('pet')} update={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/sample text/i), { target: { value: 'Hello' } });
    await userEvent.click(screen.getByRole('button', { name: /^preview$/i }));
    view.unmount();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('clears the old image when a new preview fails', async () => {
    let previews = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/screen/preview') {
        previews += 1;
        return previews === 1
          ? { ok: true, blob: async () => new Blob(['jpeg']), json: async () => ({}) }
          : { ok: false, json: async () => ({ error: 'no screen attached' }) };
      }
      if (url === '/api/bodies' || url === '/api/modules') return { ok: true, json: async () => [] };
      return { ok: false, json: async () => ({}) };
    }));
    render(<BodyTab detail={detail('pet')} update={vi.fn()} />);
    const sample = screen.getByLabelText(/sample text/i);
    fireEvent.change(sample, { target: { value: 'Hello' } });
    await userEvent.click(screen.getByRole('button', { name: /^preview$/i }));
    expect(await screen.findByRole('img', { name: /caption preview/i })).toBeInTheDocument();

    fireEvent.change(sample, { target: { value: 'Again' } });
    const button = screen.getByRole('button', { name: /^preview$/i });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(/no screen attached/);
    expect(screen.queryByRole('img', { name: /caption preview/i })).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:caption-preview');
  });

  it('shows the built-in animation source as a read-only line', () => {
    // `pet` and `tarot` are renderers in this repository, not a directory the
    // body brought: the line names the source and nothing more.
    stubBrain();
    for (const id of ['pet', 'tarot'] as const) {
      const view = render(<BodyTab detail={detail(id)} update={vi.fn()} />);
      expectSource(id);
      expect(screen.queryByText(/frames\//i)).toBeNull();
      view.unmount();
    }
  });

  it('names a custom source and says where its frames live', () => {
    // Any other `anims` name is the body's own `frames/` directory, in the
    // pet format. The admin cannot read that directory, so one line says where
    // it is instead of pretending to show or edit it.
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'my-dog' };
    render(<BodyTab detail={d} update={vi.fn()} />);
    expectSource('my-dog');
    expect(screen.getByText(/frames\//i)).toHaveTextContent(/manifest\.json/i);
  });

  it('offers no control that uploads frames', () => {
    // The frames are files the body owns, not something this page writes: a
    // file picker here would be a button that cannot do what it says. The
    // section still has its one Preview button and nothing else.
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'my-dog' };
    render(<BodyTab detail={d} update={vi.fn()} />);
    const section = screen.getByRole('heading', { name: /^display$/i }).closest('section');
    if (!section) throw new Error('the display section is not there');
    expect(section.querySelector('input[type="file"]')).toBeNull();
    const buttons = within(section).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent(/^preview$/i);
  });

  it('shows no source line when the body names no animation', () => {
    // `display: null` is the removal sentinel, so the effective body has no
    // `anims` to name: an "Animation source: undefined" line would be worse
    // than no line.
    stubBrain();
    const d = detail('pet');
    d.config.body.display = null;
    render(<BodyTab detail={d} update={vi.fn()} />);
    expect(screen.queryByText(/^Animation source:$/)).toBeNull();
    expect(screen.getByRole('checkbox', { name: /caption/i })).toBeInTheDocument();
  });

  it('shows a hint and no controls on a body with no screen', () => {
    stubBrain();
    render(<BodyTab detail={detail('none')} update={vi.fn()} />);
    expect(screen.getByText(/has no screen/i)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /^preview$/i })).toBeNull();
    expect(screen.queryByLabelText(/sample text/i)).toBeNull();
  });
});
