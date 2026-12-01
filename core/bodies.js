// The five bodies, as templates a person can copy, edit and keep. A template
// says how you get it (the bill of materials), what it can do (capabilities),
// what the model may call (actions, each a name plus a program of verbs), and
// the facts the model must keep (constraints). Who it is and how its reply is
// carried belong to the character (`core/persona.js`, `core/config.js`).
//
// "Body" used to mean three things at once — who is running the firmware, what
// the thing can do, and how it moves. Only the middle one is a decision a
// person makes, so that is what a template describes. `dry-run` is the proof:
// it looks like a car and drives nothing, and the difference is in how the
// brain carries the actions out, not in what the body can do.
//
// The action text (`say` / `rules`), the constraints and the preset personas
// below are today's `TOOLS` descriptions, `RULES_*` and `BODY_*` strings from
// `core/brain.js`, character for character. A prompt that is paraphrased is a
// prompt that changed, and the golden file is the evidence it did not.

import { MIN_DURATION_MS } from './motion.js';
import { VERBS, DRIVE_VALUES, STEER_VALUES } from './verbs.js';
import { actionProblem } from './actions.js';
import { behaviorsProblem } from './behaviors.js';
import { POSES } from './poses.js';
import { SOUNDS } from './audio/sfx.js';
import { DEFAULT_PERSONA } from './persona.js';

/** @typedef {'hear' | 'speak' | 'show' | 'move'} Capability */
/** @typedef {'toy' | 'pet' | 'tarot' | 'dry-run' | 'none'} BodyId */
/** @typedef {'audio-in' | 'audio-out' | 'screen'} Channel */
/** @typedef {{ en: string, zh: string }} Text */
/**
 * One part a way asks for. `optional` is the wand: the screen is what a draw
 * needs, the wand is how you draw without speaking.
 * @typedef {{ part: string, optional?: true }} Need
 */
/**
 * How a body is reached. `phone` and its USB board are kept in the vocabulary
 * because the phone page still runs — it is just not offered as a way to get a
 * body until the ESP32 path is settled (2026-11-20).
 * @typedef {'board' | 'phone' | 'none'} Source
 */
/**
 * One way of getting this body. The bill of materials belongs to the way and
 * not to the body: a voice-only body is a board with a microphone and an amp,
 * or it is the phone in your pocket, and those are different shopping lists
 * for the same abilities.
 * @typedef {{ source: Source, needs: Need[] }} Way
 */
/** @typedef {{ on: 'shake' | 'button', action: string }} Trigger */
/**
 * One action the model may call. `say` is the tool description, `rules` is the
 * slice of system prompt that action owns — both English, both straight into
 * the prompt.
 * @typedef {{
 *   name: string,
 *   label: Text,
 *   say: string,
 *   args?: import('./verbs.js').JsonSchemaSubset,
 *   run: import('./actions.js').RunStep[],
 *   returns?: true,
 *   rules?: string,
 * }} Action
 */
/**
 * What the screen draws: `anims` names a render source, `caption` is the
 * optional text layer and its two limits. `caption: null` is the removal
 * sentinel: it clears an override's caption without touching `anims`, while
 * `display: null` removes the whole display (animation included).
 * @typedef {{ anims?: string, caption?: { lines: number, maxChars: number } | null }} Display
 */
/**
 * The old prompt pair. A body no longer carries it; `core/config.js` reads it
 * from an old character file and normalizes it into a persona and constraints.
 * It stays in `BodyPatch` so the migration layer type checks until it lands.
 * @typedef {{ voice: string, rules: string[] }} LegacyPrompts
 */
/**
 * A body also carries what a person reads and what the bench draws: `wiring` is
 * the manifest's pins made into a project, `note` is the sentence the workbench
 * shows about it. Both are optional — a template has no manifest to carry them.
 * `framesDir` is the absolute `frames/` directory beside the `body.json` a
 * plugin was read from, recorded whenever that directory exists — even when the
 * plugin's default `display.anims` is a built-in, so a character can override
 * the source to the plugin's own frames. A built-in anims never consults it;
 * the resolver uses it only for a custom source. It is never a manifest's path.
 * @typedef {{
 *   id: string,
 *   template?: string,
 *   label: Text,
 *   hidden?: true,
 *   channels: Channel[],
 *   ways: Way[],
 *   capabilities: Capability[],
 *   actions: Action[],
 *   fixedTools: string[],
 *   constraints: string[],
 *   display?: Display,
 *   commands?: import('./io-program.js').Command[],
 *   resources?: import('./io-program.js').Resource[],
 *   behaviors?: import('./behaviors.js').Behavior[],
 *   adoptable?: boolean,
 *   ending?: string,
 *   parts?: string[],
 *   triggers?: Trigger[],
 *   wiring?: { parts?: { id: string, part: string, at?: { x: number, z: number }, rot?: number, seated?: boolean }[], links: { a: string, b: string, why?: string }[] },
 *   note?: Text,
 *   preview: string,
 *   framesDir?: string,
 * }} Body
 */
