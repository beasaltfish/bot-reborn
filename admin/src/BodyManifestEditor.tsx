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
// A removed row takes its wires with it: a link that named one of the row's
// pins would be one the loader refuses on the next load, so the form drops it
// here rather than leave the person with a body that cannot be saved.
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
import { driverNames } from '../../core/drivers/index.js';
import { manifestProblem, normalizeManifest } from '../../core/plugin-manifest.js';
import { profileById } from '../../sim/devices/profiles.js';
import { PARTS } from '../../sim/parts.js';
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
  // The pins a `device` resource owns; the form keeps such a row as it came in,
  // but the wires and the free-pin search must still see them.
  trig?: number,
  echo?: number,
  din?: number,
  sig?: number,
  ain1?: number,
  ain2?: number,
  pwma?: number,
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

/** Every pin field a resource can carry, in the loader's spelling. */
const PIN_FIELDS = ['gpio', 'sda', 'scl', 'trig', 'echo', 'din', 'sig', 'ain1', 'ain2', 'pwma'] as const;

/** A profile point (`GPIO12`) as the manifest's pin number. */
function pinNumber(point: unknown): number | undefined {
  const match = /^GPIO(\d+)$/.exec(String(point));
  return match ? Number(match[1]) : undefined;
}

/** A wire end (`esp:GPIO12`) as a pin number; other ends are not the board's. */
function wiredPin(point: unknown): number | undefined {
  const match = /^esp:GPIO(\d+)$/.exec(String(point));
  return match ? Number(match[1]) : undefined;
}

/** The board the bench seats. The catalogue has one profile; a manifest's pins
 * are numbers, the profile names them `GPIO<n>`. */
const BOARD = profileById('esp32-s3-bot-reborn');

/** The board's exposed pins, low to high. */
const BOARD_PINS = PARTS.esp32.pins
  .map((pin) => pinNumber(pin.name))
  .filter((pin): pin is number => pin !== undefined)
  .sort((a, b) => a - b);

/** The pins the profile keeps for itself: exposed board pins it does not offer
 * as a pwm — the strapping pins, the USB pair, GPIO45/46. Derived from
 * `sim/devices/profiles.js` rather than copied, so a board change cannot leave
 * a stale list here. */
const RESERVED_PINS = new Set(BOARD_PINS
  .filter((pin) => !(BOARD?.pwmPins ?? []).some((point) => pinNumber(point) === pin)));

/** The pins a new gpio or i2c row may take at all. */
const FREE_BOARD_PINS = BOARD_PINS.filter((pin) => !RESERVED_PINS.has(pin));

/** The profile's adc pins, low to high. `adcPins` is broad — it names the
 * strapping pin and the USB pair too — so the board's reserved set goes first:
 * a default on GPIO3 or GPIO19 is exactly what this search exists to avoid. */
const ADC_PINS = (BOARD?.adcPins ?? [])
  .map((point) => pinNumber(point))
  .filter((pin): pin is number => pin !== undefined && !RESERVED_PINS.has(pin))
  .sort((a, b) => a - b);

/** The profile's first i2c bus, as pin numbers, when the board declares one. */
const I2C_BUS = (() => {
  const bus = BOARD?.i2cBuses?.[0];
  const sda = pinNumber(bus?.sda);
  const scl = pinNumber(bus?.scl);
  return sda !== undefined && scl !== undefined ? { sda, scl } : undefined;
})();

/** Every pin a row owns: a gpio's or adc's `gpio`, an i2c's two bus lines, a
 * device's declared inputs. One set, because the free-pin search, the wire
 * drop and the reserved-pin rule all ask the same question. */
function pinsOf(resource: Resource): Set<number> {
  const pins = new Set<number>();
  for (const field of PIN_FIELDS) {
    const pin = resource[field];
    if (typeof pin === 'number') pins.add(pin);
  }
  return pins;
}

