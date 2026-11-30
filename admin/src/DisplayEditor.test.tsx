// The Display section is the character's own caption override, not the body's
// manifest: these tests drive it through `BodyTab`, because what it writes and
// what it reads only make sense beside `resolveBody`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BodyTab } from './BodyTab';
import type { Detail, Patch } from './types';

const detail = (id: 'pet' | 'none' = 'pet'): Detail => ({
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
  it('turning the caption on writes the override and keeps the animation', async () => {
    stubBrain();
    const update = vi.fn();
    render(<BodyTab detail={detail('pet')} update={update} />);
    await userEvent.click(screen.getByRole('checkbox', { name: /caption/i }));
    expect(update).toHaveBeenCalledWith({
      config: { body: { display: { anims: 'pet', caption: { lines: 2, maxChars: 40 } } } },
    });
  });

  it('turning the caption off removes it and keeps the animation', async () => {
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'pet', caption: { lines: 3, maxChars: 60 } };
    const update = vi.fn();
    render(<BodyTab detail={d} update={update} />);
    await userEvent.click(screen.getByRole('checkbox', { name: /caption/i }));
    const display = (update.mock.calls[0][0] as Patch).config?.body?.display;
    expect(display?.anims).toBe('pet');
    expect(display?.caption).toBeUndefined();
  });

  it('changing a limit while the caption is on writes the new override', async () => {
    stubBrain();
    const d = detail('pet');
    d.config.body.display = { anims: 'pet', caption: { lines: 2, maxChars: 40 } };
    const update = vi.fn();
    render(<BodyTab detail={d} update={update} />);
    fireEvent.change(screen.getByLabelText(/^lines$/i), { target: { value: '3' } });
    expect(update).toHaveBeenCalledWith({
      config: { body: { display: { anims: 'pet', caption: { lines: 3, maxChars: 40 } } } },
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

  it('revokes the preview URL when the section goes away', async () => {
    stubBrain();
    const view = render(<BodyTab detail={detail('pet')} update={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/sample text/i), { target: { value: 'Hello' } });
    await userEvent.click(screen.getByRole('button', { name: /^preview$/i }));
    await screen.findByRole('img', { name: /caption preview/i });
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:caption-preview');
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
