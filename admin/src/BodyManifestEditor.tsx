// The bench's half of a body, made editable: the pins a command may touch and
// the example actions that tell the model when to use them. It writes a new
// body, never over one that exists — an installed module is the repository's
// copy of the truth, and an edit of it belongs under a new name.
//
// A template is a body too: with no manifest of its own, the save seeds the
// sections from the effective body the page resolved, so a copy of the pet
// carries the pet's abilities, actions and facts rather than a bare name.
//
// The save is the v2 manifest: `hardware` and `tools` sections, which is what
// `/api/bodies/save` normalizes and writes. A field this form does not edit —
// the constraints, the display, the behaviors, the note, or anything a later
// stage adds — travels back as it came in: a save is an edit, not a rewrite.
//
// Deliberately not a wiring editor: the ends of a bench wire are holes, not
// pins, so a pin change is a number in this table, not a drag on the canvas.
import { useState } from 'react';
import { labelOf } from '../../core/bodies.js';
import { t } from './i18n';
import type { BodyAction } from './types';

type Body = import('../../core/bodies.js').Body;
type Resource = { kind?: string, name: string, gpio?: number, direction?: string, safe?: number };

/** The fields a resolved body carries that are sections or page-only: they are
 * written by this form, or not at all, so they never reach the top level. */
const RESOLVED_ONLY = new Set([
  'id', 'label', 'parts',
  'capabilities', 'ways', 'channels', 'resources',
  'actions', 'commands', 'triggers',
  'preview', 'hidden', 'fixedTools', 'template',
]);

/** The manifest a save writes: the v2 sections plus what a person reads. The
 * rest of the file — behaviors, ending, adoptable, display, constraints, any key
 * a later stage adds — travels through as it came in. */
type Manifest = Record<string, any> & {
  id: string,
  label: { en: string, zh: string },
  parts: string[],
  hardware: Record<string, any> & { resources: Resource[] },
  tools: Record<string, any> & { commands: any[], examples: BodyAction[] },
  wiring?: any,
};

/** Everything the form does not edit, so a save keeps it. Used only when the
 * brain sent no manifest (an older brain, or a body registered by hand). */
function unedited(body: Body): Record<string, any> {
  const kept: Record<string, any> = {};
  for (const [key, value] of Object.entries(body)) {
    if (!RESOLVED_ONLY.has(key)) kept[key] = value;
  }
  return kept;
}

/** The manifest the page received, without the two fields that are resolved
 * rather than written. */
function carried(manifest: Record<string, any>): Record<string, any> {
  const base = structuredClone(manifest);
  delete base.template;
  delete base.fixedTools;
  return base;
}

/**
 * The catalogue part each need stands for. A template names its gear in the
 * shopping list's words; a manifest's `parts` are the simulator's ids, so the
 * two vocabularies meet here and nowhere else. `ftdi` and `phone` have no
 * bench part and are left out on purpose. One need is one part: this is a
 * summary of what the body needs, not the exact bill a recipe build seats.
 */
export const PART_OF: Record<string, string> = {
  board: 'esp32',
  mic: 'inmp441',
  amp: 'max98357a',
  screen: 'ssd1306',
  toy: 'toy',
  wand: 'mpu6050',
};

/**
 * The bill of materials a body names in its ways, as catalogue part ids. A
 * saved manifest needs a non-empty `parts` list, and a template has no manifest
 * of its own — its shopping list is the `needs` of its ways, with the optional
 * gear (the wand) offered rather than required. A need with no catalogue part
 * is skipped rather than written as a name the simulator cannot seat.
 */
function partsOf(body: Body): string[] {
  const needs = body.ways.flatMap((way) => way.needs ?? []);
  return [...new Set(needs
    .filter((need) => !need.optional)
    .filter((need) => Object.hasOwn(PART_OF, need.part))
    .map((need) => PART_OF[need.part]))];
}

/**
 * @param {{ body: Body, manifest?: Record<string, any>, resources: Resource[], commands: any[], actions: BodyAction[], wiring?: any, parts: string[], onSaved?: (id: string) => void | Promise<void> }} props
 */