/**
 * The rest of `config.body`, as written by a person: which template it came
 * from, what to call it, and whatever they replaced. `null` is how the admin
 * removes an override: a PATCH merges and cannot drop a key, so it sends null.
 * `tools: null` reads exactly as absent and is dropped on the next load by
 * `core/config.js`; `display: null` is kept, because an absent display would
 * mean "inherit the template's" and the removal would undo itself.
 *
 * `constraints` is the old replacement semantics (one body's rules replacing
 * the preset's); `extraConstraints` is the character's own list, appended to
 * the body's and never able to delete a hardware fact.
 * @typedef {{
 *   template?: string,
 *   label?: Text,
 *   tools?: Action[] | null,
 *   actions?: Action[] | null,
 *   constraints?: string[] | null,
 *   extraConstraints?: string[] | null,
 *   display?: Display | null,
 *   triggers?: Trigger[] | null,
 *   prompts?: Partial<LegacyPrompts>,
 * }} BodyPatch
 */

/** The four fine-grained abilities a body can have, in the order the admin shows them. */
export const CAPABILITIES = /** @type {const} */ (['hear', 'speak', 'show', 'move']);

/** The three channels a body can declare, in the order the admin shows them. */
export const CHANNELS = /** @type {const} */ (['audio-in', 'audio-out', 'screen']);

/** The three ways a person gets a body. */
const SOURCES = /** @type {Source[]} */ (['board', 'phone', 'none']);

/** What may ask for an action: a physical event, not a word. */
const TRIGGER_ON = /** @type {readonly string[]} */ (['shake', 'button']);

/** Every part a way may ask for. A typo here would render as a blank chip. */
const NEEDS = ['board', 'mic', 'amp', 'toy', 'ftdi', 'screen', 'wand', 'phone'];

/**
 * The tools that are not actions and are offered with the bodies that answer
 * in words. It writes config, so it belongs to the caller, not to a template's
 * hardware — but which bodies get it is the template's answer.
 */
const CONFIG_TOOLS = ['set_reply_language'];

/** How many steps one `move` call may carry. `core/brain.js` said the same. */
const MAX_STEPS = 5;

// --- The words, once --------------------------------------------------------
//
// These are constants rather than inline strings because two templates share
// them (a dry run says exactly what a toy says) and because a copy of a
// template is meant to be read beside today's prompt.

const BODY_WHEELS = `You have wheels instead of legs — the wheels are your body, the way legs
are an animal's. They are not a car you are driving and not a machine you are
operating: when they move, YOU are moving, because you wanted to.
Never call yourself a car or a vehicle — "I'm going forward", never "the car
is going forward".

drive ∈ {forward, backward}, steer ∈ {left, right, straight}, combined.
There is no turning in place — steering must accompany forward or backward motion.`;

const BODY_STILL = `No part of you moves. You cannot drive, turn, walk or go anywhere.`;

const RULES_WHEELS = `- If the user wants you to move, you MUST call a tool. You may add a short
  sentence alongside the call, but that sentence does not substitute for calling it.
- Use \`move\` for a stated distance or duration; use \`cruise\` for open-ended
  instructions ("keep going", "drive slowly"). If there is no natural endpoint,
  call \`cruise\` — never invent a long duration to simulate it.
- If the user is chatting or asking a question, answer. Usually that is all —
  but like any creature, you may also react with your body.
- To react with your body (backing away, swinging round, running off), call
  \`move\` on your own and choose the steps and durations yourself. A reaction
  must end by itself: never use \`cruise\` for one. Most chat needs no
  movement; move only when a real creature would.
- If the user repeats the same thing, do not repeat your reaction — escalate
  it or change it. For instance, someone barking at you might first get barked
  back at, and later see you turn tail and run.`;

const RULES_STILL = `- If the user asks you to move, tell them in your own way that you can't —
  sulk about it or make a joke of it — but never pretend you moved.
- If the user is chatting or asking a question, answer.
- If the user repeats the same thing, do not repeat your answer — change it.`;

/**
 * The "tts" half of a reply: the paragraph a body with a voice is given. The
 * brain keeps this as the rule for a reply that is not the body's default, so
 * a pet switched to tts reads the same words a toy does.
 */
export const RULES_SPOKEN = `- Reply in the same language the user spoke. This instruction is written in
  English; that is not a reason to answer in English.
- Your reply is read aloud. Use plain spoken language — no markdown, no lists,
  no code blocks, no parenthetical asides.`;

/** The "clips" half of a reply: a body that answers in sounds writes nothing. */
export const RULE_NO_WORDS = '- Never write words. Nobody will hear them.';

const BODY_PET = `You are a golden retriever living on a small screen. You cannot talk: you
bark, yip, whimper and growl. You can sit, shake a paw, spin round once, stand up, and lie down.`;

/**
 * The pet when its character carries the reply in words. The default pet
 * persona says it cannot talk, which would contradict a `tts` answer; a
 * character that switched reply gets this seed instead, and a character with a
 * persona of its own keeps that persona.
 */
const BODY_PET_SPOKEN = `You are a golden retriever living on a small screen. You answer in words, and
you may also bark, yip, whimper and growl. You can sit, shake a paw, spin round once, stand up, and lie down.`;

const RULES_PET = `- When someone tells you to sit, shake, spin, stand up, or lie down — in any language — call
  \`pose\` with that pose. Add \`play_sound\` if it fits: a bark on a command
  of yours is what makes it a trick and not a diagram.
- Everything else is yours to answer the way a dog would: a sound, a pose, or
  both. A greeting may get a yip and a wagging spin; a telling-off may get a
  whimper and a sit.
${RULE_NO_WORDS}`;

const BODY_TAROT = `You are a tarot reader who lives on a small screen. When a card is drawn it
appears on the screen in front of the person, and what you say is read aloud to them.`;

