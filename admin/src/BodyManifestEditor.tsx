// The bench's half of a body, made editable: the resources a command may touch
// and the example actions that tell the model when to use them. It writes a new
// body, never over one that exists — an installed module is the repository's
// copy of the truth, and an edit of it belongs under a new name.
//
// A resource is typed, so a row is drawn by its `kind`: a gpio pin has a pin,
// a direction and (for an output) a safe level; an i2c device names both bus
// lines and an address; an adc input names a pin and, optionally, its
// attenuation. The shapes are the loader's (`core/plugin-manifest.js`), not
// invented here, so the page can refuse before the POST what the brain would
// refuse on the way in.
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
import { useRef, useState } from 'react';
import { labelOf } from '../../core/bodies.js';
import { manifestProblem, normalizeManifest } from '../../core/plugin-manifest.js';
import { t } from './i18n';
import type { BodyAction } from './types';

type Body = import('../../core/bodies.js').Body;
/** One row of the manifest's resource table, in the loader's own shape. */
type Resource = {
  kind?: string,
  name: string,
  gpio?: number,
  direction?: string,
  safe?: number,
  sda?: number,
  scl?: number,
  address?: number,
  speed?: number,
  atten?: string,
  driver?: string,
  part?: string,
};

/** A row and the identity it keeps while a person retypes its name: the pin
 * remap below pairs a row with the resource it came from, and a name is not a
 * safe key — it is exactly the field being edited. */
type Row = { uid: number, resource: Resource };

/** The kinds this form writes. `device` rows are the loader's too; they are
 * kept as they came in and not edited here. */
const KINDS = ['gpio', 'i2c', 'adc'] as const;
type Kind = typeof KINDS[number];

/** The gains an adc input may carry, in the loader's spelling. */
const ADC_ATTEN = ['0db', '2.5db', '6db', '11db'] as const;

/** The lowest pins no resource has claimed yet. A new row starts on free
 * hardware rather than refusing its own default. */
function freePins(rows: Row[], count: number): number[] {
  const used = new Set<number>();
  for (const { resource } of rows) {
    for (const pin of [resource.gpio, resource.sda, resource.scl]) {
      if (typeof pin === 'number') used.add(pin);
    }
  }
  const free: number[] = [];
  for (let pin = 0; pin <= 48 && free.length < count; pin++) {
    if (!used.has(pin)) free.push(pin);
  }
  return free;
}

/** A name no resource has yet (`gpio1`, `i2c2`, …): a new row cannot be
 * refused for the name it was born with. */
function freeName(rows: Row[], kind: Kind): string {
  const taken = new Set(rows.map(({ resource }) => resource.name));
  let n = 1;
  while (taken.has(`${kind}${n}`)) n += 1;
  return `${kind}${n}`;
}

/** A fresh row of `kind`, on free pins and under a free name. An i2c address
 * defaults to 0x48, a common device address, only because it is editable. */
