// Plugin bodies as `/api/bodies` sends them. One reading for the two places
// that need it: the Body tab draws a card per plugin, and the Basic tab resolves
// the character's body to know whether it can speak. Both register the same
// shapes with `core/bodies.js`, so `resolveBody` agrees with the brain.
import { TEMPLATES, registerPlugins } from '../../core/bodies.js';
import type { BodyAction } from './types';

type Body = import('../../core/bodies.js').Body;

/** A plugin body as the page registers it: the resolved body plus the manifest
 * the editor saves back. */
export type BenchBody = Body & { manifest?: Record<string, any> };

/** One plugin body as the brain lists it: enough to build the same body here,
 * so `resolveBody` and `bodyById` agree with the brain about a plugin id. The
 * card's abilities and ways come from the manifest's hardware section; a
 * manifest that declares none resolves as the voice-only template. The bench
 * half travels too, because the manifest editor saves it back. */
export interface PluginBody {
  id: string;
  label: { en: string; zh: string };
  capabilities: Body['capabilities'];
  ways: Body['ways'];
  channels: Body['channels'];
  commands: NonNullable<Body['commands']>;
  resources: NonNullable<Body['resources']>;
  parts: string[];
  examples: BodyAction[];
  wiring?: Body['wiring'];
  note?: Body['note'];
  /** The normalized `body.json` this plugin came from, when the brain sent it.
   * A save writes it back rather than a reconstruction of the resolved body. */
  manifest?: Record<string, any>;
}

/** The string entries of a list from the brain, and nothing else. */
const strings = (value: unknown): string[] => (
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
);

/** A label both languages carry, or null for a row that has neither. */
function text(value: unknown): { en: string; zh: string } | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as { en?: unknown; zh?: unknown };
  return typeof row.en === 'string' && typeof row.zh === 'string'
    ? { en: row.en, zh: row.zh }
    : null;
}

/** The bench wiring a row carries, or undefined for none. */
function wiringOf(value: unknown): Body['wiring'] | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const links = (value as { links?: unknown }).links;
  return Array.isArray(links) ? (value as Body['wiring']) : undefined;
}

/** The hardware section of a plugin's manifest, when it sent one. */
function hardwareOf(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const hardware = (value as { hardware?: unknown }).hardware;
  return hardware && typeof hardware === 'object' && !Array.isArray(hardware)
    ? hardware as Record<string, any>
    : {};
}

/** The channel each capability needs; `move` rides the motors, not a channel. */
const CHANNEL_OF: Record<string, string | undefined> = {
  hear: 'audio-in', speak: 'audio-out', show: 'screen',
};

/**
 * The channels a capability list implies, once each. The server normalizes a
 * manifest the same way; doing it again here is what keeps a `show` body
 * selectable when `/api/bodies` sent capabilities but no channels (the loader
 * strips defaults the file did not declare).
 * @returns {string[] | null} null when there is no list to derive from
 */
function channelsOf(capabilities: unknown): string[] | null {
  if (!Array.isArray(capabilities)) return null;
  return [...new Set(capabilities
    .map((capability) => CHANNEL_OF[String(capability)])
    .filter((channel): channel is string => channel !== undefined))];
}

/**
 * One entry, if it has what a body and a card need. The brain validates every
 * plugin at load, so this is only the page refusing to crash on a shape from an
 * older or newer brain — a refused entry is skipped, like a failed fetch.
 * @returns {PluginBody | null}
 */
function asPlugin(value: unknown): PluginBody | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || row.id === '') return null;
  const label = text(row.label);
  if (!label) return null;
  /** @param {unknown} entry */
  const named = (entry: unknown) => Boolean(entry)
    && typeof entry === 'object'
    && typeof (entry as { name?: unknown }).name === 'string';
  const { commands, resources } = row;
  if (!Array.isArray(commands) || !commands.every(named)) return null;
  if (!Array.isArray(resources) || !resources.every(named)) return null;
  const wiring = wiringOf(row.wiring);
  const note = text(row.note);
  const manifest = row.manifest && typeof row.manifest === 'object' && !Array.isArray(row.manifest)
    ? row.manifest as Record<string, any>
    : undefined;
  const hardware = hardwareOf(manifest);
  const capabilities = Array.isArray(hardware.capabilities)
    ? hardware.capabilities as Body['capabilities']
    : [...TEMPLATES.none.capabilities];
  return {
    id: row.id,
    label,
    capabilities,
    ways: Array.isArray(hardware.ways)
      ? structuredClone(hardware.ways) as Body['ways']
      : structuredClone(TEMPLATES.none.ways),
    channels: Array.isArray(hardware.channels)
      ? hardware.channels as Body['channels']
      : (channelsOf(capabilities) ?? [...TEMPLATES.none.channels]) as Body['channels'],
    commands: commands as PluginBody['commands'],
    resources: resources as PluginBody['resources'],
    parts: strings(row.parts),
    examples: Array.isArray(row.examples) && row.examples.every(named)
      ? row.examples as BodyAction[]
      : [],
    ...(wiring ? { wiring } : {}),
    ...(note ? { note: note as Body['note'] } : {}),
    ...(manifest ? { manifest } : {}),
  };
}

/**
 * The body the brain built from the manifest: the hardware the manifest
 * declares (or the voice-only template when it declares none) plus the plugin's
 * own id, label, commands, pins, examples and the bench's wiring and note.
 * `template` names the plugin itself, so `resolveBody` lands on this row rather
 * than on a template's.
 * @param {PluginBody} p @returns {Body}
 */
export function pluginBody(p: PluginBody): BenchBody {
  // The manifest's display is part of the body the brain resolved, and the
  // page needs it to show a server-enabled caption instead of an empty one.
  // It lives at the manifest's top level (normalizeManifest keeps it there).
  const display = p.manifest?.display;
  return {
    ...TEMPLATES.none,
    id: p.id,
    template: p.id,
    label: { ...p.label },
    capabilities: [...p.capabilities],
    ways: structuredClone(p.ways),
    channels: [...p.channels],
    commands: p.commands,
    resources: p.resources,
    parts: p.parts,
    actions: p.examples,
    ...(display !== undefined ? { display: structuredClone(display) } : {}),
    ...(p.wiring ? { wiring: structuredClone(p.wiring) } : {}),
    ...(p.note ? { note: { ...p.note } } : {}),
    ...(p.manifest ? { manifest: structuredClone(p.manifest) } : {}),
  };
}

/**
 * Parse a `/api/bodies` answer and register it, so `resolveBody` and
 * `bodyById` agree with the brain about a plugin id. Replacement, not a merge:
 * an empty answer must clear what a previous fetch registered, and the cards,
 * Basic's reply check and the actions box read the same registry.
 * @param {unknown} value @returns {PluginBody[] | null} null when not a list
 */
export function takeBodies(value: unknown): PluginBody[] | null {
  if (!Array.isArray(value)) return null;
  const entries = value.map(asPlugin).filter((p): p is PluginBody => p !== null);
  /** @type {Record<string, Body>} */
  const registry: Record<string, Body> = {};
  for (const p of entries) registry[p.id] = pluginBody(p);
  registerPlugins(registry);
  return entries;
}