/**
 * The tarot reader when its character answers in clips: the card still appears,
 * but nothing is read aloud, so the default seed's promise would be false.
 */
const BODY_TAROT_SILENT = `You are a tarot reader who lives on a small screen. When a card is drawn it
appears on the screen in front of the person.`;

/**
 * The tarot reader's own "spoken" line. It is a reply-derived line like
 * `RULES_SPOKEN`, but worded for a reading; the brain swaps it out when a
 * character switches the tarot body to clips.
 */
export const RULE_TAROT_SPOKEN = '- Your reply is read aloud. Use plain spoken language — no markdown, no lists, no code blocks.';

const RULES_TAROT = `- To draw a card, call \`draw_card\`. It gives you the card, which way up it is, and its
  meaning. After that, give the reading. Never call \`draw_card\` again to look for a better card.
- Keep the reading to 80 Chinese characters or 50 English words at most.
- Tie the card's meaning to the person's day, and offer one gentle way of looking at it or one small
  reminder. A reading is a way to think, not a prediction: never say what will happen, never speak of
  death, illness, law or investment, and never tell anyone what big decision to make. If pressed, say
  it is only a point of view to think with.
- Use only the meaning you were given. Do not describe what is drawn on the card: you cannot see the picture.
${RULE_TAROT_SPOKEN}`;

/** The last line of the wheels prompt: a default, and the word for "a little". */
const RULE_DURATION = `- duration_ms: default 600; use ${MIN_DURATION_MS} for "just a little".`;

/**
 * The persona a preset starts from: today's default creature, then the voice
 * the body used to carry in `prompts.voice`. A character with an empty persona
 * therefore reads exactly today's prompt.
 *
 * `PRESET_PERSONA` and the `RULE_*` fragments stay here rather than in
 * `core/brain.js`, where the design sketch first put them: this is the one home
 * for the seeded constraints and the reply-derived text, and the golden file
 * proves the move changed none of the words.
 * @type {Record<'none' | 'pet' | 'tarot' | 'toy' | 'dry-run', string>}
 */
export const PRESET_PERSONA = {
  none: `${DEFAULT_PERSONA}\n\n${BODY_STILL}`,
  pet: `${DEFAULT_PERSONA}\n\n${BODY_PET}`,
  tarot: `${DEFAULT_PERSONA}\n\n${BODY_TAROT}`,
  toy: `${DEFAULT_PERSONA}\n\n${BODY_WHEELS}`,
  'dry-run': `${DEFAULT_PERSONA}\n\n${BODY_WHEELS}`,
};

// --- The actions ------------------------------------------------------------
//
// One definition per action, shared by the templates that carry it: a dry run
// drives with the toy's own program, so a fix to `move` reaches both. These
// objects are the canonical copy and are never edited in place; `resolveBody`
// hands out a deep copy, so a user body's actions are its own to edit.

/** @type {Record<'move' | 'cruise' | 'stop' | 'play_sound' | 'pose' | 'draw_card', Action>} */
const ACTIONS = {
  move: {
    name: 'move',
    label: { en: 'Move', zh: '走一段' },
    say: 'Drive yourself for a fixed duration. If the user wants you to move you MUST call a tool — saying something does not substitute for calling it.',
    args: {
      type: 'object',
      required: ['steps'],
      properties: {
        steps: {
          type: 'array',
          maxItems: MAX_STEPS,
          items: {
            type: 'object',
            required: ['drive', 'steer', 'duration_ms'],
            properties: {
              drive: { enum: DRIVE_VALUES },
              steer: { enum: STEER_VALUES },
              // No maximum, deliberately — spec §6.6. Safety comes from the
              // slicing loop and the generation counter, not from a cap here.
              duration_ms: { type: 'integer', minimum: MIN_DURATION_MS },
            },
          },
        },
      },
    },
    run: [{
      verb: 'drive',
      each: 'steps',
      args: { drive: '$each.drive', steer: '$each.steer', ms: '$each.duration_ms' },
    }],
  },
  cruise: {
    name: 'cruise',
    label: { en: 'Cruise', zh: '一直走' },
    say: 'Keep moving until the user says stop. For open-ended instructions like "keep going forward" or "drive slowly", with no stated endpoint.',
    args: {
      type: 'object',
      required: ['drive', 'steer'],
      properties: { drive: { enum: DRIVE_VALUES }, steer: { enum: STEER_VALUES } },
    },
    // `hold` is the same verb: the brain renews it ahead of the firmware's
    // 1 s frame, so a cruise ends when something stops it, not by a timer.
    run: [{ verb: 'drive', args: { drive: '$drive', steer: '$steer', ms: 'hold' } }],
  },
  stop: {
    name: 'stop',
    label: { en: 'Stop', zh: '停' },
    say: 'Stop moving immediately.',
    args: { type: 'object', properties: {} },
    run: [{ verb: 'halt' }],
  },
  play_sound: {
    name: 'play_sound',
    label: { en: 'Make a sound', zh: '叫一声' },
    say: 'Make a sound with your own voice: bark (answering a bark, excited), yip (happy), whimper (hurt, sulking), growl (annoyed). A sound can go with a move or stand alone.',
    args: {
      type: 'object',
      required: ['name'],
      properties: { name: { enum: [...SOUNDS] } },
    },
    run: [{ verb: 'voice', args: { clip: '$name' } }],
  },
  pose: {
    name: 'pose',
    label: { en: 'Pose', zh: '做个动作' },
    say: 'Do a trick with your whole body: sit, shake (offer a paw), spin (turn round once), stand (get up on all fours), lie (lie down flat). Use it when someone gives you that command, or on your own when a dog would.',
    args: {
      type: 'object',
      required: ['name'],
      properties: { name: { enum: [...POSES] } },
    },
    run: [{ verb: 'pose', args: { pose: '$name' } }],
  },
  draw_card: {
    name: 'draw_card',
    label: { en: 'Draw a card', zh: '抽一张牌' },
    say: 'Draw one tarot card for the person. Use it when they ask for a card, or for a reading of their day. The card, which way up it is and its meaning come back to you, and then you give the reading.',
    args: { type: 'object', properties: {} },
    run: [{ verb: 'draw' }],
    returns: true,
  },
};