function newRow(rows: Row[], kind: Kind, uid: number): Row {
  const [first, second] = freePins(rows, kind === 'i2c' ? 2 : 1);
  const name = freeName(rows, kind);
  const resource: Resource = kind === 'i2c'
    ? { kind, name, sda: first, scl: second, address: 0x48 }
    : kind === 'adc'
      ? { kind, name, gpio: first }
      : { kind, name, gpio: first, direction: 'input' };
  return { uid, resource };
}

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
  const [rows, setRows] = useState<Row[]>(() => resources.map((resource, uid) => ({ uid, resource: structuredClone(resource) })));
  // One counter for the life of the form: a row's identity never changes, so a
  // retyped name cannot make the pin remap follow the wrong row.
  const nextUid = useRef(rows.length);
  const [kind, setKind] = useState<Kind>('gpio');
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A body with no example action is a body the model has no tool for; the save
  // says so before the brain has to.
  const examples = actions.filter((action) => Array.isArray(action.run) && action.run.length > 0);
  // `parts` is the manifest's own list; a body with none (a template) names its
  // bill of materials in its ways. Both the save and the disabled reason read it.
  const catalogueParts = parts.length > 0 ? parts : partsOf(body);

  /** Edit the fields of one row; its identity and its kind stay put. */
  const edit = (uid: number, changes: Partial<Resource>) => {
    setRows((all) => all.map((row) => (row.uid === uid
      ? { uid, resource: { ...row.resource, ...changes } }
      : row)));
  };

  /**
   * The wiring with this pin moved. A bench wire names `esp:GPIO<n>` on one end,
   * so a pin change that left the link alone would be a body the loader refuses
   * — the pin is declared and the wire points at the old one. Only a link that
   * names the old number moves; everything else is the person's to keep.
   *
   * Only a `gpio` row owns its wire: an i2c device shares its two bus lines with
   * every other device on the bus, and an adc input's line is not something this
   * table may guess at, so both are noted under the rows as moved by hand.
   */
  const wiringFor = () => {
    if (!wiring || !Array.isArray(wiring.links)) return wiring;
    /** @type {Map<number, number>} */
    const moved = new Map();
    const before = new Map(resources.map((resource, uid) => [uid, resource]));
    for (const row of rows) {
      const was = before.get(row.uid);
      const next = row.resource;
      if (was?.kind !== 'gpio' || next.kind !== 'gpio') continue;
      if (typeof was.gpio === 'number' && typeof next.gpio === 'number' && was.gpio !== next.gpio) {
        moved.set(was.gpio, next.gpio);
      }
    }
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
      resources: rows.map(({ resource }) => resource),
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
    // The loader's own gate, run here so a refusal is a sentence before the
    // POST rather than an answer after it. The brain still reads the file this
    // page posts and has the final say; this only spares the round trip.
    const read = normalizeManifest(written);
    const refused = 'problem' in read ? read.problem : manifestProblem(read.manifest);
    if (refused) {
      setFailure(t('manifestRefused').replace('{why}', refused));
      return;
    }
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
      <div className="manifest-resources">
        {rows.map(({ uid, resource }) => {
          const name = resource.name;
          return (
            <div key={uid} className="manifest-resource">
              {/* The kind is a label, not a control: a row is created of one
                  kind and removed rather than bent into another, so a form
                  cannot silently drop a pin that a wire still names. */}
              <span className="manifest-kind">{resource.kind ?? '—'}</span>
              <label>
                {`${t('manifestName')} (${name})`}
                <input value={name} onChange={(e) => edit(uid, { name: e.target.value })} />
              </label>
              {resource.kind === 'gpio' && (
                <>
                  <label>
                    {`${t('manifestGpio')} (${name})`}
                    <input
                      type="number"
                      min={0}
                      max={48}
                      value={resource.gpio ?? 0}
                      onChange={(e) => edit(uid, { gpio: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    {`${t('manifestDirection')} (${name})`}
                    <select
                      value={resource.direction === 'output' ? 'output' : 'input'}
                      onChange={(e) => edit(uid, e.target.value === 'output'
                        ? { direction: 'output', safe: typeof resource.safe === 'number' ? resource.safe : 0 }
                        : { direction: 'input', safe: undefined })}
                    >
                      <option value="input">{t('manifestInput')}</option>
                      <option value="output">{t('manifestOutput')}</option>
                    </select>
                  </label>
                  {resource.direction === 'output' && (
                    <label>
                      {`${t('manifestSafe')} (${name})`}
                      <select
                        value={resource.safe === 1 ? 1 : 0}
                        onChange={(e) => edit(uid, { safe: Number(e.target.value) })}
                      >
                        <option value={0}>0</option>
                        <option value={1}>1</option>
                      </select>
                    </label>
                  )}
                </>
              )}
              {resource.kind === 'i2c' && (
                <>
                  <label>
                    {`${t('manifestSda')} (${name})`}
                    <input
                      type="number"
                      min={0}
                      max={48}
                      value={resource.sda ?? 0}
                      onChange={(e) => edit(uid, { sda: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    {`${t('manifestScl')} (${name})`}
                    <input
                      type="number"
                      min={0}
                      max={48}
                      value={resource.scl ?? 0}
                      onChange={(e) => edit(uid, { scl: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    {`${t('manifestAddress')} (${name})`}
                    <input
                      type="number"
                      min={0}
                      max={127}
                      value={resource.address ?? 0}
                      onChange={(e) => edit(uid, { address: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    {`${t('manifestSpeed')} (${name})`}
                    <input
                      type="number"
                      min={1}
                      placeholder={t('manifestOptional')}
                      value={resource.speed ?? ''}
                      onChange={(e) => edit(uid, { speed: Number(e.target.value) || undefined })}
                    />
                  </label>
                </>
              )}
              {resource.kind === 'adc' && (
                <>
                  <label>
                    {`${t('manifestGpio')} (${name})`}
                    <input
                      type="number"
                      min={0}
                      max={48}
                      value={resource.gpio ?? 0}
                      onChange={(e) => edit(uid, { gpio: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    {`${t('manifestAtten')} (${name})`}
                    <select
                      value={resource.atten ?? ''}
                      onChange={(e) => edit(uid, { atten: e.target.value === '' ? undefined : e.target.value })}
                    >
                      <option value="">{t('manifestAttenDefault')}</option>
                      {ADC_ATTEN.map((atten) => <option key={atten} value={atten}>{atten}</option>)}
                    </select>
                  </label>
                </>
              )}
              {/* A device row is the loader's, not this form's: it is kept as it
                  came in, so saving a body that carries one writes nothing away. */}
              {resource.kind === 'device' && <span className="hint">{t('manifestDeviceKept')}</span>}
              <button
                type="button"
                className="secondary"
                aria-label={`${t('manifestRemove')} (${name})`}
                onClick={() => setRows((all) => all.filter((row) => row.uid !== uid))}
              >
                {t('manifestRemove')}
              </button>
            </div>
          );
        })}
      </div>
      <div className="manifest-add">
        <label>
          {t('manifestNewKind')}
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {KINDS.map((each) => <option key={each} value={each}>{each}</option>)}
          </select>
        </label>
        <button
          type="button"
          className="secondary"
          onClick={() => setRows((all) => [...all, newRow(all, kind, nextUid.current++)])}
        >
          {t('manifestAddResource')}
        </button>
      </div>
      <p className="hint">{t('manifestResourceHint')}</p>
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
