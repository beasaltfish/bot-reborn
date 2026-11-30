import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { TEMPLATES, registerPlugins } from '../../core/bodies.js';
import { BasicTab } from './BasicTab';
import { takeBodies } from './pluginBodies';
import type { Detail } from './types';

const detail = (): Detail => ({
  id: 'A', name: 'A', token: 'ab'.repeat(16), config: {
    stt: { baseURL: '', apiKey: '', model: '', prompt: '' },
    llm: { baseURL: '', apiKey: '', model: '' },
    tts: { baseURL: '', apiKey: '', model: '', voice: '' },
    reflex: { baseURL: '', apiKey: '', model: '', enabled: true, threshold: 0.8, state: '', question: null },
    lang: 'en', replyLang: null, bargeIn: true, wakeWord: false,
    body: { id: 'toy' }, persona: '',
  }, endpoints: [], savedReflexes: [], online: false,
});

afterEach(() => {
  // The plugin registry is process-wide; a body registered for one test must
  // not leak into the next.
  registerPlugins({});
});

const renderTab = (advanced?: ReactNode) =>
  render(<BasicTab detail={detail()} update={vi.fn()} onToken={vi.fn()} advanced={advanced} />);

describe('BasicTab', () => {
  it('puts what it is given under Advanced, closed', () => {
    const { container } = renderTab(<p>body cards</p>);
    const section = container.querySelector('details.advanced');
    expect(section).not.toBeNull();
    expect(section).not.toHaveAttribute('open');
    expect(screen.getByText('Advanced')).toBeInTheDocument();
    expect(screen.getByText('body cards')).toBeInTheDocument();
  });

  it('has no Advanced section when it is given none', () => {
    renderTab();
    expect(screen.queryByText('Advanced')).toBeNull();
  });

  it('still pairs the phone and edits the basics', () => {
    renderTab();
    expect(screen.getByLabelText('Name')).toHaveValue('A');
    expect(screen.getByRole('button', { name: 'New pairing code' })).toBeInTheDocument();
  });

  it('edits the reply mode and says what each one means', () => {
    const update = vi.fn();
    render(<BasicTab detail={detail()} update={update} onToken={vi.fn()} />);
    const select = screen.getByLabelText('Reply');
    expect(select).toHaveValue('tts');
    expect(screen.getByRole('option', { name: /spoken aloud/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /sounds only/i })).toBeInTheDocument();
    expect(screen.getByText(/reads the answer out/i)).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'clips' } });
    expect(update).toHaveBeenCalledWith({ config: { reply: 'clips' } });
  });

  it('shows the body preset reply until the character picks one', () => {
    const d = detail();
    d.config.body = { id: 'pet' };
    render(<BasicTab detail={d} update={vi.fn()} onToken={vi.fn()} />);
    expect(screen.getByLabelText('Reply')).toHaveValue('clips');
  });

  it('shows the reply the character stored', () => {
    const d = detail();
    d.config.body = { id: 'pet' };
    d.config.reply = 'tts';
    render(<BasicTab detail={d} update={vi.fn()} onToken={vi.fn()} />);
    expect(screen.getByLabelText('Reply')).toHaveValue('tts');
  });

  it('reads a plugin manifest\'s abilities, so a hear-only body cannot pick tts', () => {
    // The body the page registers comes from `/api/bodies`, not from a test
    // fixture: the manifest's hardware section is what Basic must see.
    takeBodies([{
      id: 'hear-only',
      label: { en: 'Hear only', zh: '只听得见' },
      commands: [],
      resources: [],
      manifest: {
        id: 'hear-only',
        hardware: {
          capabilities: ['hear'],
          ways: [{ source: 'board', needs: [{ part: 'board' }, { part: 'mic' }] }],
          channels: ['audio-in'],
        },
      },
    }]);
    const d = detail();
    d.config.body = { id: 'hear-only', template: 'hear-only' };
    d.config.reply = 'tts';
    render(<BasicTab detail={d} update={vi.fn()} onToken={vi.fn()} />);
    expect(screen.getByLabelText('Reply')).toHaveValue('clips');
    expect(screen.getByRole('option', { name: /spoken aloud/i })).toBeDisabled();
    expect(screen.getByText(/cannot speak/i)).toBeInTheDocument();
  });

  it('can return to the body\'s preset reply', () => {
    const update = vi.fn();
    const d = detail();
    d.config.body = { id: 'pet' };
    d.config.reply = 'tts';
    render(<BasicTab detail={d} update={update} onToken={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Reply'), { target: { value: 'inherit' } });
    expect(update).toHaveBeenCalledWith({ config: { reply: null } });
  });

  it('shows clips and disables the spoken option for a body that cannot speak', () => {
    // A registered plugin without `speak`: the resolved body is the truth the
    // brain uses, not the template name.
    registerPlugins({
      silent: {
        ...structuredClone(TEMPLATES.none),
        id: 'silent',
        capabilities: ['hear'],
        label: { en: 'Silent', zh: '无声' },
      },
    });
    const d = detail();
    d.config.body = { id: 'silent', template: 'silent' };
    d.config.reply = 'tts';
    render(<BasicTab detail={d} update={vi.fn()} onToken={vi.fn()} />);
    expect(screen.getByLabelText('Reply')).toHaveValue('clips');
    expect(screen.getByRole('option', { name: /spoken aloud/i })).toBeDisabled();
    expect(screen.getByText(/cannot speak/i)).toBeInTheDocument();
  });
});