/**
 * The five bodies. A template is the thing a person copies; once a copy
 * carries its own `actions`, it is a body of its own and no longer follows
 * the template (`resolveBody`).
 *
 * Order is the admin's, simplest first: the voice you already have, the two
 * that need a board and a screen, and last the one that also needs a toy car
 * to take apart. The bench-only dry run sits beside them but is hidden unless
 * asked. Named so that a `switch` never needs the id: `channels` say what the
 * board carries, `constraints` what it cannot do, `triggers` what a shake does.
 * @type {Record<BodyId, Body>}
 */
export const TEMPLATES = {
  none: {
    id: 'none',
    label: { en: 'Voice only', zh: '只有声音' },
    // Not "the phone body": a board with a microphone and an amp is the same
    // thing, and it drives nothing. What it shows is not promised either — a
    // phone has a face, a bare board has no screen.
    ways: [{ source: 'board', needs: [{ part: 'board' }, { part: 'mic' }, { part: 'amp' }] }],
    capabilities: ['hear', 'speak'],
    channels: ['audio-in', 'audio-out'],
    fixedTools: CONFIG_TOOLS,
    // Speech is the whole answer: a talking board has no use for a dog's
    // repertoire, and an action the model can call on every turn becomes a
    // bark before every sentence.
    actions: [],
    constraints: [RULES_STILL, RULES_SPOKEN],
    preview: 'voice',
  },
  pet: {
    id: 'pet',
    label: { en: 'Pet on a screen', zh: '屏幕宠物' },
    ways: [{
      source: 'board',
      needs: [{ part: 'board' }, { part: 'mic' }, { part: 'amp' }, { part: 'screen' }],
    }],
    capabilities: ['hear', 'speak', 'show'],
    channels: ['audio-in', 'audio-out', 'screen'],
    // A pet answers in clips, not words: there is no reply language to set.
    fixedTools: [],
    actions: [ACTIONS.pose, ACTIONS.play_sound],
    constraints: [RULES_PET],
    display: { anims: 'pet' },
    preview: 'pet',
  },
  tarot: {
    id: 'tarot',
    label: { en: 'Tarot reader', zh: '塔罗牌' },
    // The wand is a trigger, not a capability: a draw needs a screen, and a
    // shake is an optional way to ask for one without speaking.
    ways: [{
      source: 'board',
      needs: [
        { part: 'board' },
        { part: 'mic' },
        { part: 'amp' },
        { part: 'screen' },
        { part: 'wand', optional: true },
      ],
    }],
    capabilities: ['hear', 'speak', 'show'],
    channels: ['audio-in', 'audio-out', 'screen'],
    // The tarot reader's language is the persona's business (as it was before
    // bodies were data); the one tool is the card.
    fixedTools: [],
    actions: [ACTIONS.draw_card],
    triggers: [{ on: 'shake', action: 'draw_card' }],
    constraints: [RULES_TAROT],
    display: { anims: 'tarot' },
    preview: 'tarot',
  },
  'dry-run': {
    id: 'dry-run',
    label: { en: 'Dry run', zh: '演练' },
    hidden: true,
    ways: [{ source: 'none', needs: [] }],
    // No screen in its parts and no `pose` in its actions: what it cannot draw
    // is not promised.
    capabilities: ['hear', 'speak', 'move'],
    channels: ['audio-in', 'audio-out'],
    // A dry run is the toy as far as the model can tell: what is being tested
    // is the real prompt, so it carries the toy's own actions.
    fixedTools: CONFIG_TOOLS,
    actions: [ACTIONS.move, ACTIONS.cruise, ACTIONS.stop, ACTIONS.play_sound],
    constraints: [RULES_WHEELS, RULES_SPOKEN, RULE_DURATION],
    preview: 'toy',
  },
  toy: {
    id: 'toy',
    // Not "Car": what you own is a cheap toy whose motors you tapped.
    label: { en: 'Toy on wheels', zh: '会动的玩具' },
    // A board brings the ears and the voice; the toy brings the motors and the
    // chassis. A phone brings its own mic and speaker, and needs the USB board
    // to tap the toy's four motor inputs.
    ways: [{
      source: 'board',
      needs: [{ part: 'toy' }, { part: 'board' }, { part: 'mic' }, { part: 'amp' }],
    }],
    capabilities: ['hear', 'speak', 'move'],
    channels: ['audio-in', 'audio-out'],
    fixedTools: CONFIG_TOOLS,
    actions: [ACTIONS.move, ACTIONS.cruise, ACTIONS.stop, ACTIONS.play_sound],
    constraints: [RULES_WHEELS, RULES_SPOKEN, RULE_DURATION],
    preview: 'toy',
  },
};