/** The lowest `count` pins from `pool` that no row has claimed. */
function takeFree(pool: number[], used: Set<number>, count: number): number[] {
  const free: number[] = [];
  for (const pin of pool) {
    if (used.has(pin)) continue;
    free.push(pin);
    if (free.length === count) break;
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

/** A fresh row of `kind`, on the board's free pins and under a free name: a
 * gpio takes the lowest free pin the profile does not reserve, an adc the
 * lowest free adc pin, and an i2c the profile's own bus when both lines are
 * free. An i2c address defaults to 0x48, a common device address. */
function newRow(rows: Row[], kind: Kind, uid: number): Row {
  const used = new Set<number>();
  for (const row of rows) for (const pin of pinsOf(row.resource)) used.add(pin);
  const name = freeName(rows, kind);
  const first = takeFree(FREE_BOARD_PINS, used, 1)[0];
  const adc = takeFree(ADC_PINS, used, 1)[0];
  const bus = I2C_BUS && !used.has(I2C_BUS.sda) && !used.has(I2C_BUS.scl)
    ? [I2C_BUS.sda, I2C_BUS.scl]
    : null;
  const [sda, scl] = bus ?? takeFree(FREE_BOARD_PINS, used, 2);
  const resource: Resource = kind === 'i2c'
    ? { kind, name, sda, scl, address: 0x48 }
    : kind === 'adc'
      ? { kind, name, gpio: adc ?? first ?? 0 }
      : { kind, name, gpio: first ?? 0, direction: 'input' };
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
  // The wires live here too: removing a row must drop the links that named its
  // pins, or the form saves a body the loader refuses. Seeded from the prop and
  // otherwise the file's own, untouched.
  const [links, setLinks] = useState<any[] | undefined>(
    () => (Array.isArray(wiring?.links) ? structuredClone(wiring.links) : undefined),
  );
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
   * Remove a row and the wires only it declared. A bench wire is the board pin
   * on one end; a link that names a pin nothing declares any more is exactly
   * what `wiringProblem` refuses, so the form must not leave one behind. A pin
   * another row still declares stays wired: two i2c devices share one bus, and
   * its two lines are the same board pins for both. Links whose ends are parts
   * (or `esp:GND`) name no pin of the row and stay.
   */
  const remove = (row: Row) => {
    const remaining = new Set<number>();
    for (const other of rows) {
      if (other.uid === row.uid) continue;
      for (const pin of pinsOf(other.resource)) remaining.add(pin);
    }
    const orphaned = new Set([...pinsOf(row.resource)].filter((pin) => !remaining.has(pin)));
    setRows((all) => all.filter((each) => each.uid !== row.uid));
    if (orphaned.size === 0) return;
    setLinks((all) => all?.filter((link) => ![wiredPin(link?.a), wiredPin(link?.b)]
      .some((pin) => pin !== undefined && orphaned.has(pin))));
  };

  /**
   * The wiring with this pin moved. A bench wire names `esp:GPIO<n>` on one end,
   * so a pin change that left the link alone would be a body the loader refuses
   * — the pin is declared and the wire points at the old one. Only a link that
   * names the old number moves; everything else is the person's to keep.
   *
   * Only a `gpio` row owns its wire: an i2c device shares its two bus lines with
   * every other device on the bus, and an adc input's line is not something this
   * table may guess at, so both are refused until the wire is moved by hand.
   */
  const wiringFor = () => {
    if (!links) return wiring;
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
      links: links.map((/** @type {any} */ link: any) => ({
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
                  <label>
                    {`${t('manifestDriver')} (${name})`}
                    <select
                      value={resource.driver ?? ''}
                      onChange={(e) => edit(uid, { driver: e.target.value === '' ? undefined : e.target.value })}
                    >
                      <option value="">{t('manifestDriverNone')}</option>
                      {driverNames().map((driver) => <option key={driver} value={driver}>{driver}</option>)}
                    </select>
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
                onClick={() => remove({ uid, resource })}
              >
                {t('manifestRemove')}
              </button>
            </div>
          );
        })}
      </div>
      {links && links.length > 0 && <p className="hint">{t('manifestRemoveHint')}</p>}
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
          onClick={() => {
            // Outside the updater: a StrictMode double render must not consume
            // two uids for one row.
            const uid = nextUid.current;
            nextUid.current += 1;
            setRows((all) => [...all, newRow(all, kind, uid)]);
          }}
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
