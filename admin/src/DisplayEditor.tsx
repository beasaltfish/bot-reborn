// The caption a screen body draws under its animation: a character's own
// override, not the body's manifest. Two limits, lines and characters per
// line, are the whole shape `core/bodies.js` resolves and the caption layer
// reads; the sample text and size exist only to draw a preview before the body
// is online, and are never written to the character.
//
// Off is `caption: null`, the removal sentinel: a PATCH merges, so an absent
// key would leave the old caption object on disk, and `display: null` would
// remove the template's animation too. The override names only the caption:
// `resolveBody` merges it over the template's display, so changing template
// later carries the caption but follows the new anims.
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';
import type { BodyDisplay, Patch } from './types';

const SIZES = ['320x240', '240x240', '160x128'] as const;
type Size = (typeof SIZES)[number];

/** The limits the preview route accepts, rounded to the nearest whole number. */
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value)));

export function DisplayEditor({ display, hasScreen, update }: {
  display?: BodyDisplay;
  /** A body without a screen channel has nowhere to put a caption. */
  hasScreen: boolean;
  update(p: Patch): void;
}) {
  const seed = display?.caption;
  const [on, setOn] = useState(seed != null);
  const [lines, setLines] = useState(seed?.lines ?? 2);
  const [maxChars, setMaxChars] = useState(seed?.maxChars ?? 40);
  // Number inputs keep what was typed, not a clamped copy of it: typing "24"
  // over "40" produced "2" → clamp 10 → "104" before this, so the person could
  // never reach the value they meant. A draft commits when it is valid, and a
  // blur clamps whatever is left.
  const [linesDraft, setLinesDraft] = useState(String(seed?.lines ?? 2));
  const [maxCharsDraft, setMaxCharsDraft] = useState(String(seed?.maxChars ?? 40));
  // Preview-only state: a sample sentence, the frame it is drawn on, and the
  // object URL of the last answer.
  const [sample, setSample] = useState('');
  const [size, setSize] = useState<Size>('320x240');
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const objectUrl = useRef<string | null>(null);
  /** False after unmount: an in-flight preview must not create a URL nobody
   * can revoke. */
  const live = useRef(true);

  const clearPreview = () => {
    if (objectUrl.current) {
      URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = null;
    }
    setPreview(null);
  };

  useEffect(() => {
    // StrictMode runs setup → cleanup → setup on mount. Reset the flag in the
    // body, not only in the cleanup, or the second setup inherits `false` and
    // every preview silently returns after its fetch.
    live.current = true;
    return () => {
      live.current = false;
      if (objectUrl.current) {
        URL.revokeObjectURL(objectUrl.current);
        objectUrl.current = null;
      }
    };
  }, []);

  /** Write the override. It names only the caption: the template supplies
   * `anims`, so a later template switch follows the new animation. */
  const write = (next: { on: boolean; lines: number; maxChars: number }) => {
    update({
      config: {
        body: {
          display: next.on
            ? { caption: { lines: next.lines, maxChars: next.maxChars } }
            : { caption: null },
        },
      },
    });
  };

  const toggle = (checked: boolean) => {
    setOn(checked);
    write({ on: checked, lines, maxChars });
  };

  const changeLines = (raw: string) => {
    setLinesDraft(raw);
    const value = Number(raw);
    // Out of range is not committed yet: the next keystroke may make it valid.
    if (raw.trim() === '' || !Number.isInteger(value) || value < 1 || value > 4) return;
    setLines(value);
    if (on) write({ on, lines: value, maxChars });
  };

  const commitLines = () => {
    const value = Number(linesDraft);
    const next = Number.isFinite(value) ? clamp(value, 1, 4) : lines;
    setLinesDraft(String(next));
    if (next === lines) return;
    setLines(next);
    if (on) write({ on, lines: next, maxChars });
  };

  const changeMaxChars = (raw: string) => {
    setMaxCharsDraft(raw);
    const value = Number(raw);
    if (raw.trim() === '' || !Number.isInteger(value) || value < 10 || value > 200) return;
    setMaxChars(value);
    if (on) write({ on, lines, maxChars: value });
  };

  const commitMaxChars = () => {
    const value = Number(maxCharsDraft);
    const next = Number.isFinite(value) ? clamp(value, 10, 200) : maxChars;
    setMaxCharsDraft(String(next));
    if (next === maxChars) return;
    setMaxChars(next);
    if (on) write({ on, lines, maxChars: next });
  };

  const runPreview = async () => {
    const text = sample.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/screen/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Bot-Reborn': '1' },
        body: JSON.stringify({ text: sample, lines, maxChars, size }),
      });
      if (!live.current) return;
      if (!res.ok) {
        const answer = await res.json().catch(() => ({})) as { error?: unknown };
        if (!live.current) return;
        // A failed preview is not the old frame: clear it rather than let a
        // stale image stand in for what was asked.
        clearPreview();
        setError(typeof answer.error === 'string' ? answer.error : t('displayPreviewFailed'));
        return;
      }
      const blob = await res.blob();
      // Unmounted while the bytes were in flight: there is no owner left to
      // revoke a URL, so do not create one.
      if (!live.current) return;
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = URL.createObjectURL(blob);
      setPreview(objectUrl.current);
    } catch {
      if (live.current) {
        clearPreview();
        setError(t('displayPreviewFailed'));
      }
    } finally {
      if (live.current) setBusy(false);
    }
  };

  if (!hasScreen) {
    return (
      <section className="display-editor">
        <h3>{t('displayTitle')}</h3>
        <p className="hint">{t('displayNeedsScreen')}</p>
      </section>
    );
  }

  // The effective source, read-only: `pet` and `tarot` are renderers in this
  // repository; any other name is the body's own `frames/` directory. The page
  // cannot read that directory, and the frames are files the body owns, so a
  // source line and where to put them is all this section can honestly offer.
  const source = display?.anims;
  const custom = typeof source === 'string' && source !== '' && source !== 'pet' && source !== 'tarot';

  return (
    <section className="display-editor">
      <h3>{t('displayTitle')}</h3>
      {typeof source === 'string' && source !== '' && (
        <p className="hint">
          {t('displaySource')}: <code>{source}</code>
        </p>
      )}
      {custom && <p className="hint">{t('displayFramesHint')}</p>}
      <p className="hint">{t('displayHint')}</p>
      <label className="display-toggle">
        <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
        {t('displayCaption')}
      </label>
      <div className="display-row">
        <label>
          {t('displayLines')}
          <input
            type="number" min={1} max={4} value={linesDraft}
            onChange={(e) => changeLines(e.target.value)} onBlur={commitLines}
          />
        </label>
        <label>
          {t('displayMaxChars')}
          <input
            type="number" min={10} max={200} value={maxCharsDraft}
            onChange={(e) => changeMaxChars(e.target.value)} onBlur={commitMaxChars}
          />
        </label>
        <label>
          {t('displaySize')}
          <select value={size} onChange={(e) => setSize(e.target.value as Size)}>
            {SIZES.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
      </div>
      <label>
        {t('displaySample')}
        <textarea
          value={sample}
          placeholder={t('displaySamplePlaceholder')}
          onChange={(e) => setSample(e.target.value)}
        />
      </label>
      <div className="display-row">
        <button type="button" disabled={sample.trim() === '' || busy} onClick={runPreview}>
          {busy ? t('displayPreviewing') : t('displayPreview')}
        </button>
      </div>
      {error !== null && <p className="error" role="alert">{error}</p>}
      {preview !== null && <img src={preview} alt={t('displayPreviewAlt')} />}
    </section>
  );
}