/** In the admin's order. @type {BodyId[]} */
export const TEMPLATE_IDS = /** @type {BodyId[]} */ (Object.keys(TEMPLATES));

/**
 * Plugin bodies, by id, as the server loaded them from disk. A module-level
 * registry rather than an argument because three callers (the brain, the admin
 * API and the simulator) resolve bodies by id from config, not from a list
 * handed down at startup.
 * @type {Record<string, Body>}
 */
let PLUGINS = {};

/**
 * Replace the whole plugin set. Replacement rather than a merge is the point:
 * the caller has just read a directory, so whatever it found is the truth, and
 * a plugin deleted from disk must not linger in the registry. A failed load
 * therefore leaves the previous set untouched instead of a half-built mix.
 *
 * An id that is a template's is dropped here as well as by the loader: the
 * registry is what `bodyById` reads, and a plugin under `pet` would change what
 * every character that follows `pet` means. Refusing at the door is the only
 * place that cannot be skipped by another caller.
 * @param {Record<string, Body>} plugins
 * @returns {void}
 */
export function registerPlugins(plugins) {
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) {
    PLUGINS = {};
    return;
  }
  const templates = /** @type {Record<string, Body>} */ (TEMPLATES);
  // `Object.fromEntries`, not assignment: an id of `__proto__` from a file is
  // an own property of the registry, not a change to its prototype.
  PLUGINS = Object.fromEntries(
    Object.entries(plugins).filter(([id]) => !Object.hasOwn(templates, id)),
  );
}


/**
 * The plugin bodies, by id. A copy, so a reader cannot edit the registry by
 * accident; the bodies themselves are the loader's and are not shared with
 * `resolveBody`, which clones what it hands out.
 * @returns {Record<string, Body>}
 */
export function pluginBodies() {
  return { ...PLUGINS };
}

/**
 * One body, by id. Plugins win over templates: a plugin is installed locally
 * on purpose, and the loader refuses to let one take a template's name, so
 * there is never an honest collision here.
 * @param {string} id @returns {Body | undefined}
 */
export function bodyById(id) {
  if (Object.hasOwn(PLUGINS, id)) return PLUGINS[id];
  const table = /** @type {Record<string, Body>} */ (TEMPLATES);
  return Object.hasOwn(table, id) ? table[id] : undefined;
}

/**
 * A body from what the config says. `patch` is the rest of `config.body`: a
 * template to follow, a label, tools or actions of one's own, extra
 * constraints, and a display of its own.
 *
 * The rule is the one the admin teaches: a body with `tools` (or an old
 * `actions`) is the person's own, whatever it is called; a body without them
 * follows `template ?? id`, and an id with neither falls back to `none` rather
 * than throwing. Everything is copied, so editing a resolved body never edits
 * a template.
 * @param {string} id
 * @param {BodyPatch} [patch]
 * @returns {Body}
 */
export function resolveBody(id, patch = {}) {
  const wanted = patch.template ?? id;
  const base = bodyById(wanted) ?? TEMPLATES.none;

  // `tools` is the config key; `actions` is kept for an old character file.
  // Presence, not truthiness: `tools: null` is the page removing an override,
  // and a stale `actions` list beside it must not answer in its place. Null
  // still inherits the template, the way an absent key does.
  const actions = (patch.tools !== undefined ? patch.tools : patch.actions) ?? base.actions;
  // A patch is config a person typed, so it is not trusted to have the right
  // shape: a malformed extra list would spread a string one letter at a time.
  // `constraints` is the old replacement semantics; only `extraConstraints`
  // appends, and it can never delete a fact the body declares.
  // An explicitly provided replacement is passed through even when its shape
  // is wrong: `bodyProblem` refuses it with one sentence, and rewriting it here
  // would hide the typo. `null` reads as absent, the way a list override is
  // removed. `extraConstraints` appends, and is guarded the same way.
  const constraints = patch.constraints === undefined || patch.constraints === null
    ? [
      ...(base.constraints ?? []),
      ...(Array.isArray(patch.extraConstraints) ? patch.extraConstraints : []),
    ]
    : patch.constraints;
  const rawTriggers = /** @type {any} */ (patch.triggers ?? base.triggers ?? []);
  const triggerSource = Array.isArray(rawTriggers) ? rawTriggers : [];
  const actionNames = new Set(actions.map((a) => a.name));
  // A shake may only reach an action the resolved body still has. Without
  // this, a copied tarot reader whose actions were replaced with pose ones
  // would keep a trigger nothing can satisfy and no way to remove it;
  // `bodyProblem` stays strict for bodies written by hand.
  const triggers = triggerSource.filter((t) => actionNames.has(t.action));
  // `null` is how the admin removes a display override, so it must not read
  // as "inherit the template's" — that would make the removal undo itself on
  // the next load.
  // A character's display is a bag of settings, not a replacement: a caption
  // override must not pin `anims` to the template the character happened to
  // follow when it was written. `null` still means "no display at all". A
  // malformed shape is passed through, so `displayProblem` can name the typo.
  const baseDisplay = typeof base.display === 'object' && base.display !== null && !Array.isArray(base.display)
    ? base.display
    : {};
  const display = patch.display === undefined
    ? base.display
    : patch.display === null
      ? undefined
      : typeof patch.display === 'object' && !Array.isArray(patch.display)
        ? { ...baseDisplay, ...patch.display }
        : patch.display;

  // The clone is read as a loose record because this is where the fields from
  // the old shape are dropped: a typed `Body` no longer carries them, and a
  // plugin body loaded before the migration might.
  const copy = /** @type {any} */ (structuredClone(base));
  delete copy.triggers;
  delete copy.display;
  // Fields from the old shape: a plugin body loaded before the manifest
  // migration may still carry them, and a resolved body must not.
  delete copy.prompts;
  delete copy.reply;
  delete copy.firmware;
  if (display !== undefined && display !== null) copy.display = structuredClone(display);

  return {
    ...copy,
    id,
    template: base.id,
    label: structuredClone(patch.label ?? base.label),
    capabilities: [...base.capabilities],
    channels: [...(base.channels ?? [])],
    ways: structuredClone(base.ways),
    actions: structuredClone(actions),
    // A replacement list is the caller's, so it is copied like everything else:
    // a resolved body must not alias the patch (or the config object) it came
    // from. A malformed non-list is passed through for `bodyProblem` to refuse.
    constraints: Array.isArray(constraints) ? structuredClone(constraints) : constraints,
    // An explicit `triggers` in the patch stays explicit even when empty: an
    // absent key means "inherit the template's", so a deleted shake would come
    // back on the next load.
    ...(triggers.length || patch.triggers !== undefined ? { triggers: structuredClone(triggers) } : {}),
    // A plugin body's own frames travel with it: the character follows the
    // template's screen source, and the directory is the template's to name.
    ...(base.framesDir ? { framesDir: base.framesDir } : {}),
  };
}

