// The rules a plugin manifest is held to, in one place. Two loaders read this
// data — `server/plugin-bodies.js` for a plugin somebody dropped in, and
// `core/module-manifest.js` for a module the repository ships — and a second,
// looser reading in either would let a body install and then fail to run.
//
// Everything here takes data just read from disk, before its shape can be
// trusted, and answers with a phrase or null. Nothing throws.

import { commandProblem } from './io-program.js';
import { driverNames } from './drivers/index.js';
import { behaviorsProblem } from './behaviors.js';
import { TEMPLATES, bodyProblem, toolsProblem, triggersProblem } from './bodies.js';

/** A plugin id names a directory and reaches `config.body.template`. */
export const ID = /^[a-z][a-z0-9_-]*$/;

/** The one wiring end this checker reads: the board's own pin. */
const ESP_PIN = /^esp:GPIO(\d+)$/;

/** A command name is how an action calls it: no spaces, no caps. */
const COMMAND_NAME = /^[a-z][a-z0-9_]*$/;

/** The two directions a gpio pin may have. */
const DIRECTIONS = new Set(['input', 'output']);

/** Names an object/table cannot safely carry: the simulator refuses them too. */
const RESERVED_RESOURCE_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

/** The gains an adc input may be configured to. */
const ADC_ATTEN = new Set(['0db', '2.5db', '6db', '11db']);

/** A wire resource name must fit the bridge's `char name[24]` buffer: 23
 * UTF-8 bytes and the NUL. The firmware refuses a longer name, so the loader
 * does too — a plugin must not install and then fail at `configure`. A
 * `device` resource is local to the brain and never sent, so its name is not
 * held to this buffer. */
const RESOURCE_NAME_MAX = 23;
const utf8 = new TextEncoder();

/** The bridge's table capacity (bridge_config.h): 16 gpio/adc pins in all,
 * 8 i2c devices and 8 adc inputs. A manifest that exceeds either would install
 * and then make the bridge refuse the whole table at pairing. */
const RESOURCE_PINS_MAX = 16;
const RESOURCE_I2C_MAX = 8;
const RESOURCE_ADC_MAX = 8;

/** Device drivers the runtime can answer today. A new driver is data here. */
export const DEVICE_DRIVERS = /** @type {const} */ (['bme280', 'hc-sr04', 'tb6612fng', 'ws2812', 'sonar-servo', 'bme280-display']);