export function BodyManifestEditor({ body, manifest, resources, commands, actions, wiring, parts, onSaved }: {
  body: Body,
  /** The normalized `body.json` this body came from, when the brain sends it. */
  manifest?: Record<string, any>,
  resources: Resource[],
  commands: any[],
  actions: BodyAction[],
  wiring?: any,
  parts: string[],
  /** Called with the saved id once the brain accepted the body; the page uses
   * it to register and follow the new body. */
  onSaved?: (id: string) => void | Promise<void>,
}) {
  const seed = body.template ?? body.id;
  const [id, setId] = useState('');
  const [pins, setPins] = useState<Resource[]>(() => structuredClone(resources));
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A body with no example action is a body the model has no tool for; the save
  // says so before the brain has to.
  const examples = actions.filter((action) => Array.isArray(action.run) && action.run.length > 0);
  // `parts` is the manifest's own list; a body with none (a template) names its
  // bill of materials in its ways. Both the save and the disabled reason read it.
  const catalogueParts = parts.length > 0 ? parts : partsOf(body);

  /** @param {number} index @param {number} gpio */
  const changePin = (index: number, gpio: number) => {
    setPins((rows) => rows.map((row, at) => (at === index ? { ...row, gpio } : row)));
  };

  /**
   * The wiring with this pin moved. A bench wire names `esp:GPIO<n>` on one end,
   * so a pin change that left the link alone would be a body the loader refuses
   * — the pin is declared and the wire points at the old one. Only a link that
   * names the old number moves; everything else is the person's to keep.
   */
  const wiringFor = () => {
    if (!wiring || !Array.isArray(wiring.links)) return wiring;
    /** @type {Map<number, number>} */
    const moved = new Map();
    resources.forEach((resource, index) => {
      const was = resource.gpio;
      const next = pins[index]?.gpio;
      if (typeof was === 'number' && typeof next === 'number' && was !== next) moved.set(was, next);
    });
    return {
      ...wiring,
      links: wiring.links.map((/** @type {any} */ link: any) => ({
        ...link,
        a: String(link.a).replace(/^esp:GPIO(\d+)$/, (whole: string, n: string) => (moved.has(Number(n)) ? `esp:GPIO${moved.get(Number(n))}` : whole)),
        b: String(link.b).replace(/^esp:GPIO(\d+)$/, (whole: string, n: string) => (moved.has(Number(n)) ? `esp:GPIO${moved.get(Number(n))}` : whole)),
      })),
    };
  };

  const save = async () => {
    setFailure(null);
    setSaved(null);
    if (id.trim() === '') { setFailure(t('manifestNeedsId')); return; }
    if (examples.length === 0) { setFailure(t('manifestNeedsExample')); return; }
    // The server refuses a manifest with no parts, so the page says it first.
    if (catalogueParts.length === 0) { setFailure(t('manifestNeedsParts')); return; }
    // Merge the edits into the manifest as it came in. With a manifest, a field
    // this form does not edit is not rebuilt from the resolved body: behaviors,
    // ending, adoptable, display and constraints belong to the file, and a
    // default the body resolution invented must not be written back as if
    // authored. Without one (a template, an older brain, or a body registered
    // by hand), the effective body is the only copy there is, so its sections
    // travel.
    const source = manifest ? carried(manifest) : {
      ...unedited(body),
      capabilities: body.capabilities,
      ways: body.ways,
      channels: body.channels,
      ...(body.triggers ? { triggers: body.triggers } : {}),
    };
    // A flat v1 file folds into the sections; a sectioned file keeps its own
    // keys untouched, so a capability or channel this form does not edit
    // survives either way.
    const hardware = {
      ...(source.hardware ?? {}),
      ...(source.hardware ? {} : {
        ...(source.capabilities !== undefined ? { capabilities: source.capabilities } : {}),
        ...(source.ways !== undefined ? { ways: source.ways } : {}),
        ...(source.channels !== undefined ? { channels: source.channels } : {}),
      }),
      resources: pins,
    };
    const tools = {
      ...(source.tools ?? {}),
      ...(source.tools ? {} : (source.triggers !== undefined ? { triggers: source.triggers } : {})),
      commands,
      examples,
    };
    const written: Manifest = {
      ...source,
      id: id.trim(),
      label: { en: labelOf(body, 'en'), zh: labelOf(body, 'zh') },
      parts: [...catalogueParts],
      hardware,
      tools,
      ...(wiring ? { wiring: wiringFor() } : {}),
    };
    // The flat v1 aliases are the server's to fold, and the two resolved fields
    // are not file fields at all: a save never writes what the brain owns.
    for (const key of ['capabilities', 'ways', 'channels', 'resources', 'examples', 'commands', 'triggers']) {
      delete written[key];
    }
    delete written.template;
    delete written.fixedTools;
    setBusy(true);
    try {
      const res = await fetch('/api/bodies/save', {
        method: 'POST',
        headers: { 'X-Bot-Reborn': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify(written),
      });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok || typeof answer?.error === 'string') {
        setFailure(typeof answer?.error === 'string' ? answer.error : t('manifestSaveFailed'));
        return;
      }
      setSaved(answer.id ?? written.id);
      // The body is on the brain; telling the page is its call to make. A
      // failure there — a list this page cannot re-read — must not turn the
      // save that did happen into "could not save".
      try {
        await onSaved?.(answer.id ?? written.id);
      } catch {
        // The save stands; the page reports its own follow-up.
      }
    } catch {
      setFailure(t('manifestSaveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="body-manifest">
      <summary>{t('manifestTitle').replace('{body}', seed)}</summary>
      <p className="hint">{t('manifestHint')}</p>
      <label>
        {t('manifestId')}
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder={`${seed}-mine`} />
      </label>
      {pins.map((pin, index) => (
        <div key={pin.name} className="manifest-pin">
          <span>{pin.name}</span>
          <label>
            {`${t('manifestGpio')} (${pin.name})`}
            <input
              type="number"
              min={0}
              max={48}
              value={pin.gpio ?? 0}
              onChange={(e) => changePin(index, Number(e.target.value))}
            />
          </label>
          <span className="hint">{pin.direction === 'output' ? t('manifestOutput') : t('manifestInput')}</span>
        </div>
      ))}
      <p className="hint">
        {examples.length === 0
          ? t('manifestNeedsExample')
          : catalogueParts.length === 0
            ? t('manifestNeedsParts')
            : t('manifestExamples').replace('{n}', String(examples.length))}
      </p>
      {failure && <p className="error">{failure}</p>}
      {saved && <p className="hint">{t('manifestSaved').replace('{id}', saved)}</p>}
      <button type="button" disabled={busy || examples.length === 0 || catalogueParts.length === 0} onClick={save}>
        {t('manifestSave')}
      </button>
    </details>
  );
}