/**
 * The name in the reader's language. The template carries both because a body
 * is the one row a person reads before anything else on the page.
 * @param {Body} body @param {'en' | 'zh'} lang
 * @returns {string}
 */
export function labelOf(body, lang) {
  return lang === 'zh' ? body.label.zh : body.label.en;
}

/** What an action name may look like: the model calls it, so no spaces, no caps. */
const NAME = /^[a-z][a-z0-9_]*$/;

/**
 * How a body's reply is carried when the character has no preference: a pet
 * barks, everything else speaks. This is the preset default, not the body's
 * field — the character owns `reply` (spec §5.3).
 * @param {string} id a template id, or a plugin body's id
 * @returns {'tts' | 'clips'}
 */
export function defaultReply(id) {
  return id === 'pet' ? 'clips' : 'tts';
}

/**
 * The preset persona for a body and the reply the character actually uses.
 * Most combinations read today's seed unchanged; the two built-ins whose seed
 * contradicts the reply get a short variant. An empty character persona is the
 * only caller that should read this — a persona a person wrote wins, whatever
 * the reply. A body id with no preset seed returns undefined.
 * @param {string} id a template id, or a plugin body's id
 * @param {'tts' | 'clips'} [reply]
 * @returns {string | undefined}
 */
export function presetPersona(id, reply = defaultReply(id)) {
  if (id === 'pet' && reply === 'tts') return `${DEFAULT_PERSONA}\n\n${BODY_PET_SPOKEN}`;
  if (id === 'tarot' && reply === 'clips') return `${DEFAULT_PERSONA}\n\n${BODY_TAROT_SILENT}`;
  return /** @type {Record<string, string | undefined>} */ (PRESET_PERSONA)[id];
}

/**
 * Why a character's reply mode cannot go with this body, or null. `tts` reads
 * the answer aloud, so the body must be able to speak; `clips` only makes
 * sounds, which any body can do (or not) without a voice.
 * @param {unknown} reply
 * @param {Body} body
 * @returns {string | null}
 */
export function replyProblem(reply, body) {
  const row = /** @type {Body} */ (body);
  const id = row?.id ?? 'this body';
  if (reply !== 'tts' && reply !== 'clips') return `${id}: reply is neither "tts" nor "clips"`;
  if (reply === 'tts' && !(Array.isArray(row?.capabilities) && row.capabilities.includes('speak'))) {
    return `${id}: reply "tts" needs the speak capability`;
  }
  return null;
}

/**
 * One sentence saying what is wrong with what the body is made of: abilities,
 * ways to get it, channels and the facts it must keep. Takes any body, not a
 * `Body`: it is handed the one somebody just wrote, before its shape can be
 * trusted.
 * @param {any} body
 * @returns {string | null}
 */
export function hardwareProblem(body) {
  const row = /** @type {Body} */ (body);
  const id = row?.id ?? 'this body';
  if (!Array.isArray(row?.capabilities)) return `${id}: no capabilities list`;
  for (const capability of row.capabilities) {
    if (!CAPABILITIES.includes(capability)) return `${id}: unknown capability ${capability}`;
  }
  if (!Array.isArray(row?.channels)) return `${id}: no channels list`;
  for (const channel of row.channels) {
    if (!CHANNELS.includes(channel)) return `${id}: unknown channel ${channel}`;
  }
  // Constraints are the body's hard facts. A bare string here would reach the
  // prompt one letter at a time, which reads as a body that says nothing.
  if (!Array.isArray(row?.constraints) || row.constraints.some((line) => typeof line !== 'string')) {
    return `${id}: constraints is not a list of strings`;
  }
  if (!Array.isArray(row?.ways) || row.ways.length === 0) return `${id}: no way to get it`;
  for (const w of row.ways) {
    if (!SOURCES.includes(w.source)) return `${id}: unknown source ${w.source}`;
    for (const n of w.needs ?? []) if (!NEEDS.includes(n?.part)) return `${id}: unknown part ${n?.part}`;
  }
  return null;
}