/** @param {unknown} value @returns {value is Record<string, any>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @returns {boolean} */
function isText(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The resource table is the plugin's whole permission slip: a command may only
 * name a resource declared here. Three kinds are runnable: a `gpio` pin, an
 * `i2c` device on a bus, and an `adc` input. An `i2c` resource names its bus
 * pins and address, so a command can only reach the device the author declared.
 * @param {unknown} resources
 * @returns {string | null}
 */
export function resourcesProblem(resources) {
  if (!Array.isArray(resources)) return 'resources must be an array';
  /** @type {Set<string>} */
  const names = new Set();
  /** One speed per (sda, scl) pair: two devices on one bus share its clock. */
  /** @type {Map<string, number | undefined>} */
  const busSpeeds = new Map();
  /** One device per (sda, scl, address): duplicate endpoints are a bus fault. */
  /** @type {Set<string>} */
  const endpoints = new Set();
  /** The pins the bridge also checks: gpio/adc own one, i2c shares only a
   * (sda, scl) pair. `device` resources stay local to the brain and are not
   * part of this claim map. */
  /** @type {Map<number, { name: string, pair: string | null }>} */
  const pins = new Map();
  let pinCount = 0;
  let i2cCount = 0;
  let adcCount = 0;
  /**
   * @param {number} pin
   * @param {string} name
   * @param {string | null} pair
   * @returns {string | null}
   */
  const claim = (pin, name, pair) => {
    const owner = pins.get(pin);
    // A gpio/adc pin (pair null) is owned once; an i2c line may be shared,
    // but only by the same (sda, scl) pair.
    if (owner && (pair === null || owner.pair !== pair)) {
      return `"${name}" shares gpio ${pin} with "${owner.name}"`;
    }
    if (!owner) pins.set(pin, { name, pair });
    return null;
  };
  for (const resource of resources) {
    if (!isObject(resource)) return 'resources must be a list of resources';
    if (!isText(resource.name)) return 'a resource has no name';
    if (RESERVED_RESOURCE_NAMES.has(resource.name)) {
      return `resource name "${resource.name}" is reserved`;
    }
    if (names.has(resource.name)) return `two resources are called ${resource.name}`;
    names.add(resource.name);
    if (resource.kind === 'device') {
      if (!isText(resource.driver) || !DEVICE_DRIVERS.includes(resource.driver)) {
        return `device "${resource.name}" has no known driver`;
      }
      if (resource.part !== undefined && !isText(resource.part)) {
        return `device "${resource.name}" part must be a name`;
      }
      if (resource.driver === 'bme280') {
        for (const key of /** @type {const} */ (['sda', 'scl'])) {
          const pin = resource[key];
          if (!Number.isInteger(pin) || pin < 0 || pin > 48) {
            return `device "${resource.name}" needs an ${key} gpio number`;
          }
        }
        if (!Number.isInteger(resource.address) || resource.address < 0 || resource.address > 127) {
          return `device "${resource.name}" needs an i2c address`;
        }
      } else if (resource.driver === 'hc-sr04') {
        for (const key of /** @type {const} */ (['trig', 'echo'])) {
          const pin = resource[key];
          if (!Number.isInteger(pin) || pin < 0 || pin > 48) {
            return `device "${resource.name}" needs a ${key} gpio number`;
          }
        }
      } else if (resource.driver === 'tb6612fng') {
        for (const key of /** @type {const} */ (['ain1', 'ain2', 'pwma'])) {
          const pin = resource[key];
          if (!Number.isInteger(pin) || pin < 0 || pin > 48) {
            return `device "${resource.name}" needs a ${key} gpio number`;
          }
        }
      } else if (resource.driver === 'ws2812') {
        if (!Number.isInteger(resource.din) || resource.din < 0 || resource.din > 48) {
          return `device "${resource.name}" needs a din gpio number`;
        }
      } else if (resource.driver === 'sonar-servo') {
        for (const key of /** @type {const} */ (['trig', 'echo', 'sig'])) {
          const pin = resource[key];
          if (!Number.isInteger(pin) || pin < 0 || pin > 48) {
            return `device "${resource.name}" needs a ${key} gpio number`;
          }
        }
      } else if (resource.driver === 'bme280-display') {
        for (const key of /** @type {const} */ (['sda', 'scl'])) {
          const pin = resource[key];
          if (!Number.isInteger(pin) || pin < 0 || pin > 48) {
            return `device "${resource.name}" needs an ${key} gpio number`;
          }
        }
        if (!Number.isInteger(resource.address) || resource.address < 0 || resource.address > 127) {
          return `device "${resource.name}" needs an i2c address`;
        }
      }
      continue;
    }
    // The bridge copies a wire resource's name into a 24-byte buffer. A
    // `device` stayed above: it is not sent in `configure`, so this limit is
    // the bridge's, not the manifest's.
    if (utf8.encode(resource.name).length > RESOURCE_NAME_MAX) {
      return 'a resource name is at most 23 bytes';
    }
    if (resource.kind === 'i2c') {
      if (i2cCount >= RESOURCE_I2C_MAX) return 'the table has too many i2c devices';
      for (const key of /** @type {const} */ (['sda', 'scl'])) {
        const pin = resource[key];
        if (!Number.isInteger(pin) || pin < 0 || pin > 48) {
          return `i2c "${resource.name}" needs an ${key} gpio number`;
        }
      }
      if (resource.sda === resource.scl) {
        return `i2c "${resource.name}" needs different sda and scl`;
      }
      if (!Number.isInteger(resource.address) || resource.address < 0 || resource.address > 127) {
        return `i2c "${resource.name}" needs an address 0..127`;
      }
      if (resource.speed !== undefined && (!Number.isInteger(resource.speed) || resource.speed <= 0)) {
        return `i2c "${resource.name}" speed must be a positive whole number`;
      }
      const bus = `${resource.sda}:${resource.scl}`;
      if (busSpeeds.has(bus) && busSpeeds.get(bus) !== resource.speed) {
        return `i2c resources on sda ${resource.sda}, scl ${resource.scl} must share one speed`;
      }
      busSpeeds.set(bus, resource.speed);
      const endpoint = `${bus}:${resource.address}`;
      if (endpoints.has(endpoint)) {
        return `two i2c resources use sda ${resource.sda}, scl ${resource.scl} at address ${resource.address}`;
      }
      endpoints.add(endpoint);
      // The pins are the bridge's too: an i2c line may only be shared by one
      // (sda, scl) pair, and never with a gpio or adc pin.
      const pair = `${resource.sda}:${resource.scl}`;
      const shared = claim(resource.sda, resource.name, pair)
        ?? claim(resource.scl, resource.name, pair);
      if (shared) return shared;
      // The name must be a decoder this brain actually has: a typo used to
      // load and then read bytes nobody could interpret. No driver at all is
      // allowed — the program then returns its raw bytes.
      if (resource.driver !== undefined) {
        if (!isText(resource.driver)) {
          return `i2c "${resource.name}" driver must be a name`;
        }
        if (!driverNames().includes(resource.driver)) {
          return `i2c "${resource.name}" driver "${resource.driver}" is not one this brain knows`;
        }
      }
      i2cCount++;
      continue;
    }
    if (resource.kind === 'adc') {
      if (adcCount >= RESOURCE_ADC_MAX) return 'the table has too many adc inputs';
      if (pinCount >= RESOURCE_PINS_MAX) return 'the table has too many pins';
      if (!Number.isInteger(resource.gpio) || resource.gpio < 0 || resource.gpio > 48) {
        return `adc "${resource.name}" needs a gpio number`;
      }
      if (resource.atten !== undefined && !ADC_ATTEN.has(resource.atten)) {
        return `adc "${resource.name}" atten must be one of ${[...ADC_ATTEN].join(', ')}`;
      }
      const shared = claim(resource.gpio, resource.name, null);
      if (shared) return shared;
      pinCount++;
      adcCount++;
      continue;
    }
    if (resource.kind !== 'gpio') {
      return `resource "${resource.name}" is not a gpio pin, an i2c device or an adc input`;
    }
    if (pinCount >= RESOURCE_PINS_MAX) return 'the table has too many pins';
    if (!Number.isInteger(resource.gpio)) return `resource "${resource.name}" has no gpio number`;
    if (resource.gpio < 0 || resource.gpio > 48) return 'a gpio number must be 0..48';
    if (!DIRECTIONS.has(resource.direction)) {
      return `resource "${resource.name}" is not an input or an output`;
    }
    if (resource.direction === 'output' && !Number.isFinite(resource.safe)) {
      return `output "${resource.name}" has no safe value`;
    }
    // The value the pin returns to on disconnect is a level, not a number near
    // one: the bridge can only restore 0 or 1, so anything else is refused here
    // rather than by the command that happens to name this pin.
    if (resource.direction === 'output' && resource.safe !== 0 && resource.safe !== 1) {
      return `output "${resource.name}" needs a safe of 0 or 1`;
    }
    const shared = claim(resource.gpio, resource.name, null);
    if (shared) return shared;
    pinCount++;
  }
  return null;
}

/**
 * Every command is checked against the table above by `commandProblem`, so the
 * loader and the runtime agree on what "the pin is declared" means. The name is
 * the loader's own business: it is what an action will call the command by.
 * @param {unknown} commands
 * @param {unknown} resources
 * @returns {string | null}
 */
export function commandsProblem(commands, resources) {
  if (!Array.isArray(commands)) return 'commands must be an array';
  /** @type {Set<string>} */
  const names = new Set();
  for (const command of commands) {
    if (!isObject(command)) return 'commands must be a list of commands';
    if (!isText(command.name) || !COMMAND_NAME.test(command.name)) {
      return `command "${String(command.name)}" is not a command name`;
    }
    if (names.has(command.name)) return `two commands are called ${command.name}`;
    names.add(command.name);
    const problem = commandProblem(/** @type {any} */ (command), /** @type {any} */ (resources));
    if (problem) return `command ${command.name}: ${problem}`;
  }
  return null;
}

/**
 * Every `esp:GPIO<n>` a link names has to be a pin the manifest declared: a
 * gpio resource's `gpio`, an adc resource's `gpio`, an i2c resource's `sda` or
 * `scl`, or one of a device resource's pins. The other end of a link is a part
 * pin, and resolving it is the simulator's work; a `esp:GND` or `esp:3V3` names
 * no permission and is left alone.
 *
 * It lives here, not in `core/module-manifest.js`, because a plugin a person
 * saved and a module the repository ships are held to the same rule.
 * @param {unknown} wiring
 * @param {unknown} resources
 * @returns {string | null}
 */
export function wiringProblem(wiring, resources) {
  if (wiring === undefined) return null;
  if (!isObject(wiring)) return 'wiring must be an object';
  if (!Array.isArray(wiring.links)) return 'wiring.links must be a list of links';

  /** @type {Set<number>} */
  const declared = new Set();
  for (const resource of Array.isArray(resources) ? resources : []) {
    if (!isObject(resource)) continue;
    if (resource.kind === 'gpio' && Number.isInteger(resource.gpio)) declared.add(resource.gpio);
    if (resource.kind === 'adc' && Number.isInteger(resource.gpio)) declared.add(resource.gpio);
    if (resource.kind === 'i2c') {
      for (const key of /** @type {const} */ (['sda', 'scl'])) {
        if (Number.isInteger(resource[key])) declared.add(resource[key]);
      }
    }
    if (resource.kind === 'device') {
      for (const key of /** @type {const} */ (['sda', 'scl', 'trig', 'echo', 'ain1', 'ain2', 'pwma', 'din', 'sig'])) {
        if (Number.isInteger(resource[key])) declared.add(resource[key]);
      }
    }
  }

  for (const [i, link] of wiring.links.entries()) {
    if (!isObject(link)) return `wiring.links[${i}] is not a link`;
    for (const end of /** @type {const} */ (['a', 'b'])) {
      const point = link[end];
      if (typeof point !== 'string') return `wiring.links[${i}].${end} is not a point`;
      const pin = ESP_PIN.exec(point);
      if (!pin) {
        // `esp:GPIO5x` almost passes for a board pin; left alone it would be
        // resolved by the simulator as a part name and fail there, far from the
        // typo. Anything else (`esp:GND`, `led:A`) is not ours to judge.
        if (point.startsWith('esp:GPIO')) {
          return `wiring.links[${i}].${end} is ${point}, which is not an esp:GPIO<n> pin`;
        }
        continue;
      }
      if (!declared.has(Number(pin[1]))) {
        return `wiring.links[${i}].${end} is ${point}, which is not declared by a resource`;
      }
    }
  }
  return null;
}

/**
 * The sections a manifest may nest. A v1 file carries their keys flat, so both
 * readings meet here and the rest of the loader sees one shape.
 */
const HARDWARE_KEYS = /** @type {const} */ (['capabilities', 'ways', 'channels', 'resources']);
const TOOL_KEYS = /** @type {const} */ (['examples', 'commands', 'triggers']);

/** The voice-only shape, copied so a manifest cannot edit the template. */
function voiceOnly() {
  return {
    capabilities: structuredClone(TEMPLATES.none.capabilities),
    ways: structuredClone(TEMPLATES.none.ways),
    channels: structuredClone(TEMPLATES.none.channels),
  };
}

/** The channel each capability needs. `move` rides the motors, not a channel. */
const CHANNEL_OF = /** @type {Record<string, string | undefined>} */ ({
  hear: 'audio-in', speak: 'audio-out', show: 'screen',
});

/**
 * The channels a capability list implies, once each and in declaration order.
 * A v1 file that named `show` before channels existed meant a screen; filling
 * in the voice-only pair instead would make `crossProblem` refuse a body the
 * author never wrote wrongly.
 * @param {unknown} capabilities
 * @returns {string[] | null} null when there is no list to derive from
 */
function channelsOf(capabilities) {
  if (!Array.isArray(capabilities)) return null;
  return [...new Set(capabilities
    .map((capability) => CHANNEL_OF[String(capability)])
    .filter((channel) => channel !== undefined))];
}

/**
 * One manifest, read into the four sections, whether the file nests them or
 * carries the v1 flat keys. Pure and in memory only: the file on disk is not
 * rewritten here, so an installed module keeps working without a migration.
 *
 * A section that is present but is not an object is refused by name; the
 * checks on what a section contains live in `manifestProblem`, which is the
 * gate a loader calls next. A flat key is folded into its section and removed
 * from the top level, so a normalized manifest is not two copies of one fact.
 * @param {unknown} raw
 * @returns {{ manifest: Record<string, any> } | { problem: string }}
 */
export function normalizeManifest(raw) {
  if (!isObject(raw)) return { problem: 'body.json is not an object' };
  for (const section of /** @type {const} */ (['hardware', 'tools'])) {
    if (raw[section] !== undefined && !isObject(raw[section])) {
      return { problem: `${section} must be an object` };
    }
  }

  // A nested section wins over the flat key of the same name; a file that says
  // both is not merged, because two sources for one fact cannot be kept true.
  const nestedHardware = isObject(raw.hardware) ? raw.hardware : null;
  const nestedTools = isObject(raw.tools) ? raw.tools : null;
  const hardware = nestedHardware ?? raw;
  const tools = nestedTools ?? raw;
  const defaults = voiceOnly();
  // A file with neither capabilities nor channels gets the voice-only shape; one
  // that named capabilities but no channels (the v1 flat spelling) gets the
  // channels those capabilities need. Guessing voice-only there would make
  // `show` fail `crossProblem` for a body its author wrote correctly.
  const derivedChannels = channelsOf(hardware.capabilities);

  const manifest = /** @type {Record<string, any>} */ ({
    ...raw,
    hardware: {
      // A key this stage does not know is kept: the normalized manifest is what
      // a save writes back, and dropping an author's field silently is data
      // loss — `bodyFrom` ignores what it does not read anyway.
      ...(nestedHardware ?? {}),
      capabilities: hardware.capabilities === undefined
        ? defaults.capabilities : hardware.capabilities,
      ways: hardware.ways === undefined ? defaults.ways : hardware.ways,
      channels: hardware.channels === undefined
        ? (derivedChannels ?? defaults.channels) : hardware.channels,
      ...(hardware.resources !== undefined ? { resources: hardware.resources } : {}),
    },
    tools: {
      ...(nestedTools ?? {}),
      ...(tools.examples !== undefined ? { examples: tools.examples } : {}),
      ...(tools.commands !== undefined ? { commands: tools.commands } : {}),
      ...(tools.triggers !== undefined ? { triggers: tools.triggers } : {}),
    },
  });
  // The flat aliases are now in the sections; keeping both would let a later
  // edit change one and not the other.
  for (const key of [...HARDWARE_KEYS, ...TOOL_KEYS]) delete manifest[key];
  return { manifest };
}

/**
 * The manifest's own claims, before the body is built. Each phrase is one line
 * and names the field, because the caller prefixes it with the directory.
 *
 * The order is the one a person reads: what it is, the hardware it declares,
 * the commands and behaviors that touch it, the tools built on those, and
 * finally the wiring. The body checks run on the body this file builds, so a
 * manifest cannot pass here and then fail to run.
 * @param {any} manifest
 * @returns {string | null}
 */
export function manifestProblem(manifest) {
  const read = normalizeManifest(manifest);
  if ('problem' in read) return read.problem;
  const { manifest: m } = read;

  const { id } = m;
  if (!isText(id) || !ID.test(id)) return `"${String(id)}" is not a plugin id`;

  const { label } = m;
  if (!isObject(label) || !isText(label.en) || !isText(label.zh)) {
    return 'label needs an en and a zh name';
  }

  const { parts } = m;
  if (!Array.isArray(parts) || parts.length === 0 || parts.some((part) => !isText(part))) {
    return 'parts must be a list of part names';
  }

  const hardware = /** @type {Record<string, any>} */ (m.hardware);
  const tools = /** @type {Record<string, any>} */ (m.tools);

  const badResources = resourcesProblem(hardware.resources);
  if (badResources) return badResources;
  const badCommands = commandsProblem(tools.commands, hardware.resources);
  if (badCommands) return badCommands;
  const badBehaviors = behaviorsProblem(m.behaviors, {
    resources: hardware.resources,
    commands: tools.commands,
  });
  if (badBehaviors) return badBehaviors;

  // A section that is the wrong kind is named as a section. `bodyProblem` would
  // refuse these too, but as "no actions list" — a sentence that does not say
  // which part of the file to open.
  if (tools.examples !== undefined && !Array.isArray(tools.examples)) {
    return 'examples must be a list of actions';
  }
  if (tools.triggers !== undefined && !Array.isArray(tools.triggers)) {
    return 'tools.triggers must be a list of triggers';
  }

  const body = bodyFrom(m);
  // The two halves of the tools section are named by their own file keys: a
  // trigger fault is `tools.triggers`, an action fault is `examples`. Reading
  // them apart is why `triggersProblem` exists as its own check.
  const badTriggers = triggersProblem(body);
  if (badTriggers) return `tools.triggers: ${badTriggers}`;
  // An example is an action the character may end up owning, so it is judged by
  // the same checker as a hand-written one, on the body this manifest builds —
  // with the triggers set aside, since they were just judged above.
  const badTools = toolsProblem({ ...body, triggers: [] });
  if (badTools) return `examples: ${badTools}`;
  const badBody = bodyProblem(body);
  if (badBody) return badBody;

  return wiringProblem(m.wiring, hardware.resources);
}

/**
 * The body a manifest describes, flattened from its sections. A manifest that
 * names no hardware gets the voice-only shape: a plugin adds commands, not
 * abilities, so it hears and speaks exactly like the bare board it is flashed
 * onto. `resources` is the table a command's `pin` name resolves against, so it
 * travels with the commands; `parts` is kept for the simulator, which seats the
 * devices; the manifest carries no firmware of its own.
 *
 * The input may be v1 flat or v2 nested: `normalizeManifest` is applied here as
 * well as by the caller so a direct `bodyFrom(manifest)` reads the same file.
 * @param {any} manifest
 * @returns {import('./bodies.js').Body}
 */
export function bodyFrom(manifest) {
  const read = normalizeManifest(manifest);
  const m = 'manifest' in read ? read.manifest : manifest;
  const hardware = isObject(m.hardware) ? m.hardware : {};
  const tools = isObject(m.tools) ? m.tools : {};
  const base = structuredClone(TEMPLATES.none);
  const adoptable = m.adoptable !== false;
  return {
    ...base,
    id: m.id,
    label: { en: m.label.en, zh: m.label.zh },
    parts: [...m.parts],
    capabilities: structuredClone(hardware.capabilities === undefined
      ? base.capabilities : hardware.capabilities),
    ways: structuredClone(hardware.ways === undefined ? base.ways : hardware.ways),
    channels: structuredClone(hardware.channels === undefined ? base.channels : hardware.channels),
    constraints: structuredClone(m.constraints === undefined ? base.constraints : m.constraints),
    commands: structuredClone(tools.commands),
    resources: structuredClone(hardware.resources),
    // The file says `examples`; the resolved body calls them `actions`.
    actions: structuredClone(tools.examples ?? []),
    ...(tools.triggers !== undefined ? { triggers: structuredClone(tools.triggers) } : {}),
    ...(m.display !== undefined ? { display: structuredClone(m.display) } : {}),
    ...(m.behaviors ? { behaviors: structuredClone(m.behaviors) } : {}),
    ...(typeof m.ending === 'string' ? { ending: m.ending } : {}),
    // A bench body is wired and simulated, not worn by a character: it is
    // reached by no source, and it carries no firmware of its own.
    ...(adoptable ? {} : { ways: [{ source: 'none', needs: [] }], adoptable: false }),
    // What a person reads and what the bench draws travel with the body: a body
    // the page cannot see the wiring of is a body with no project.
    ...(m.wiring ? { wiring: structuredClone(m.wiring) } : {}),
    ...(m.note ? { note: { ...m.note } } : {}),
  };
}