/**
 * One sentence saying what is wrong with the tools: their names, arguments,
 * programs, triggers, and the local behaviors that call them. Takes any body.
 * @param {any} body
 * @returns {string | null}
 */
export function toolsProblem(body) {
  const row = /** @type {Body} */ (body);
  const id = row?.id ?? 'this body';
  if (!Array.isArray(row?.actions)) return `${id}: no actions list`;

  // Local behaviors are part of the body contract; validate them here so a
  // manifest that loads is one the runtime can execute.
  const behaviorProblem = behaviorsProblem(row.behaviors, {
    resources: row.resources,
    commands: row.commands,
  });
  if (behaviorProblem) return `${id}: ${behaviorProblem}`;

  /** @type {Set<string>} */
  const names = new Set();
  for (const action of row.actions) {
    const name = action?.name;
    if (typeof name !== 'string' || !NAME.test(name)) return `${id}: "${name}" is not an action name`;
    // The caller adds this one to every body. An action with the same name
    // would be offered twice and shadowed in `validate`, so it is refused here
    // rather than by `toolsOf` throwing where nobody can see the body.
    if (name === 'set_reply_language') {
      return `${id}: ${name} is the tool that writes config, and a body action may not take its name`;
    }
    if (names.has(name)) return `${id}: two actions are called ${name}`;
    names.add(name);

    const bad = actionProblem(action, {
      poses: [...POSES],
      clips: [...SOUNDS],
      has: (verb) => verb in VERBS,
      commands: row.commands,
      resources: row.resources,
    });
    if (bad) return `${id}: ${bad}`;

    // A result comes from the hardware: a `draw` that resolves a card, or a
    // command whose last op is a read. Everything else — two steps, a move, a
    // command that returns nothing — has no value to hand back, and `returns`
    // on it would promise the model something that never arrives. And the
    // reverse: a `draw` or a returning command in an action that does not say
    // `returns` is silently dropped, which the author never sees.
    const steps = Array.isArray(action.run) ? action.run : [];
    const commands = Array.isArray(row.commands) ? row.commands : [];
    const only = steps.length === 1 ? steps[0] : null;
    const returningCommand = typeof only?.command === 'string'
      && commands.some((command) => Boolean(command)
        && typeof command === 'object'
        && command.name === only.command
        && command.returns === true);
    const draws = steps.some((step) => step?.verb === 'draw');
    if (draws && !action.returns) {
      return `${id}: ${name} has a draw step but does not return a result`;
    }
    if (returningCommand && !action.returns) {
      return `${id}: ${name} calls a command that returns and does not return its result`;
    }
    if (action.returns && !(only?.verb === 'draw' || returningCommand)) {
      return `${id}: ${name} can return a result only from a single draw or a single command that returns`;
    }
  }

  return triggersProblem(row);
}

/**
 * One sentence saying what is wrong with the triggers, or null. A trigger is a
 * physical event, and it may only reach an action the body actually has.
 *
 * It is its own check because a manifest judges this list under its own field
 * (`tools.triggers`), while a body's tools check reports it as part of the
 * tools. Sharing the sentence is what keeps a trigger fault from being read as
 * an example fault.
 * @param {any} body
 * @returns {string | null}
 */
export function triggersProblem(body) {
  const row = /** @type {Body} */ (body);
  const id = row?.id ?? 'this body';
  /** @type {Set<string>} */
  const names = new Set();
  for (const action of Array.isArray(row?.actions) ? row.actions : []) {
    if (typeof action?.name === 'string') names.add(action.name);
  }
  for (const trig of Array.isArray(row?.triggers) ? row.triggers : []) {
    if (!TRIGGER_ON.includes(trig?.on)) {
      return `${id}: "${trig?.on}" is not a trigger — a trigger is "shake" or "button"`;
    }
    if (!names.has(trig.action)) return `${id}: a ${trig.on} trigger names ${trig.action}, which the body does not have`;
  }
  return null;
}

/**
 * The limits a caption accepts, shared with the admin's preview route so a
 * body `displayProblem` accepts is always one the preview can draw. Written
 * once: the two readings must not drift apart.
 */
export const CAPTION_LIMITS = /** @type {const} */ ({
  lines: { min: 1, max: 4 },
  maxChars: { min: 10, max: 200 },
});

/**
 * Why one caption limit is not usable, in the words a person reads, or null.
 * @param {'lines' | 'maxChars'} key
 * @param {unknown} value
 * @returns {string | null}
 */
export function captionLimitProblem(key, value) {
  const limit = CAPTION_LIMITS[key];
  return Number.isInteger(value) && /** @type {number} */ (value) >= limit.min && /** @type {number} */ (value) <= limit.max
    ? null
    : `${key} must be a whole number from ${limit.min} to ${limit.max}`;
}

/**
 * A display that names nothing: no animation and no caption (an absent caption
 * and the removal sentinel read the same). A screen-less body may keep such an
 * override, so closing a caption before switching away does not strand it.
 * @param {unknown} display
 * @returns {boolean}
 */
function displayIsEmpty(display) {
  return Boolean(display)
    && typeof display === 'object'
    && !Array.isArray(display)
    && /** @type {any} */ (display).anims === undefined
    && (/** @type {any} */ (display).caption === undefined || /** @type {any} */ (display).caption === null);
}

/**
 * One sentence saying what is wrong with what the screen draws, or null. A
 * body without a `screen` channel has nowhere to put a display, except a bare
 * removal (`anims` absent, `caption: null`): that names nothing to draw, and
 * refusing it would lock a character out of every screen-less body after it
 * once tried a caption. A caption is two limits from `CAPTION_LIMITS`, because
 * a zero-line or oversized layer is one the preview cannot draw either.
 * `caption: null` is the removal sentinel and reads as no caption.
 * @param {any} body
 * @returns {string | null}
 */
export function displayProblem(body) {
  const row = /** @type {Body} */ (body);
  const id = row?.id ?? 'this body';
  if (row?.display === undefined || row.display === null) return null;
  const display = row.display;
  if (typeof display !== 'object' || Array.isArray(display)) return `${id}: display is not an object`;
  if (!Array.isArray(row.channels) || !row.channels.includes('screen')) {
    if (displayIsEmpty(display)) return null;
    return `${id}: a display needs a screen channel`;
  }
  if (display.anims !== undefined && (typeof display.anims !== 'string' || display.anims.trim() === '')) {
    return `${id}: display.anims is not a name`;
  }
  if (display.caption !== undefined && display.caption !== null) {
    const caption = display.caption;
    if (!caption || typeof caption !== 'object' || Array.isArray(caption)) {
      return `${id}: display.caption is not an object`;
    }
    for (const key of /** @type {const} */ (['lines', 'maxChars'])) {
      const problem = captionLimitProblem(key, caption[key]);
      if (problem) return `${id}: display.caption.${problem}`;
    }
  }
  return null;
}

/**
 * One sentence saying what the tools, the hardware and the screen disagree
 * about: an action needing an ability or a channel the body does not declare,
 * a screen claimed by both a pet and a tarot reader, or a display on a body
 * that cannot show one.
 * @param {any} body
 * @returns {string | null}
 */
export function crossProblem(body) {
  const row = /** @type {Body} */ (body);
  const id = row?.id ?? 'this body';
  const actions = Array.isArray(row?.actions) ? row.actions : [];
  const capabilities = Array.isArray(row?.capabilities) ? row.capabilities : [];
  const channels = Array.isArray(row?.channels) ? row.channels : [];

  /** @type {Set<string>} */
  const verbs = new Set();
  for (const action of actions) {
    const steps = Array.isArray(action?.run) ? action.run : [];
    for (const step of steps) {
      // A command step runs ops, not a verb: `io-program.js` already judged it.
      // A line carrying both is refused by `actionProblem`; it is a command
      // here too, because that is how `expand` reads it.
      if (typeof step?.command === 'string') continue;
      if (typeof step?.verb !== 'string') continue;
      const verb = /** @type {Record<string, import('./verbs.js').Verb | undefined>} */ (VERBS)[step.verb];
      if (!verb) continue; // actionProblem has already said so
      verbs.add(step.verb);
      if (!capabilities.includes(verb.needs)) return `${id}: ${action.name} needs ${verb.needs}`;
    }
  }

  // One screen, one surface: a pet's animator and a tarot reader's would fight
  // over the same display.
  if (verbs.has('pose') && verbs.has('draw')) {
    return `${id}: a body cannot both pose and draw — one screen, one surface`;
  }

  // A bare removal names nothing to draw, so a screen-less body may keep it
  // (displayProblem explains why). Anything with an `anims` or a caption still
  // needs the hardware to show it.
  if (row?.display !== undefined && row.display !== null && !displayIsEmpty(row.display)) {
    /** @type {string[]} */
    const missing = [];
    if (!capabilities.includes('show')) missing.push('the show capability');
    if (!channels.includes('screen')) missing.push('a screen channel');
    if (missing.length > 0) return `${id}: a display needs ${missing.join(' and ')}`;
  }

  // A capability is a promise the board must keep: the ears need an audio-in,
  // the voice an audio-out, the face a screen. `move` is carried by the
  // motors, which are not a channel of the brain.
  /** @type {[Capability, Channel][]} */
  const channelOf = [['hear', 'audio-in'], ['speak', 'audio-out'], ['show', 'screen']];
  for (const [capability, channel] of channelOf) {
    if (capabilities.includes(capability) && !channels.includes(channel)) {
      return `${id}: ${capability} needs the ${channel} channel`;
    }
  }
  return null;
}

/**
 * One sentence saying what is wrong with a body, or null. Four checks in the
 * order a person reads a body: what it is, what it can call, what it shows,
 * and whether those agree. Run by the tests and by anyone writing a body: the
 * failure to avoid is a card that promises a face the hardware never shows, or
 * an action the body then refuses to carry out, and hand-written data is
 * exactly where that slips through.
 *
 * Takes any body, not a `Body`: it is handed the one somebody just wrote,
 * before its shape can be trusted.
 * @param {any} body
 * @returns {string | null}
 */
export function bodyProblem(body) {
  const row = /** @type {Body} */ (body);
  const id = row?.id ?? 'this body';
  const problem = hardwareProblem(row)
    ?? toolsProblem(row)
    ?? displayProblem(row)
    ?? crossProblem(row);
  if (problem) return problem;
  if (!row?.preview) return `${id}: no preview`;
  return null;
}
