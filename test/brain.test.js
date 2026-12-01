import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYSTEM_PROMPT, SYSTEM_PROMPT_STILL, DEFAULT_PERSONA, MAX_PERSONA,
  toolsOf, buildSystemPrompt, validate, Brain,
} from '../core/brain.js';
import { MIN_DURATION_MS } from '../phone/executor.js';
import { KEYWORDS } from '../core/strings.js';
import { TEMPLATES, bodyProblem, registerPlugins, resolveBody } from '../core/bodies.js';
import { GOLDEN } from './prompts-golden.js';
import {
  PRESSED_ACTION, isPressedCommand, pluginBody, pointCommand, pointResources, readResources,
} from './fixtures/plugin.js';

/** The bodies the assertions read, resolved the way the brain resolves them. */
const TOY = resolveBody('toy');
const PET = resolveBody('pet');
const TAROT = resolveBody('tarot');
const STILL = resolveBody('none');
const DRY = resolveBody('dry-run');

/** @param {import('../core/bodies.js').Body} body @param {string} name @returns {any} */
const byName = (body, name) => toolsOf(body)
  .find((t) => t.function.name === name);
/** @param {import('../core/bodies.js').Body} body @returns {string[]} */
const namesOf = (body) => toolsOf(body).map((t) => t.function.name).sort();

test('the seven tool names are the seven, and each body chooses among them', () => {
  // The names are fixed by the product (spec §6.2); which of them a body is
  // offered is its own actions, plus the fixed tools its template names.
  const known = new Set(Object.values(TEMPLATES).flatMap((b) => b.actions.map((a) => a.name)));
  known.add('set_reply_language');
  assert.deepEqual([...known].sort(),
    ['cruise', 'draw_card', 'move', 'play_sound', 'pose', 'set_reply_language', 'stop']);

  assert.deepEqual(namesOf(TOY), ['cruise', 'move', 'play_sound', 'set_reply_language', 'stop']);
  // A tarot reader and a pet do not speak in words (the pet at all), so they
  // are not offered the tool that writes `replyLang` — base 8553a2b's rule.
  assert.deepEqual(namesOf(TAROT), ['draw_card']);
  assert.deepEqual(namesOf(PET), ['play_sound', 'pose']);
  assert.deepEqual(namesOf(STILL), ['set_reply_language']);
});

test('play_sound offers exactly the four sounds', () => {
  assert.deepEqual(byName(TOY, 'play_sound').function.parameters.properties.name.enum,
    ['bark', 'yip', 'whimper', 'growl']);
});

test('move: steps maxItems 5, duration_ms has a minimum and NO maximum (spec §6.6)', () => {
  const params = byName(TOY, 'move').function.parameters;
  assert.deepEqual(params.required, ['steps']);
  assert.equal(params.properties.steps.maxItems, 5);

  const step = params.properties.steps.items;
  assert.deepEqual(step.required.sort(), ['drive', 'duration_ms', 'steer']);
  assert.deepEqual(step.properties.drive.enum, ['forward', 'backward']);
  assert.deepEqual(step.properties.steer.enum, ['left', 'right', 'straight']);
  assert.equal(step.properties.duration_ms.minimum, MIN_DURATION_MS);
  assert.equal(step.properties.duration_ms.maximum, undefined,
    'spec §6.6 removed the upper bound; safety comes from slicing, not from a cap');
});

test('drive has no "none" anywhere (spec §3.3)', () => {
  for (const name of ['move', 'cruise']) {
    const props = byName(TOY, name).function.parameters.properties;
    const drive = name === 'move' ? props.steps.items.properties.drive : props.drive;
    assert.ok(!drive.enum.includes('none'));
  }
});

test('set_reply_language: three values, including the auto escape hatch', () => {
  assert.deepEqual(byName(TOY, 'set_reply_language').function.parameters.properties.lang.enum,
    ['zh', 'en', 'auto']);
});

test('every tool description is written in English (spec §6.2)', () => {
  for (const body of Object.values(TEMPLATES)) {
    for (const tool of toolsOf(body)) {
      assert.ok(!/[一-鿿]/.test(JSON.stringify(tool)),
        `tool ${tool.function.name} contains CJK text`);
    }
  }
});

test('the prompt makes the robot the subject, not a car it drives', () => {
  // Reported from the real car: the model kept calling itself 小车 ("the little
  // car"). The only place it can learn what it is, is this prompt and these
  // four tool descriptions — and every one of them used to say "the car",
  // with the model cast as something that operates one. The product's whole
  // shell (docs/ui.md) is a creature with a face, and the wheels are its body.
  // "Robot" was the next wrong answer: a robot is still a machine, and a
  // machine does not get teased or run off. It is cast as alive.
  assert.match(SYSTEM_PROMPT, /You are a small living creature/);
  assert.match(SYSTEM_PROMPT, /You are not a robot or a machine/);
  assert.match(SYSTEM_PROMPT, /Never call yourself a car/);
  for (const body of Object.values(TEMPLATES)) {
    for (const tool of toolsOf(body)) {
      assert.ok(!/\bcars?\b/i.test(tool.function.description),
        `tool ${tool.function.name} still calls it a car`);
    }
  }
});

test('the prompt lets chat end in a movement, but only one that stops itself', () => {
  // Barked at twice, a creature runs off. The old "chatting: do not call a
  // tool" forbade exactly that. The bound that replaces it is not a length
  // (the model picks the durations) but an end: cruise runs until someone
  // says stop, and nobody asked it to move.
  assert.doesNotMatch(SYSTEM_PROMPT, /Do not call a tool/);
  assert.match(SYSTEM_PROMPT, /react with your body/);
  assert.match(SYSTEM_PROMPT, /never use `cruise` for one/);
});

test('the prompt asks for a changed reaction when the user repeats themselves', () => {
  // A few-shot script would be copied verbatim — bark, bark back, forever.
  // The example is phrased as "might", and the rule is to escalate or vary.
  assert.match(SYSTEM_PROMPT, /do not repeat your reaction/);
});

test('the system prompt states that calling a tool cannot be substituted for', () => {
  // Spec §6.8: since §6.3 stopped discarding `content`, this clause is the ONLY
  // defence against "sure, going forward now" with no tool call. It must be
  // phrased as subordination, not as a ban on talking.
  assert.match(SYSTEM_PROMPT, /MUST call a tool/);
  assert.match(SYSTEM_PROMPT, /does not substitute for calling it/);
});

test('the system prompt disarms its own language bias (spec §6.8)', () => {
  assert.match(SYSTEM_PROMPT, /same language the user spoke/);
  assert.match(SYSTEM_PROMPT, /written in\s+English; that is not a reason to answer in English/);
});

test('the system prompt forbids inventing a long duration instead of cruising', () => {
  assert.match(SYSTEM_PROMPT, /never invent a long duration/i);
});

test('buildSystemPrompt: replyLang null injects nothing', () => {
  assert.equal(buildSystemPrompt({ replyLang: null }), SYSTEM_PROMPT);
});

test('buildSystemPrompt: a recorded preference is injected', () => {
  const p = buildSystemPrompt({ replyLang: 'zh' });
  assert.match(p, /Always reply in Chinese, regardless of which language the user speaks\./);
});

test('buildSystemPrompt: no forbidden words are injected', () => {
  // The wake word is a coined name the robot cannot produce, so forbidding it
  // would cost naturalness for nothing (spec §6.8).
  assert.ok(!buildSystemPrompt({ replyLang: null }).includes('Never say'));
});

test('the prompt itself contains no keyword', () => {
  for (const keyword of KEYWORDS) {
    assert.ok(!SYSTEM_PROMPT.toLowerCase().includes(keyword));
  }
});

/** @param {string} name @param {any} args @param {string} [id] */
const call = (name, args, id = 'call_1') =>
  ({ id, name, args, rawArguments: JSON.stringify(args) });

test('validate: a well-formed move passes through untouched', () => {
  // A call becomes a Program: the action's name and the steps its arguments
  // expanded to, one `drive` per element and nothing reinterpreted.
  const r = validate([call('move', { steps: [{ drive: 'forward', steer: 'left', duration_ms: 600 }] })], TOY);
  assert.deepEqual(r.actions, [{
    name: 'move',
    steps: [{ verb: 'drive', args: { drive: 'forward', steer: 'left', ms: 600 } }],
  }]);
  assert.equal(r.dropped, 0);
});

test('validate: a huge duration is NOT clamped (spec §6.6)', () => {
  // Clamping fails silently in the worst direction: the car moves, but by an
  // amount you did not ask for and cannot see. Safety is the slicing loop's job.
  const r = validate([call('move', { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 60000 }] })], TOY);
  const a0 = /** @type {any} */ (r.actions[0]);
  assert.equal(a0.steps[0].args.ms, 60000);
  assert.equal(r.dropped, 0);
});

test('a move with no steps array is a drop, and says so', () => {
  // The shape a smaller model produces most often: it flattens the schema and
  // sends the step's fields at the top level. `raw` came out empty, the loop
  // never ran, and the turn was counted as ZERO drops — so the one number that
  // could have said "it tried and I refused" said nothing happened at all.
  const r = validate([call('move', { drive: 'forward', steer: 'straight', duration_ms: 600 })], TOY);
  assert.deepEqual(r.actions, []);
  assert.ok(r.hadMoveIntent, 'it was still a move');
  assert.equal(r.dropped, 1);
  assert.match(r.reasons.join('\n'), /steps/);
});

test('every drop carries a reason, because a silent drop cannot be debugged', () => {
  // Reported from the real car: "it reads the parameters out loud and then
  // does not move". Every path below produces exactly that — the sentence is
  // spoken, the action is not dispatched — and until now they were
  // indistinguishable from each other and from the model never calling a tool
  // at all.
  const tooShort = validate([call('move', { steps: [
    { drive: 'forward', steer: 'straight', duration_ms: 100 },
  ] })], TOY);
  assert.match(tooShort.reasons.join('\n'), /duration_ms/);

  const badEnum = validate([call('cruise', { drive: 'sideways', steer: 'straight' })], TOY);
  assert.match(badEnum.reasons.join('\n'), /cruise/);

  const unparsable = validate([
    { id: 'c1', name: 'move', args: null, rawArguments: '{"steps": [' },
  ], TOY);
  assert.match(unparsable.reasons.join('\n'), /JSON/i);

  const unknown = validate([call('fly', {})], TOY);
  assert.match(unknown.reasons.join('\n'), /fly/);
});

test('validate rule 1: a duration below the floor drops the step', () => {
  const r = validate([call('move', { steps: [
    { drive: 'forward', steer: 'straight', duration_ms: 100 },
    { drive: 'forward', steer: 'straight', duration_ms: 600 },
  ] })], TOY);
  const a0 = /** @type {any} */ (r.actions[0]);
  assert.equal(a0.steps.length, 1);
  assert.equal(a0.steps[0].args.ms, 600);
  assert.equal(r.dropped, 1);
});

test('validate rule 1: a non-integer duration drops the step', () => {
  const r = validate([call('move', { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600.5 }] })], TOY);
  assert.deepEqual(r.actions, []);
  assert.equal(r.dropped, 1);
});

test('validate rule 2: an unknown enum value drops the step', () => {
  const r = validate([call('move', { steps: [
    { drive: 'sideways', steer: 'straight', duration_ms: 600 },
    { drive: 'forward', steer: 'diagonally', duration_ms: 600 },
    { drive: 'forward', steer: 'straight', duration_ms: 600 },
  ] })], TOY);
  const a0 = /** @type {any} */ (r.actions[0]);
  assert.equal(a0.steps.length, 1);
  assert.equal(r.dropped, 2);
});

test('validate rule 2: drive "none" is rejected (spec §3.3)', () => {
  const r = validate([call('move', { steps: [{ drive: 'none', steer: 'left', duration_ms: 600 }] })], TOY);
  assert.deepEqual(r.actions, []);
});

test('validate rule 3: more than five steps are truncated, not rejected', () => {
  const steps = Array.from({ length: 8 }, () => ({ drive: 'forward', steer: 'straight', duration_ms: 400 }));
  const r = validate([call('move', { steps })], TOY);
  assert.equal(/** @type {any} */ (r.actions[0]).steps.length, 5);
});

test('validate rule 4: when every step dies, nothing is dispatched', () => {
  const r = validate([call('move', { steps: [{ drive: 'up', steer: 'straight', duration_ms: 10 }] })], TOY);
  assert.deepEqual(r.actions, []);
  assert.equal(r.hadMoveIntent, true, 'the caller needs to know a move was attempted');
});

test('validate: unparsable arguments drop the whole call', () => {
  const r = validate([{ id: 'call_1', name: 'move', args: null, rawArguments: '{"steps":[' }], TOY);
  assert.deepEqual(r.actions, []);
  assert.equal(r.hadMoveIntent, true);
});

test('validate: cruise and stop', () => {
  // A cruise is a drive that holds: the same verb, the same action, and the
  // word `hold` where a number of milliseconds would be.
  assert.deepEqual(validate([call('cruise', { drive: 'forward', steer: 'straight' })], TOY).actions,
    [{ name: 'cruise', steps: [{ verb: 'drive', args: { drive: 'forward', steer: 'straight', ms: 'hold' } }] }]);
  assert.deepEqual(validate([call('stop', {})], TOY).actions,
    [{ name: 'stop', steps: [{ verb: 'halt', args: {} }] }]);
  assert.deepEqual(validate([call('cruise', { drive: 'up', steer: 'straight' })], TOY).actions, []);
});

test('validate rule 5: set_reply_language never becomes an action (spec §6.2)', () => {
  const r = validate([call('set_reply_language', { lang: 'en' })], TOY);
  assert.deepEqual(r.actions, [], 'it writes config, it does not drive the car');
  assert.equal(r.replyLang, 'en');
});

test('validate rule 5: an unknown lang is ignored, config untouched', () => {
  const r = validate([call('set_reply_language', { lang: 'fr' })], TOY);
  assert.equal(r.replyLang, null);
});

test('validate: an unknown tool name is dropped', () => {
  assert.deepEqual(validate([call('launch_missiles', {})], TOY).actions, []);
});

test('validate: play_sound with a known name becomes a voice step', () => {
  const r = validate([{ id: 'a', name: 'play_sound', args: { name: 'bark' }, rawArguments: '' }], TOY);
  assert.deepEqual(r.actions, [{ name: 'play_sound', steps: [{ verb: 'voice', args: { clip: 'bark' } }] }]);
  assert.equal(r.hadMoveIntent, false);
});

test('validate: play_sound with an unknown name is dropped, with a reason', () => {
  const r = validate([{ id: 'a', name: 'play_sound', args: { name: 'moo' }, rawArguments: '' }], TOY);
  assert.deepEqual(r.actions, []);
  assert.match(r.reasons[0], /play_sound: rejected.*moo/);
});

test('the tools are the body actions, and then its own fixed tools', () => {
  // The list is read, not written: an action of one's own appears without an
  // edit here. The fixed config tool comes from the template's `fixedTools`,
  // so the advertised list is the body, whole.
  const body = resolveBody('none');
  body.actions = [{ ...body.actions[0], name: 'whistle', say: 'Whistle a note.' }];
  assert.deepEqual(toolsOf(body).map((t) => t.function.name), ['whistle', 'set_reply_language']);
  assert.equal(byName(body, 'whistle').function.description, 'Whistle a note.');
});

test('set_reply_language is reserved: bodyProblem says so, toolsOf skips the action', () => {
  const body = resolveBody('none');
  body.actions = [{ ...body.actions[0], name: 'set_reply_language' }];
  // The sentence belongs to `bodyProblem`, where a person can read it; the
  // tool list reserves the name instead of throwing where nobody sees the body.
  // The template's fixed tool is still offered, once, not twice.
  assert.match(bodyProblem(body) ?? '', /set_reply_language.*may not take its name/);
  assert.deepEqual(toolsOf(body).map((tool) => tool.function.name), ['set_reply_language']);
});

test('a rejected step says what the model sent and what was expected, word for word', () => {
  // The line the admin reads when the model gets a value wrong. It is the whole
  // reason a drop is a string and not a count, so it is pinned exactly.
  const r = validate([call('move', {
    steps: [
      { drive: 'sideways', steer: 'left', duration_ms: 600 },
      { drive: 'forward', steer: 'straight', duration_ms: 600 },
    ],
  })], TOY);
  assert.deepEqual(r.reasons, [
    'move: step rejected — {"drive":"sideways","steer":"left","duration_ms":600}; '
    + 'drive must be one of forward/backward, steer one of left/right/straight, '
    + 'duration_ms an integer >= 300',
  ]);
  // The step that could run still runs: one refusal does not cost the others.
  assert.equal(/** @type {any} */ (r.actions[0]).steps.length, 1);
  assert.equal(r.dropped, 1);
});

test('an action this body does not have is refused by the validator, in the old words', async () => {
  // The body gate is the body's own actions, and `validate` is where it is
  // applied: the reference catalogue still phrases the refusal — the sentence
  // the admin has been reading since a body became a config field — but never
  // makes the action executable. A name no body has is still "no such tool".
  const h = brainHarness({ id: 'none', reply: say('', [
    { id: 'd1', name: 'draw_card', args: {} },
  ]) });
  await h.brain.handle('抽一张牌');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, [], 'nothing is drawn and nothing is said');
  assert.match(h.traced.join('\n'), /dropped — draw: this body does not draw/);

  const unknown = validate([call('fly', {})], TOY);
  assert.deepEqual(unknown.reasons, ['fly: no such tool']);
});

test('a refused move keeps its count and its other steps', () => {
  // Partial success is the rule for a queue: two bad steps cost two, not four.
  const r = validate([call('move', {
    steps: [
      { drive: 'sideways', steer: 'straight', duration_ms: 600 },
      { drive: 'forward', steer: 'diagonally', duration_ms: 600 },
      { drive: 'forward', steer: 'straight', duration_ms: 600 },
    ],
  })], TOY);
  assert.equal(/** @type {any} */ (r.actions[0]).steps.length, 1);
  assert.equal(r.dropped, 2);
  assert.match(r.reasons[0], /^move: step rejected — \{"drive":"sideways"/);
  assert.match(r.reasons[1], /^move: step rejected — \{"drive":"forward","steer":"diagonally"/);
});

test('validate is where the body gate lives: no program for an action it lacks', () => {
  // `REFERENCE_ACTIONS` phrases the refusal; it does not authorise execution.
  // Before this, validate returned an executable draw for a body that cannot
  // draw and only the turn refused it.
  const r = validate([call('draw_card', {})], STILL);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.reasons, ['draw: this body does not draw']);
});

test('validate without a body authorises nothing but the fixed tool', () => {
  // A body is required. With none the body has no actions, so the reference
  // catalogue may phrase a refusal but may not hand back a program — the fixed
  // config tool is the only thing a caller with no turn can still run.
  const r = validate([
    call('draw_card', {}, 'c1'),
    call('set_reply_language', { lang: 'en' }, 'c2'),
  ]);
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.reasons, ['draw: this body does not draw']);
  assert.equal(r.replyLang, 'en');
});

test('hadMoveIntent means a drive verb, not the move capability a halt shares', () => {
  assert.equal(validate([call('stop', {})], TOY).hadMoveIntent, false,
    'a halt needs move, but a turn that only stops is not a failed move');
  assert.equal(validate([call('move', { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] })], TOY)
    .hadMoveIntent, true);
});

test('one walked array is judged once, even when two steps walk it', () => {
  // The shared checker called per `each` step counted the same bad element
  // twice: one refusal became two drops.
  const body = resolveBody('none');
  body.actions = [{
    name: 'double',
    label: { en: 'Double', zh: '两次' },
    say: 'Drive the same steps twice.',
    args: {
      type: 'object',
      required: ['steps'],
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            required: ['drive', 'steer', 'duration_ms'],
            properties: {
              drive: { enum: ['forward'] },
              steer: { enum: ['straight'] },
              duration_ms: { type: 'integer', minimum: MIN_DURATION_MS },
            },
          },
        },
      },
    },
    run: [
      { verb: 'drive', each: 'steps', args: { drive: '$each.drive', steer: '$each.steer', ms: '$each.duration_ms' } },
      { verb: 'drive', each: 'steps', args: { drive: '$each.drive', steer: '$each.steer', ms: '$each.duration_ms' } },
    ],
  }];
  const r = validate([call('double', { steps: [
    { drive: 'sideways', steer: 'straight', duration_ms: 600 },
    { drive: 'forward', steer: 'straight', duration_ms: 600 },
  ] })], body);
  assert.equal(r.reasons.length, 1, 'the shared element is refused once, not once per step');
  assert.match(r.reasons[0], /^double: step rejected/);
  assert.equal(/** @type {any} */ (r.actions[0]).steps.length, 2, 'the good element still runs both steps');
});

/**
 * A promise this test controls the settling of, so a test can prove
 * "X happened before the motion finished" instead of just "X happened before
 * Y in this array" — event order alone cannot distinguish an awaited
 * #dispatch from a fire-and-forget one when the fake resolves instantly
 * either way (see the review note on the test this exists for).
 * @returns {{ promise: Promise<void>, resolve: (value?: any) => void, reject: (reason: Error) => void }}
 */
function deferred() {
  /** @type {(value?: any) => void} */
  let resolve = () => {};
  /** @type {(reason: Error) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/**
 * The action a plugin body in these tests offers: a command step, not a verb
 * step. `point` is the command the body carries, so the brain's expansion —
 * not the action's — is what turns it into IO ops.
 * @type {import('../core/bodies.js').Action}
 */
const POINT_ARM = {
  name: 'point_arm',
  label: { en: 'Point the arm', zh: '抬手臂' },
  say: 'Point the arm at an angle in degrees.',
  args: {
    type: 'object',
    required: ['angle'],
    properties: { angle: { type: 'integer', minimum: 0, maximum: 180 } },
  },
  run: [{ command: 'point', args: { angle: '$angle' } }],
};

/** @param {{ id?: string, actions?: any[], reply?: any, replyMode?: 'tts' | 'clips', display?: any,
 *   caption?: (text: string | null) => void, gateMotion?: boolean, reflex?: any, holdSound?: boolean,
 *   commands?: any[] | null, resources?: any[] }} [opts] */
function brainHarness({ id = 'toy', actions, reply, replyMode, display, caption,
  gateMotion = false, reflex = null, holdSound = false,
  commands = null, resources = pointResources } = {}) {
  /** @type {any[]} */
  const events = [];
  // Only populated when gateMotion is true. Every move/cruise call then gets
  // its OWN gate, pushed here in call order, so a test can hold a motion open
  // and observe what happened while it was still running. Nothing resolves a
  // gate automatically — the test that asks for this is responsible for
  // calling .resolve() itself. gateMotion defaults to false, and every other
  // test's move/cruise still resolves on the next microtask exactly as
  // before — this is opt-in precisely so it cannot change what an unrelated
  // test observes (see the review note that added it).
  /** @type {Array<{ promise: Promise<void>, resolve: (value?: any) => void }>} */
  const motionGates = [];
  const executor = {
    /** @param {any} steps */
    async move(steps) {
      events.push({ op: 'move', steps });
      if (!gateMotion) return;
      const gate = deferred();
      motionGates.push(gate);
      await gate.promise;
    },
    /** @param {any} drive @param {any} steer */
    async cruise(drive, steer) {
      events.push({ op: 'cruise', drive, steer });
      if (!gateMotion) return;
      const gate = deferred();
      motionGates.push(gate);
      await gate.promise;
    },
    stop() { events.push({ op: 'stop' }); return Promise.resolve(); },
    /** @param {any} op */
    async io(op) { events.push({ op: 'io', args: op }); },
    /** @param {any} name */
    async pose(name) { events.push({ op: 'pose', name }); },
    /** @param {any} card */
    async draw(card) { events.push({ op: 'draw', card }); },
    async reveal() { events.push({ op: 'reveal' }); },
  };
  const llm = {
    /** @type {any[]} */
    calls: [],
    /** @param {any} messages @param {any} tools @param {any} _opts */
    async chat(messages, tools, _opts) {
      this.calls.push({ messages: structuredClone(messages), tools });
      const r = typeof reply === 'function' ? reply(this.calls.length) : reply;
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const tts = {
    /** @param {any} text @param {any} _opts */
    async speak(text, _opts) { events.push({ op: 'speak', text }); },
  };
  const earcon = (/** @type {any} */ name) => events.push({ op: 'earcon', name });
  // holdSound: every sound stays "playing" until the test resolves its gate —
  // the window in which somebody can hit the stop button mid-bark.
  /** @type {ReturnType<typeof deferred>[]} */
  const soundGates = [];
  const sound = async (/** @type {any} */ name) => {
    events.push({ op: 'sound', name });
    if (!holdSound) return;
    const gate = deferred();
    soundGates.push(gate);
    await gate.promise;
  };
  /** @type {{ lang: 'en' | 'zh', replyLang: 'en' | 'zh' | null, bargeIn: boolean, reply?: 'tts' | 'clips',
   *   body: { id: string, actions?: any[], display?: any } }} */
  const config = { lang: 'zh', replyLang: null, bargeIn: true, body: { id } };
  // A body of one's own: its actions replace the template's, exactly as the
  // admin writes them (config.body.actions).
  if (actions) config.body.actions = actions;
  // A display override travels the way the admin saves it: on `config.body`.
  if (display) config.body.display = display;
  if (replyMode) config.reply = replyMode;
  // A plugin body is registered by id, the way the loader does it: commands and
  // resources live on the body, so `resolveBody` has to find it there.
  if (commands) {
    const body = pluginBody({ id, commands, resources });
    body.actions = [structuredClone(POINT_ARM)];
    registerPlugins({ [id]: body });
  }
  /** @type {Array<'en' | 'zh' | null>} */
  const langChanges = [];
  /** @type {Array<[string, string]>} */
  const faults = [];
  /** @type {string[]} */
  const traced = [];
  return { events, executor, llm, tts, config, motionGates, soundGates, langChanges, faults, traced,
    brain: new Brain({
      // A plugin's id is not one of the template `BodyId`s the config type
      // names, and this harness is how a plugin body reaches a turn.
      llm, executor, tts, earcon, sound, config: /** @type {any} */ (config), reflex,
      onReplyLangChange: (lang) => langChanges.push(lang),
      onFault: (part, err) => faults.push([part, err.message]),
      trace: (line) => traced.push(line),
      ...(caption ? { caption } : {}),
    }) };
}

/** Make the fake TTS reject, the way a 401 or a timeout does. */
const breakVoice = (/** @type {any} */ h, /** @type {string} */ why) => {
  h.tts.speak = async () => { throw new Error(why); };
};

/** @param {any} content @param {any[]} [tool_calls] */
const say = (content, tool_calls) => ({
  text: content ?? '',
  toolCalls: (tool_calls ?? []).map((c) => ({ ...c, rawArguments: JSON.stringify(c.args) })),
  rawMessage: { role: 'assistant', content, ...(tool_calls ? { tool_calls: tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}) },
});

test('a plugin command reaches the executor as an IO op', async () => {
  const h = brainHarness({ id: 'my-servo', commands: [pointCommand], reply: say('好了。', [
    { id: 't1', name: 'point_arm', args: { angle: 90 } },
  ]) });
  await h.brain.handle('把手臂抬到 90 度');
  assert.deepEqual(h.events.filter((e) => e.op === 'io'),
    [{ op: 'io', args: { op: 'pwm', args: { pin: 5, us: 1450 }, safe: 0, timeoutMs: 500 } }]);
  assert.deepEqual(h.events.at(-1), { op: 'speak', text: '好了。' });
});

test('a returning command gives the model the pin value, and the answer is spoken', async (t) => {
  // The point of a `returns` command: read a value and use it. The second LLM
  // request has to contain the level, or the model is guessing.
  registerPlugins({
    'my-reader': pluginBody({ id: 'my-reader', commands: [isPressedCommand], resources: readResources }),
  });
  t.after(() => registerPlugins({}));
  const h = brainHarness({
    id: 'my-reader',
    actions: [structuredClone(PRESSED_ACTION)],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'pressed', args: {} }])
      : say('按钮是按下的。')),
  });
  /** @type {any} */ (h.executor).io = async (/** @type {any} */ op) => {
    h.events.push({ op: 'io', args: op });
    return 1;
  };

  await h.brain.handle('按钮按下了吗');
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op === 'io'),
    [{ op: 'io', args: { op: 'pin.read', args: { pin: 4 }, timeoutMs: 50 } }]);
  assert.equal(h.llm.calls.length, 2, 'the model reads the value, then answers');
  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  assert.equal(tool.content, '1', 'the tool result is the read value as JSON');
  assert.deepEqual(h.events.filter((e) => e.op === 'speak'), [{ op: 'speak', text: '按钮是按下的。' }]);
});

test('a write-then-read command runs both ops, and the model gets the read', async (t) => {
  // A `returns` command may do work before its read (one read, last). Only the
  // first op used to be sent, so the model was handed `null` for a legal shape.
  /** @type {import('../core/io-program.js').Command} */
  const armThenRead = {
    name: 'arm_and_read',
    args: { type: 'object', properties: {} },
    timeoutMs: 500,
    returns: true,
    run: [
      { op: 'pin.write', args: { pin: 'sig', level: 1 } },
      { op: 'pin.read', args: { pin: 'button' } },
    ],
  };
  registerPlugins({
    'my-reader': pluginBody({ id: 'my-reader', commands: [armThenRead], resources: readResources }),
  });
  t.after(() => registerPlugins({}));
  const h = brainHarness({
    id: 'my-reader',
    actions: [{
      name: 'arm',
      label: { en: 'Arm and read', zh: '上电再读' },
      say: 'Power the output, then read the button.',
      args: { type: 'object', properties: {} },
      run: [{ command: 'arm_and_read' }],
      returns: true,
    }],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'arm', args: {} }])
      : say('按钮是按下的。')),
  });
  /** @type {any} */ (h.executor).io = async (/** @type {any} */ op) => {
    h.events.push({ op: 'io', args: op });
    return op.op === 'pin.read' ? 1 : undefined;
  };

  await h.brain.handle('上电，然后看看按钮');
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op === 'io').map((e) => e.args.op),
    ['pin.write', 'pin.read'], 'both ops run, in the command’s order');
  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  assert.equal(tool.content, '1', 'the result is the read, not null');
});

/**
 * The BME280's three reads as raw bytes: the datasheet's worked temperature and
 * pressure example, with H1, plus the humidity calibration. 26 bytes is the
 * 0x88..0xA1 block and 7 bytes is the separate 0xE1..0xE7 block.
 * @returns {{ calibration: number[], humidity: number[], sample: number[] }}
 */
function bme280Bytes() {
  const calibration = new Array(26).fill(0);
  /** @param {number} at @param {number} value */
  const u16 = (at, value) => {
    calibration[at] = value & 0xff;
    calibration[at + 1] = (value >> 8) & 0xff;
  };
  u16(0, 27504); u16(2, 26435); u16(4, -1000);
  u16(6, 36477); u16(8, -10685); u16(10, 3024); u16(12, 2855);
  u16(14, 140); u16(16, -7); u16(18, 15500); u16(20, -14600); u16(22, 6000);
  calibration[25] = 75;
  const humidity = new Array(7).fill(0);
  humidity[0] = 362 & 0xff; // H2 LSB first
  humidity[1] = (362 >> 8) & 0xff;
  humidity[2] = 0; // H3
  humidity[3] = 313 >> 4; // H4 msb
  humidity[4] = ((50 & 0x0f) << 4) | (313 & 0x0f); // H5 lsb | H4 lsb
  humidity[5] = 50 >> 4; // H5 msb
  humidity[6] = 30; // H6
  const pressure = 415148;
  const temperature = 519888;
  return {
    calibration,
    humidity,
    sample: [
      (pressure >> 12) & 0xff, (pressure >> 4) & 0xff, (pressure & 0x0f) << 4,
      (temperature >> 12) & 0xff, (temperature >> 4) & 0xff, (temperature & 0x0f) << 4,
      128, 0,
    ],
  };
}

test('a returning read with a driver hands the model the decoded reading', async (t) => {
  // Two reads are one program: calibration first, then the measurement. The
  // driver names the whole program's result, and the wire never carries the
  // hint — the specimen is still raw bytes.
  const env = { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118, driver: 'bme280' };
  /** @type {import('../core/io-program.js').Command} */
  const readEnv = {
    name: 'read_env', timeoutMs: 900, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: 26 } },
      { op: 'i2c.write', args: { target: 'env', write: [0xf7] } },
      { op: 'i2c.read', args: { target: 'env', read: 8 } },
    ],
  };
  registerPlugins({
    'env-reader': pluginBody({ id: 'env-reader', commands: [readEnv], resources: [env] }),
  });
  t.after(() => registerPlugins({}));
  const h = brainHarness({
    id: 'env-reader',
    actions: [{
      name: 'read_env',
      label: { en: 'Read the environment', zh: '读环境' },
      say: 'Read the temperature, pressure and humidity.',
      args: { type: 'object', properties: {} },
      run: [{ command: 'read_env' }],
      returns: true,
    }],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'read_env', args: {} }])
      : say('二十五度。')),
  });
  const { calibration, sample } = bme280Bytes();
  /** @type {any[]} */
  const sent = [];
  (/** @type {any} */ (h.executor)).io = async (/** @type {any} */ op) => {
    sent.push(op);
    return op.op === 'i2c.read' ? (op.args.read === 26 ? calibration : sample) : undefined;
  };

  await h.brain.handle('读一下环境');
  await flushMicrotasks();

  assert.deepEqual(sent.map((op) => op.op), ['i2c.write', 'i2c.read', 'i2c.write', 'i2c.read'],
    'both inspections and both reads run, in the command’s order');
  assert.ok(sent.every((op) => !Object.hasOwn(op, 'decode')),
    'the driver hint is stripped before the wire');
  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  const reading = JSON.parse(tool.content);
  assert.equal(Number(reading.temperatureC.toFixed(2)), 25.08, 'the result is the decoded reading');
  assert.ok(reading.pressureHpa > 900 && reading.pressureHpa < 1100);
  assert.equal(reading.humidityPct, null, 'a 26-byte calibration has no humidity block');
});

test('a returning read with three blocks gives the driver every read value in order', async (t) => {
  // Humidity is a third read: 0x88 (26 bytes), 0xE1 (7), 0xF7 (8). The driver
  // sees all three values as one list, and its answer is the model's result.
  const env = { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118, driver: 'bme280' };
  /** @type {import('../core/io-program.js').Command} */
  const readEnv = {
    name: 'read_env', timeoutMs: 900, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: 26 } },
      { op: 'i2c.write', args: { target: 'env', write: [0xe1] } },
      { op: 'i2c.read', args: { target: 'env', read: 7 } },
      { op: 'i2c.write', args: { target: 'env', write: [0xf7] } },
      { op: 'i2c.read', args: { target: 'env', read: 8 } },
    ],
  };
  registerPlugins({
    'env-reader': pluginBody({ id: 'env-reader', commands: [readEnv], resources: [env] }),
  });
  t.after(() => registerPlugins({}));
  const h = brainHarness({
    id: 'env-reader',
    actions: [{
      name: 'read_env',
      label: { en: 'Read the environment', zh: '读环境' },
      say: 'Read the temperature, pressure and humidity.',
      args: { type: 'object', properties: {} },
      run: [{ command: 'read_env' }],
      returns: true,
    }],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'read_env', args: {} }])
      : say('二十五度，湿度七成。')),
  });
  const { calibration, humidity, sample } = bme280Bytes();
  /** @type {any[]} */
  const sent = [];
  (/** @type {any} */ (h.executor)).io = async (/** @type {any} */ op) => {
    sent.push(op);
    if (op.op !== 'i2c.read') return undefined;
    if (op.args.read === 26) return calibration;
    if (op.args.read === 7) return humidity;
    return sample;
  };

  await h.brain.handle('读一下环境');
  await flushMicrotasks();

  assert.deepEqual(sent.filter((op) => op.op === 'i2c.read').map((op) => op.args.read), [26, 7, 8],
    'the three reads reach the wire in the command’s order');
  assert.ok(sent.every((op) => !Object.hasOwn(op, 'decode')));
  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  const reading = JSON.parse(tool.content);
  assert.equal(Number(reading.temperatureC.toFixed(2)), 25.08);
  assert.equal(Number(reading.humidityPct.toFixed(2)), 70.36);
});

test('a driver that refuses the bytes is the tool result, not a dead turn', async (t) => {
  // The program has the right static shape, but the body answers with bytes
  // that are not a sample. The driver's sentence becomes the result the model
  // reads, exactly like a handler that throws.
  const env = { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118, driver: 'bme280' };
  /** @type {import('../core/io-program.js').Command} */
  const readOne = {
    name: 'read_one', timeoutMs: 300, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: 26 } },
      { op: 'i2c.write', args: { target: 'env', write: [0xf7] } },
      { op: 'i2c.read', args: { target: 'env', read: 8 } },
    ],
  };
  registerPlugins({
    'env-reader': pluginBody({ id: 'env-reader', commands: [readOne], resources: [env] }),
  });
  t.after(() => registerPlugins({}));
  const h = brainHarness({
    id: 'env-reader',
    actions: [{
      name: 'read_one',
      label: { en: 'Read the environment', zh: '读环境' },
      say: 'Read the environment.',
      args: { type: 'object', properties: {} },
      run: [{ command: 'read_one' }],
      returns: true,
    }],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'read_one', args: {} }])
      : say('读不了。')),
  });
  (/** @type {any} */ (h.executor)).io = async () => [1, 2, 3, 4, 5, 6, 7, 8];

  await h.brain.handle('读一下环境');
  await flushMicrotasks();

  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  assert.match(tool.content, /^error: bme280 needs a 26-byte calibration, an optional 7-byte humidity calibration, and 8 data bytes$/);
  assert.deepEqual(h.events.filter((e) => e.op === 'speak'), [{ op: 'speak', text: '读不了。' }]);
});

test('a returning read without a driver hands the model the read values in order', async (t) => {
  // No decoder means no invented engineering value: the model gets exactly the
  // bytes the body sent, in the order the program read them.
  const raw = { kind: 'i2c', name: 'raw', sda: 8, scl: 9, address: 119 };
  /** @type {import('../core/io-program.js').Command} */
  const readRaw = {
    name: 'read_raw', timeoutMs: 300, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'raw', write: [0x00] } },
      { op: 'i2c.read', args: { target: 'raw', read: 2 } },
      { op: 'i2c.write', args: { target: 'raw', write: [0x02] } },
      { op: 'i2c.read', args: { target: 'raw', read: 3 } },
    ],
  };
  registerPlugins({
    'raw-reader': pluginBody({ id: 'raw-reader', commands: [readRaw], resources: [raw] }),
  });
  t.after(() => registerPlugins({}));
  const h = brainHarness({
    id: 'raw-reader',
    actions: [{
      name: 'read_raw',
      label: { en: 'Read raw bytes', zh: '读原始字节' },
      say: 'Read the device’s raw bytes.',
      args: { type: 'object', properties: {} },
      run: [{ command: 'read_raw' }],
      returns: true,
    }],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'read_raw', args: {} }])
      : say('读到了。')),
  });
  /** @type {any[]} */
  const sent = [];
  (/** @type {any} */ (h.executor)).io = async (/** @type {any} */ op) => {
    sent.push(op);
    return op.args.read === 2 ? [1, 2] : [3, 4, 5];
  };

  await h.brain.handle('读原始字节');
  await flushMicrotasks();

  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  assert.equal(tool.content, JSON.stringify([[1, 2], [3, 4, 5]]));
  assert.ok(sent.every((op) => !Object.hasOwn(op, 'decode')));
});

test('a read that fails is a result the model reads, not a failed turn', async (t) => {  registerPlugins({
    'my-reader': pluginBody({ id: 'my-reader', commands: [isPressedCommand], resources: readResources }),
  });
  t.after(() => registerPlugins({}));
  const h = brainHarness({
    id: 'my-reader',
    actions: [structuredClone(PRESSED_ACTION)],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'pressed', args: {} }])
      : say('按钮没接上。')),
  });
  h.executor.io = async () => { throw new Error('timeout'); };

  await h.brain.handle('按钮按下了吗');
  await flushMicrotasks();

  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  assert.equal(tool.content, 'error: timeout');
  assert.deepEqual(h.events.filter((e) => e.op === 'speak'), [{ op: 'speak', text: '按钮没接上。' }]);
  assert.deepEqual(h.faults, [], 'an IO refusal is the tool result, not a fault');
});


test('an IO rejection is traced, and stops the command before its next op', async () => {
  // A command is whole or nothing on the wire: the op after the failed write is
  // not sent, and the failure is a line in the trace rather than a rejection
  // out of the unawaited dispatch (which would be an unhandled rejection).
  const twoOps = { ...pointCommand, run: [...pointCommand.run, ...structuredClone(pointCommand.run)] };
  const h = brainHarness({ id: 'my-servo-two', commands: [twoOps], reply: say('好了。', [
    { id: 't1', name: 'point_arm', args: { angle: 90 } },
  ]) });
  let writes = 0;
  h.executor.io = async () => { writes++; throw new Error('usb write failed'); };

  await h.brain.handle('把手臂抬到 90 度');
  await flushMicrotasks();

  assert.equal(writes, 1, 'the second op runs only if the first one resolved');
  assert.ok(h.traced.includes('[turn] io failed — usb write failed'), h.traced.join('\n'));
  assert.deepEqual(h.events.filter((e) => e.op === 'speak'), [{ op: 'speak', text: '好了。' }],
    'a failed write is not a second apology');
});

test('a turn that narrates the move instead of calling it leaves a trace', async () => {
  // The reported symptom, written down: the model says the parameters out loud
  // and calls nothing. On screen this is indistinguishable from an ordinary
  // chat reply — no error earcon fires, because nothing was refused — and the
  // car is equally silent about it. The trace is the only place the difference
  // exists, so it is the only place that can be tested.
  const h = brainHarness({ reply: say('Going forward for 600 milliseconds.') });
  await h.brain.handle('往前走');

  assert.deepEqual(h.events.filter((e) => e.op === 'move'), [], 'it did not move');
  assert.match(h.traced.join('\n'), /calls \[\]/,
    'the trace must say the model called nothing');
});

test('a refused call is traced with the field that was refused', async () => {
  const h = brainHarness({ reply: say('Just a nudge.', [
    { id: 'c1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 50 }] } },
  ]) });
  await h.brain.handle('往前走一点点');

  assert.deepEqual(h.events.filter((e) => e.op === 'move'), []);
  assert.match(h.traced.join('\n'), /dropped — move: step rejected.*duration_ms/s);
});

test('handle: pure chat speaks and drives nothing', async () => {
  const h = brainHarness({ reply: say('北京是中国的首都。') });
  await h.brain.handle('中国的首都是哪');
  assert.deepEqual(h.events, [{ op: 'speak', text: '北京是中国的首都。' }]);
});

test('handle: a sound-only reply plays it and does not beep done', async () => {
  // done means "an instruction for the car ran"; a bark is its own answer.
  const h = brainHarness({ reply: say('', [{ id: 's1', name: 'play_sound', args: { name: 'yip' } }]) });
  await h.brain.handle('好乖');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, [{ op: 'sound', name: 'yip' }]);
});

test('handle: a sound then a move run in order, and done still beeps for the move', async () => {
  const steps = [{ drive: 'backward', steer: 'left', duration_ms: 600 }];
  const h = brainHarness({ reply: say('', [
    { id: 's1', name: 'play_sound', args: { name: 'bark' } },
    { id: 'm1', name: 'move', args: { steps } },
  ]) });
  await h.brain.handle('汪汪');
  await new Promise((r) => setTimeout(r, 0));
  // #dispatch's loop runs synchronously up to its first await, so the sound
  // starts before handle() reaches the done beep; the move waits for the sound.
  assert.deepEqual(h.events, [
    { op: 'sound', name: 'bark' },
    { op: 'earcon', name: 'done' },
    { op: 'move', steps },
  ]);
});

test('handle: a move dispatches, beeps, and does NOT wait for the car to finish', async () => {
  // A pure event-order assertion cannot tell an awaited #dispatch from a
  // fire-and-forget one when the fake executor resolves on the very next
  // microtask regardless — the order comes out the same either way. This test
  // instead holds the motion open (via an unresolved gate) and checks that
  // handle() returns, and that 'done' and the spoken reply have already
  // landed, WHILE that gate is still pending. That is the one thing an
  // awaited #dispatch cannot produce: it would block handle() on the gate,
  // which nothing here ever resolves until after the assertions below.
  const h = brainHarness({ gateMotion: true, reply: say('挪一下，好嘞。', [
    { id: 'c1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
  ]) });

  const handlePromise = h.brain.handle('往前走');

  // Race handle() against a short real timer instead of awaiting it directly:
  // if #dispatch awaits the motion, handle() cannot resolve before the gate
  // does, and the gate is only resolved further down — so this race would
  // time out and fail here, cleanly, instead of hanging the suite.
  const winner = await Promise.race([
    handlePromise.then(() => 'handle'),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 100)),
  ]);
  assert.equal(winner, 'handle',
    'handle() must return without waiting for the car to finish moving (spec §6.3, §6.6)');

  assert.equal(h.motionGates.length, 1, 'the fake executor.move must have been invoked exactly once');

  // Confirm, directly, that the gate really is still pending at this point —
  // not merely that handle() happened to return first.
  const stillPending = await Promise.race([
    h.motionGates[0].promise.then(() => false),
    Promise.resolve(true),
  ]);
  assert.equal(stillPending, true, 'the motion must still be running when done/speak fire');

  assert.deepEqual(h.events, [
    { op: 'move', steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] },
    { op: 'earcon', name: 'done' },
    { op: 'speak', text: '挪一下，好嘞。' },
  ]);

  // Let the motion "finish" now, and confirm that doesn't break anything.
  h.motionGates[0].resolve();
  await handlePromise;
});

/** Let a fire-and-forget dispatch chain run to its next await. */
const flushMicrotasks = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test('handle: a turn with move AND stop dispatches the stop and nothing else (spec §4.4)', async () => {
  // Providers do emit parallel tool calls, whatever spec §6.2 prefers. The
  // dispatch loop used to start every action without awaiting the previous
  // one, and executor.move() runs synchronously all the way to transferOut, so
  // this turn put a full second of forward bytes on the bus BEFORE the purge —
  // the car drove for a second on a turn that contained "stop".
  const h = brainHarness({ gateMotion: true, reply: say('好，那就不动了。', [
    { id: 'c1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 5000 }] } },
    { id: 'c2', name: 'stop', args: {} },
  ]) });

  await h.brain.handle('往前开 —— 算了，别动');
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op !== 'earcon' && e.op !== 'speak'),
    [{ op: 'stop' }], 'the stop must be the ONLY thing dispatched');
  assert.equal(h.motionGates.length, 0, 'no motion may be started at all');
});

test('handle: actions run one at a time, so the second cannot outrun the first', async () => {
  // Sequencing is what makes the stop above reach the wire first; it has to
  // hold for the general case too, or the ordering guarantee is accidental.
  const h = brainHarness({ gateMotion: true, reply: say(null, [
    { id: 'c1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
    { id: 'c2', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
  ]) });

  await h.brain.handle('往前挪一下，然后一直开');
  await flushMicrotasks();
  assert.equal(h.motionGates.length, 1,
    'the cruise must not start while the move is still running');
  assert.deepEqual(h.events.filter((e) => e.op === 'cruise'), []);

  h.motionGates[0].resolve();
  await flushMicrotasks();
  assert.deepEqual(h.events.filter((e) => e.op === 'cruise'),
    [{ op: 'cruise', drive: 'forward', steer: 'straight' }]);
});

test('two drive steps are one executor.move, so a later stop cannot leave a queued step', async () => {
  // Reproduced in review: dispatching each step separately made a two-step
  // `move` two executor calls. A stop from the NEXT turn cancelled only the
  // first; when that call resolved, this turn's loop woke up and ran the
  // queued second step inside the stop's turn — move:left → stop → move:right.
  // The gates here are the controlled clock: the first motion is held open
  // while the next turn sends its stop, then released by hand.
  const steps = [
    { drive: 'forward', steer: 'left', duration_ms: 600 },
    { drive: 'forward', steer: 'right', duration_ms: 600 },
  ];
  const h = brainHarness({ gateMotion: true, reply: (/** @type {number} */ n) => (n === 1
    ? say('', [{ id: 'm1', name: 'move', args: { steps } }])
    : say('', [{ id: 'c1', name: 'stop', args: {} }])) });

  await h.brain.handle('left, then right');
  await flushMicrotasks();
  const moved = h.events.filter((e) => e.op === 'move');
  assert.equal(moved.length, 1, 'both steps go in one call');
  assert.deepEqual(moved[0].steps, steps);

  await h.brain.handle('stop');
  h.motionGates[0].resolve();
  await flushMicrotasks();
  assert.equal(h.events.filter((e) => e.op === 'move').length, 1,
    'the second step must not run after the stop');
});

test('a cancelled turn does not resume when its motion ends', async () => {
  // Reproduced: `[move, cruise]`, the move waits, `cancel()`; the next turn
  // sends `stop`; the move's gate is released and the old loop — whose
  // cancellation check sat BEFORE the flush — went on to cruise. The check now
  // happens after every await and before every command.
  const h = brainHarness({ gateMotion: true, reply: (/** @type {number} */ n) => (n === 1
    ? say('', [
      { id: 'm1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
      { id: 'c1', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
    ])
    : say('', [{ id: 'c2', name: 'stop', args: {} }])) });

  await h.brain.handle('forward, then keep going');
  await flushMicrotasks();
  assert.equal(h.events.filter((e) => e.op === 'move').length, 1);

  h.brain.cancel();
  await h.brain.handle('stop');
  h.motionGates[0].resolve();
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op !== 'earcon' && e.op !== 'speak').map((e) => e.op),
    ['move', 'stop'], 'the cancelled turn must not send its next step');
});

test('a speak-only turn does not take the body from a live queue', async () => {
  // The generation used to bump at the start of every turn, so a turn that
  // only spoke killed the cruise waiting behind a move: `move → cruise` became
  // `move`. It is the command that takes the body, not the turn.
  const h = brainHarness({ gateMotion: true, reply: (/** @type {number} */ n) => (n === 1
    ? say('', [
      { id: 'm1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
      { id: 'c1', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
    ])
    : say('A pleasant afternoon.')) });

  await h.brain.handle('forward, then keep going');
  await flushMicrotasks();
  await h.brain.handle('nice day');
  h.motionGates[0].resolve();
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op === 'cruise'),
    [{ op: 'cruise', drive: 'forward', steer: 'straight' }],
    'the queued cruise must survive a turn that only speaks');
});

for (const bark of ['invalid', 'pending', 'failing']) {
  test(`dispatch with ${bark} bark: only sending the move takes over`, async () => {
    const first = [{ drive: 'forward', steer: 'straight', duration_ms: 600 }];
    const second = [{ drive: 'backward', steer: 'straight', duration_ms: 600 }];
    const h = brainHarness({ gateMotion: true, holdSound: true, reply: (/** @type {number} */ n) => (n === 1
      ? say('', [
        { id: 'm1', name: 'move', args: { steps: first } },
        { id: 'c1', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
      ])
      : say('', [
        { id: 's1', name: 'play_sound', args: { name: bark === 'invalid' ? 'moo' : 'bark' } },
        { id: 'm2', name: 'move', args: { steps: second } },
      ])) });
    const commands = () => h.events.filter((e) => e.op === 'move' || e.op === 'cruise');
    const firstMove = { op: 'move', steps: first };
    const secondMove = { op: 'move', steps: second };
    const cruise = { op: 'cruise', drive: 'forward', steer: 'straight' };

    await h.brain.handle('forward, then keep going');
    await h.brain.handle('bark, then back up');
    if (bark === 'invalid') {
      assert.match(h.traced.join('\n'), /play_sound: rejected.*moo/);
      assert.deepEqual(commands(), [firstMove, secondMove]);
      h.motionGates[0].resolve();
      await flushMicrotasks();
      assert.deepEqual(commands(), [firstMove, secondMove]);
    } else {
      assert.deepEqual(commands(), [firstMove]);
      if (bark === 'failing') {
        h.soundGates[0].reject(new Error('playback failed'));
        await flushMicrotasks();
        assert.ok(h.events.some((e) => e.op === 'earcon' && e.name === 'error'));
      }
      h.motionGates[0].resolve();
      await flushMicrotasks();
      assert.deepEqual(commands(), [firstMove, cruise], 'the queued cruise survives until a new command is sent');
      if (bark === 'pending') {
        h.soundGates[0].resolve();
        await flushMicrotasks();
        assert.deepEqual(commands(), [firstMove, cruise, secondMove]);
      }
    }
    h.motionGates.forEach((gate) => gate.resolve());
  });
}

test('a later turn that sends stop kills the queued cruise', async () => {
  // The counterpart: `[move, cruise]` waiting behind a gate, then a stop from
  // another turn. The stop is a command, so it takes the body and the cruise
  // must not follow it.
  const h = brainHarness({ gateMotion: true, reply: (/** @type {number} */ n) => (n === 1
    ? say('', [
      { id: 'm1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
      { id: 'c1', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
    ])
    : say('', [{ id: 'c2', name: 'stop', args: {} }])) });

  await h.brain.handle('forward, then keep going');
  await flushMicrotasks();
  await h.brain.handle('stop');
  h.motionGates[0].resolve();
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op !== 'earcon' && e.op !== 'speak').map((e) => e.op),
    ['move', 'stop'], 'the stop takes the body and voids the cruise');
});

test('a later turn takes the body even when the old one was never cancelled', async () => {
  // The signal cannot see this: nobody pressed stop, a new turn simply began.
  // The new turn's stop is the command that takes the body, so a bark queued
  // behind a move must not land after it.
  const h = brainHarness({ gateMotion: true, reply: (/** @type {number} */ n) => (n === 1
    ? say('', [
      { id: 'm1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
      { id: 's1', name: 'play_sound', args: { name: 'bark' } },
    ])
    : say('', [{ id: 'c2', name: 'stop', args: {} }])) });

  await h.brain.handle('forward, then bark');
  await flushMicrotasks();
  await h.brain.handle('stop');
  h.motionGates[0].resolve();
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op !== 'earcon' && e.op !== 'speak').map((e) => e.op),
    ['move', 'stop'], 'the stale step must not run inside the new turn');
});

test('a pose the model put after a hold is dropped, not lifted in front of it', async () => {
  // The order today's dispatch had: truncate at the cruise FIRST, then move
  // poses to the front. A step-level flatten that partitions poses first keeps
  // a pose queued behind a hold, which is a step the old code dropped — and a
  // hold has no end of its own, so anything behind it would run in a stale turn.
  const pose = PET.actions.find((/** @type {any} */ a) => a.name === 'pose');
  const h = brainHarness({
    actions: [...TOY.actions, pose],
    reply: say('', [
      { id: 'c1', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
      { id: 'p1', name: 'pose', args: { name: 'sit' } },
    ]),
  });

  await h.brain.handle('keep going, then sit');
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op !== 'earcon'), [
    { op: 'cruise', drive: 'forward', steer: 'straight' },
  ], 'the pose is behind the hold and gone');
});

test('a halt that expands to nothing does not swallow the turn', async () => {
  // The halt check read the action's DEFINITION, so a stop whose `each` list is
  // empty still counted: `draw_card + brake([])` neither drew nor stopped. It
  // is decided from the same expanded steps dispatch sees now.
  const brake = {
    name: 'brake',
    label: { en: 'Brake', zh: '刹' },
    say: 'Stop for the listed beats.',
    args: {
      type: 'object',
      properties: { until: { type: 'array', maxItems: 3, items: { type: 'integer' } } },
    },
    run: [{ verb: 'halt', each: 'until', args: {} }],
  };
  const draw = TAROT.actions.find((/** @type {any} */ a) => a.name === 'draw_card');
  const h = brainHarness({
    actions: [draw, brake],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [
        { id: 'd1', name: 'draw_card', args: {} },
        { id: 'b1', name: 'brake', args: { until: [] } },
      ])
      : say('The card says wait.')),
  });

  await h.brain.handle('draw, then brake for nothing');

  assert.equal(h.events.filter((e) => e.op === 'draw').length, 1, 'the draw is not withheld');
  assert.deepEqual(h.events.filter((e) => e.op === 'stop'), [], 'and nothing halts');
  assert.equal(h.llm.calls.length, 2, 'the model reads the card');

  // The complement: a halt the program really expands to still takes the turn.
  const g = brainHarness({
    actions: [draw, brake],
    reply: say('', [
      { id: 'd1', name: 'draw_card', args: {} },
      { id: 'b1', name: 'brake', args: { until: [1] } },
    ]),
  });
  await g.brain.handle('draw, then brake');
  assert.deepEqual(g.events.filter((e) => e.op === 'draw'), [], 'a legal halt wins over the draw');
  assert.deepEqual(g.events.filter((e) => e.op === 'stop'), [{ op: 'stop' }]);
});

test('steps are sorted, not programs: a bark beats a pose+hold that used to go first', async () => {
  // `[bark, pose+hold]` used to dispatch the whole pose program first, which
  // put the bark behind a hold — a step with no end of its own. The flatten
  // sorts the steps: pose first (its verb says so), then the bark, and the hold
  // last.
  const guard = {
    name: 'guard',
    label: { en: 'Guard', zh: '看守' },
    say: 'Sit, then hold ground.',
    args: { type: 'object', properties: {} },
    run: [
      { verb: 'pose', args: { pose: 'sit' } },
      { verb: 'drive', args: { drive: 'forward', steer: 'straight', ms: 'hold' } },
    ],
  };
  const h = brainHarness({
    actions: [...TOY.actions, guard],
    reply: say('', [
      { id: 's1', name: 'play_sound', args: { name: 'bark' } },
      { id: 'g1', name: 'guard', args: {} },
    ]),
  });
  await h.brain.handle('sit and guard');
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op !== 'earcon'), [
    { op: 'pose', name: 'sit' },
    { op: 'sound', name: 'bark' },
    { op: 'cruise', drive: 'forward', steer: 'straight' },
  ]);
});

test('handle: a cruise ends its turn — what follows is dropped, not deferred', async () => {
  // executor.cruise() has no end condition of its own: it resolves only when
  // something else bumps the generation. So an action awaited behind it is not
  // merely delayed — it runs inside a LATER turn and preempts whatever is live
  // then. Gating the cruise here and resolving it by hand is what that
  // generation bump looks like from in here; the move must still never run.
  // The default fake cruise returns immediately, which is exactly why this
  // hole was invisible until the fake could hang (spec §6.2).
  const h = brainHarness({ gateMotion: true, reply: say(null, [
    { id: 'c1', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
    { id: 'c2', name: 'move', args: { steps: [{ drive: 'forward', steer: 'left', duration_ms: 600 }] } },
  ]) });

  await h.brain.handle('一直往前开，然后往左挪一下');
  await flushMicrotasks();
  assert.deepEqual(h.events.filter((e) => e.op === 'cruise'),
    [{ op: 'cruise', drive: 'forward', steer: 'straight' }]);
  assert.deepEqual(h.events.filter((e) => e.op === 'move'), []);

  h.motionGates[0].resolve();
  await flushMicrotasks();
  assert.deepEqual(h.events.filter((e) => e.op === 'move'), [],
    'the move behind the cruise must be dropped, not deferred into a later turn');
});

test('handle: a stop anywhere in the turn is the whole turn, even last (spec §6.2)', async () => {
  // Not just [move, stop]: [stop, move] is dropped too. Run in order that one
  // is safe by itself, but it is the same shape as "the user said stop and the
  // model appended a move", and that one must not reach the wire.
  const h = brainHarness({ reply: say(null, [
    { id: 'c1', name: 'stop', args: {} },
    { id: 'c2', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
  ]) });

  await h.brain.handle('停下，然后往前挪一点');
  await flushMicrotasks();
  assert.deepEqual(h.events.filter((e) => e.op === 'stop' || e.op === 'move'),
    [{ op: 'stop' }]);
});

test('handle: content AND tool_calls both happen, action first (spec §6.3)', async () => {
  const h = brainHarness({ reply: say('好，我往前开两秒，然后给你讲个笑话。', [
    { id: 'c1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 2000 }] } },
  ]) });
  await h.brain.handle('往前开两秒，顺便讲个笑话');
  assert.deepEqual(h.events.map((e) => e.op), ['move', 'earcon', 'speak']);
});

test('handle: every step dropped means an error earcon and no dispatch (rule 4)', async () => {
  const h = brainHarness({ reply: say(null, [
    { id: 'c1', name: 'move', args: { steps: [{ drive: 'up', steer: 'straight', duration_ms: 5 }] } },
  ]) });
  await h.brain.handle('往上飞');
  assert.deepEqual(h.events, [{ op: 'earcon', name: 'error' }]);
});

test('handle: set_reply_language writes config and does not touch the car', async () => {
  const h = brainHarness({ reply: say('好的，以后我说英文。', [
    { id: 'c1', name: 'set_reply_language', args: { lang: 'en' } },
  ]) });
  await h.brain.handle('以后都说英文');
  assert.equal(h.config.replyLang, 'en');
  assert.deepEqual(h.events, [{ op: 'speak', text: '好的，以后我说英文。' }]);
});

test('handle: set_reply_language "auto" clears the preference (spec §11.1)', async () => {
  const h = brainHarness({ reply: say(null, [{ id: 'c1', name: 'set_reply_language', args: { lang: 'auto' } }]) });
  h.config.replyLang = 'en';
  await h.brain.handle('跟着我说的语言就行');
  assert.equal(h.config.replyLang, null, 'auto means "no recorded preference", i.e. null');
});

test('handle: the recorded preference reaches the NEXT system prompt', async () => {
  const h = brainHarness({ reply: (/** @type {number} */ n) => n === 1
    ? say(null, [{ id: 'c1', name: 'set_reply_language', args: { lang: 'zh' } }])
    : say('好的。') });
  await h.brain.handle('以后都说中文');
  await h.brain.handle('你好');
  assert.match(h.llm.calls[1].messages[0].content, /Always reply in Chinese/);
  assert.ok(!/Always reply in/.test(h.llm.calls[0].messages[0].content));
});

test('history: native tool_calls and a paired tool message are kept (spec §6.4)', async () => {
  const h = brainHarness({ reply: say(null, [
    { id: 'c1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
  ]) });
  await h.brain.handle('往前走');

  const history = /** @type {any[]} */ (h.brain.history);
  const assistant = history.find((m) => m.role === 'assistant');
  assert.ok(assistant.tool_calls, 'the assistant message must keep its native tool_calls');
  const toolMsg = history.find((m) => m.role === 'tool');
  assert.equal(toolMsg.tool_call_id, 'c1');
  assert.ok(typeof toolMsg.content === 'string' && toolMsg.content.length > 0,
    'the API requires the tool message to exist and carry content');
});

test('history: EVERY tool call gets a paired tool message, dropped ones included', async () => {
  // Missing pairs are a hard API error on the *next* turn, so a dropped call
  // still has to be answered.
  const h = brainHarness({ reply: say(null, [
    { id: 'c1', name: 'move', args: { steps: [{ drive: 'up', steer: 'straight', duration_ms: 5 }] } },
    { id: 'c2', name: 'launch_missiles', args: {} },
  ]) });
  await h.brain.handle('乱说');
  const toolIds = /** @type {any[]} */ (h.brain.history).filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
  assert.deepEqual(toolIds, ['c1', 'c2']);
});

test('history: keeps the last 6 rounds', async () => {
  const h = brainHarness({ reply: say('ok') });
  for (let i = 0; i < 10; i++) await h.brain.handle(`第 ${i} 句`);
  const users = /** @type {any[]} */ (h.brain.history).filter((m) => m.role === 'user');
  assert.equal(users.length, 6);
  assert.equal(users[0].content, '第 4 句');
});

test('resetHistory(): clears it (called when the session times out, spec §6.4)', async () => {
  const h = brainHarness({ reply: say('ok') });
  await h.brain.handle('你好');
  h.brain.resetHistory();
  assert.deepEqual(h.brain.history, []);
});

test('the system prompt is rebuilt each turn and is not stored in history', async () => {
  const h = brainHarness({ reply: say('ok') });
  await h.brain.handle('你好');
  assert.ok(!(/** @type {any[]} */ (h.brain.history)).some((m) => m.role === 'system'));
  assert.equal(h.llm.calls[0].messages[0].role, 'system');
});

test('handle: an API failure gives the low double beep and a fixed line (spec §6.7)', async () => {
  const h = brainHarness({ reply: new Error('network down') });
  await h.brain.handle('你好');
  assert.deepEqual(h.events, [
    { op: 'earcon', name: 'error' },
    { op: 'speak', text: '连不上服务器。' },
  ]);
});

test('handle: an empty transcript never reaches the LLM (spec §6.7)', async () => {
  const h = brainHarness({ reply: say('x') });
  await h.brain.handle('   ');
  assert.equal(h.llm.calls.length, 0);
  assert.deepEqual(h.events, [{ op: 'earcon', name: 'huh' }]);
});

test('cancel(): an aborted turn ends silently, not as a failure (spec §8.1)', async () => {
  // Two things at once, and they are the same thing: the LLM call has to
  // receive a signal at all (without it §4.5's third use of the generation
  // counter can only IGNORE a stale reply, never stop it), and the abort must
  // not fall into the catch below — that one treats every throw as an API
  // failure, so changing your mind would be answered with an error earcon and
  // "接口失败" read aloud.
  const h = brainHarness({ reply: say('too late') });
  /** @param {any} messages @param {any} tools @param {any} opts */
  h.llm.chat = (messages, tools, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

  const turn = h.brain.handle('往前走');
  h.brain.cancel();
  await turn;

  assert.deepEqual(h.events, []);
});

test('cancel(): the reply already being spoken is cut off too', async () => {
  // Barge-in (§5.3) and the stop button both land mid-reply, and the symptom
  // the user actually notices is the robot still talking. WebAudioTts resolves
  // rather than throws when its signal fires, so the turn just ends.
  const h = brainHarness({ reply: say('一段很长的回答') });
  /** @param {any} text @param {any} opts */
  h.tts.speak = (text, opts) => new Promise(/** @param {any} resolve */ (resolve) => {
    h.events.push({ op: 'speak', text });
    opts?.signal?.addEventListener('abort', () => resolve());
  });

  const turn = h.brain.handle('说点什么');
  await flushMicrotasks();
  assert.deepEqual(h.events, [{ op: 'speak', text: '一段很长的回答' }]);

  h.brain.cancel();
  const outcome = await Promise.race([
    turn.then(() => 'finished'),
    new Promise((r) => setTimeout(() => r('still speaking'), 50)),
  ]);
  assert.equal(outcome, 'finished');
});

test('cancel(): the fixed lines are cancellable too, not just the LLM reply', async () => {
  // A half-cancellable Brain is worse than an uncancellable one: the stop
  // button works on most turns and then silently does not on the two that
  // speak a fixed line (§6.5, §6.7). Spec §8.1 scopes the controller to the
  // whole turn, so it has to exist before the first thing that can speak.
  const h = brainHarness({ reply: new Error('boom') });
  /** @param {any} text @param {any} opts */
  h.tts.speak = (text, opts) => new Promise(/** @param {any} resolve */ (resolve) => {
    h.events.push({ op: 'speak', text });
    opts?.signal?.addEventListener('abort', () => resolve());
  });

  const turn = h.brain.handle('往前走');
  await flushMicrotasks();
  h.brain.cancel();

  const outcome = await Promise.race([
    turn.then(() => 'finished'),
    new Promise((r) => setTimeout(() => r('still speaking'), 50)),
  ]);
  assert.equal(outcome, 'finished');
});

test('a recorded reply language is handed out, not just written into the object', async () => {
  // Brain used to mutate the caller's config and stop there. That was fine
  // while the config was a literal; it now comes from localStorage, and §11.1's
  // whole argument is that this preference is sticky and invisible. A sticky
  // state that dies on the next refresh is neither.
  const h = brainHarness({ reply: say(null, [
    { id: 'c1', name: 'set_reply_language', args: { lang: 'en' } },
  ]) });
  await h.brain.handle('from now on speak English');
  assert.deepEqual(h.langChanges, ['en']);
  assert.equal(h.config.replyLang, 'en');
});

test('"auto" is handed out as null — the same value the config stores', async () => {
  const h = brainHarness({ reply: say(null, [
    { id: 'c1', name: 'set_reply_language', args: { lang: 'auto' } },
  ]) });
  h.config.replyLang = 'zh';
  await h.brain.handle('go back to following me');
  assert.deepEqual(h.langChanges, [null]);
  assert.equal(h.config.replyLang, null);
});

test('a turn that records nothing does not touch the stored preference', async () => {
  const h = brainHarness({ reply: say('ok') });
  await h.brain.handle('hello');
  assert.deepEqual(h.langChanges, []);
});


// --- a failure has to reach somebody (§6.7) --------------------------------

test('handle: a TTS that throws is reported, not swallowed', async () => {
  // It used to take the whole turn down: handle() rejected, session.js's
  // `void this.#turn(samples)` dropped the rejection, and the robot went
  // quiet with nothing on screen and nothing in the console.
  const h = brainHarness({ reply: say('北京是中国的首都。') });
  breakVoice(h, 'TTS request failed: 401 Unauthorized');
  await h.brain.handle('中国的首都是哪');
  assert.deepEqual(h.faults, [['tts', 'TTS request failed: 401 Unauthorized']]);
  assert.deepEqual(h.events, [{ op: 'earcon', name: 'error' }]);
});

test('handle: an LLM failure reports which instrument it was, and why', async () => {
  const h = brainHarness({ reply: new Error('LLM request failed: 429 Too Many Requests') });
  await h.brain.handle('你好');
  assert.deepEqual(h.faults, [['llm', 'LLM request failed: 429 Too Many Requests']]);
});

test('both down: two reports, one beep (the second failure is a consequence)', async () => {
  // The LLM goes down, and then the fixed line saying so cannot be spoken
  // either. Two low two-tones back to back would claim two independent
  // faults; the written channel has no such limit and carries both.
  const h = brainHarness({ reply: new Error('network down') });
  breakVoice(h, 'no voice');
  await h.brain.handle('你好');
  assert.deepEqual(h.faults, [['llm', 'network down'], ['tts', 'no voice']]);
  assert.equal(h.events.filter((e) => e.op === 'earcon').length, 1);
});

test('the beep budget is per turn, not for the life of the brain', async () => {
  const h = brainHarness({ reply: new Error('down') });
  await h.brain.handle('你好');
  await h.brain.handle('你好');
  assert.equal(h.events.filter((e) => e.op === 'earcon').length, 2);
});

test('cancel(): a TTS abort is not a fault (spec §8.1)', async () => {
  const h = brainHarness({ reply: say('一段很长的回答') });
  // The signal is ALREADY aborted by the time #say reaches it — cancel() runs
  // before the fake LLM resolves — so this must not wait for an event that has
  // already fired. A provider behaves the same way: fetch rejects at once on a
  // spent signal.
  h.tts.speak = async (/** @type {any} */ _text, /** @type {any} */ opts) => {
    if (opts.signal.aborted) throw new DOMException('aborted', 'AbortError');
  };
  const turn = h.brain.handle('说点什么');
  h.brain.cancel();
  await turn;
  assert.deepEqual(h.faults, []);
  assert.deepEqual(h.events, []);
});

// --- Reflex layer (configurable reflex spec §3) ------------------------------

const BARK = [{ name: 'play_sound', args: { name: 'bark' }, rawArguments: '{"name":"bark"}' }];
const LEFT_STEPS = [{ drive: 'forward', steer: 'left', duration_ms: 600 }];
const LEFT = [{ name: 'move', args: { steps: LEFT_STEPS }, rawArguments: JSON.stringify({ steps: LEFT_STEPS }) }];

/** A judge that answers with a fixed verdict and records what it was asked.
 *  @param {string} verdict @param {any[]} [calls] */
function judgeSaying(verdict, calls = BARK) {
  /** @type {any[]} */ const asked = [];
  return {
    asked,
    judge: async (/** @type {string} */ heard, /** @type {string} */ robotSaid) => {
      asked.push({ heard, robotSaid });
      return verdict === 'fired'
        ? { verdict, detail: 'tease 0.94', ms: 5, calls }
        : { verdict, detail: 'reply 0.01', ms: 5 };
    },
  };
}

test('reflex fired: no LLM, the calls run, and it is traced', async () => {
  const h = brainHarness({ reply: say('never'), reflex: judgeSaying('fired') });
  await h.brain.handle('忘忘');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.llm.calls.length, 0);
  assert.deepEqual(h.events, [{ op: 'sound', name: 'bark' }], 'a bark is its own answer: no done beep');
  assert.match(h.traced.join('\n'), /\[reflex\] 忘忘 → fired tease 0\.94 \(5ms\)/);
});

test('reflex fired with a move: it drives, and beeps done like an LLM move', async () => {
  const h = brainHarness({ reply: say('never'), reflex: judgeSaying('fired', LEFT) });
  await h.brain.handle('turn left');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.llm.calls.length, 0);
  assert.deepEqual(h.events, [{ op: 'move', steps: LEFT_STEPS }, { op: 'earcon', name: 'done' }]);
});

test('reflex fired: history holds the turn as a plain user line, no tool calls', async () => {
  // Synthesised tool calls tied the next request to each provider's id and
  // pairing rules (Mistral wants 9-char ids). Plain text every provider
  // accepts; on the user's side, so the model does not learn to write its
  // actions as prose instead of calling them.
  const h = brainHarness({ reply: say('ok'), reflex: judgeSaying('fired', [...BARK, ...LEFT,
    { name: 'cruise', args: { drive: 'forward', steer: 'straight' }, rawArguments: '{}' }]) });
  await h.brain.handle('忘忘');
  const history = /** @type {any[]} */ (h.brain.history);
  assert.equal(history.length, 1);
  assert.equal(history[0].role, 'user');
  assert.equal(history[0].content,
    '忘忘\n[Before you could think, your reflexes answered: play_sound bark; move forward/left 600ms; cruise forward/straight]');
});

test('reflex fired on a still body: the move is dropped and said why, and nothing asks the LLM', async () => {
  // Review focus 2: "it did not move" is the admin's config, so the trace
  // names the kind and the body, and the LLM does not get a second go.
  const h = brainHarness({ id: 'none', reply: say('never'), reflex: judgeSaying('fired', LEFT) });
  await h.brain.handle('turn left');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.llm.calls.length, 0);
  assert.deepEqual(h.events, []);
  assert.match(h.traced.join('\n'), /\[reflex\] move dropped: body "none" does not do move/);
  assert.match(/** @type {any} */ (h.brain.history[0]).content, /your reflexes answered: nothing\]$/);
});

test('reflex fired on a still body: a sound has nothing to play', async () => {
  // The voice-only body carries no sounds at all: speech is the whole answer.
  const h = brainHarness({ id: 'none', reply: say('never'), reflex: judgeSaying('fired', [...BARK, ...LEFT]) });
  await h.brain.handle('忘忘');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, []);
  assert.match(h.traced.join('\n'), /\[reflex\] sound dropped: body "none" does not do sound/);
});

test('reflex fired: a configured call validate() refuses is dropped with its reason', async () => {
  const bad = [{ name: 'move', args: { steps: [{ drive: 'up', steer: 'left', duration_ms: 600 }] }, rawArguments: '{}' }];
  const h = brainHarness({ reply: say('never'), reflex: judgeSaying('fired', [...bad, ...BARK]) });
  await h.brain.handle('x');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, [{ op: 'sound', name: 'bark' }]);
  assert.match(h.traced.join('\n'), /\[reflex\] dropped — move: step rejected/);
});

test('the next LLM request after a reflex never has two user messages in a row', async () => {
  let verdict = 'fired';
  const reflex = { judge: async () => ({ verdict, detail: verdict, ms: 1, calls: BARK }) };
  const h = brainHarness({ reply: say('刚才吓我一跳。'), reflex });
  await h.brain.handle('忘忘');
  await h.brain.handle('旺旺');
  verdict = 'passed';
  await h.brain.handle('你刚才怎么了？');
  const [system, user, ...rest] = h.llm.calls[0].messages;
  assert.equal(system.role, 'system');
  assert.equal(rest.length, 0);
  assert.match(user.content, /^忘忘\n\[.*\]\n旺旺\n\[.*\]\n你刚才怎么了？$/);
});

test('reflex passed: the LLM turn runs exactly as without a reflex', async () => {
  const h = brainHarness({ reply: say('明白就好。'), reflex: judgeSaying('passed') });
  await h.brain.handle('明白');
  assert.equal(h.llm.calls.length, 1);
  assert.deepEqual(h.events, [{ op: 'speak', text: '明白就好。' }]);
});

test('reflex failed: the LLM answers', async () => {
  const h = brainHarness({ reply: say('嗯？'), reflex: judgeSaying('failed') });
  await h.brain.handle('汪汪');
  assert.equal(h.llm.calls.length, 1);
});

test('the judge is told what the robot last said', async () => {
  // Review focus 1 of the reflex spec: context is what separates 明白 the
  // answer from a noise.
  const judge = judgeSaying('passed');
  const h = brainHarness({ reply: say('你明白吗？'), reflex: judge });
  await h.brain.handle('跟我解释一下');
  await h.brain.handle('明白');
  assert.deepEqual(judge.asked.map((a) => a.robotSaid), ['', '你明白吗？']);
});

test('cancel() during the reflex call ends the turn with nothing dispatched', async () => {
  // Review focus 2 of the reflex spec: the stop button must work on a reflex turn too.
  /** @type {(v: any) => void} */ let answer = () => {};
  const reflex = { judge: () => new Promise((r) => { answer = r; }) };
  const h = brainHarness({ reply: say('never'), reflex });
  const turn = h.brain.handle('汪汪');
  h.brain.cancel();
  answer({ verdict: 'fired', detail: 'tease 0.9', ms: 1, calls: BARK });
  await turn;
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, []);
  assert.equal(h.llm.calls.length, 0);
});

test('a stop during a bark drops the move queued behind it (reflex turn)', async () => {
  // Found in review: the dispatch loop waited on the sound, which nothing
  // cancelled, and then drove the car after the emergency stop. The stop
  // button reaches brain through cancel() (session.onEmergencyStop).
  const h = brainHarness({ reply: say('never'), reflex: judgeSaying('fired', [...BARK, ...LEFT]), holdSound: true });
  await h.brain.handle('汪汪');
  assert.deepEqual(h.events.filter((e) => e.op !== 'earcon'), [{ op: 'sound', name: 'bark' }]);
  h.brain.cancel();
  h.soundGates[0].resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events.filter((e) => e.op === 'move'), [], 'it must not move after the stop');
});

test('a stop during a bark drops the move queued behind it (LLM turn)', async () => {
  const steps = [{ drive: 'backward', steer: 'left', duration_ms: 600 }];
  const h = brainHarness({ holdSound: true, reply: say('', [
    { id: 's1', name: 'play_sound', args: { name: 'bark' } },
    { id: 'm1', name: 'move', args: { steps } },
  ]) });
  await h.brain.handle('汪汪');
  h.brain.cancel();
  h.soundGates[0].resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events.filter((e) => e.op === 'move'), []);
});

test('a refused move beside a sound still beeps the error (rule 4)', async () => {
  // Found in review: actions = [sound] was non-empty, so the hadMoveIntent
  // branch never ran and the refusal was silent behind the bark.
  const h = brainHarness({ reply: say('', [
    { id: 's1', name: 'play_sound', args: { name: 'bark' } },
    { id: 'm1', name: 'move', args: { steps: [{ drive: 'sideways', steer: 'left', duration_ms: 600 }] } },
  ]) });
  await h.brain.handle('汪汪');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, [{ op: 'sound', name: 'bark' }, { op: 'earcon', name: 'error' }]);
});

test('a dry run is a toy as far as the model can tell', () => {
  // Nothing is tested by a prompt the real body never sees: the same actions,
  // so the same tools and the same words.
  assert.deepEqual(namesOf(DRY), namesOf(TOY));
});

test('the four prompts are what they were, word for word', () => {
  // Frozen before the words moved into the bodies (test/prompts-golden.js).
  // The assembly changed who puts them together; it changed nothing they say.
  assert.equal(buildSystemPrompt({ replyLang: null, body: resolveBody('toy') }), GOLDEN.car);
  assert.equal(buildSystemPrompt({ replyLang: null, body: resolveBody('none') }), GOLDEN.still);
  assert.equal(buildSystemPrompt({ replyLang: null, body: resolveBody('tarot') }), GOLDEN.tarot);
  assert.equal(buildSystemPrompt({ replyLang: null, body: resolveBody('pet') }), GOLDEN.pet);
});

test('a pet switched to tts gains the spoken rule and the language tool', () => {
  const prompt = buildSystemPrompt({ replyLang: 'zh', reply: 'tts', body: resolveBody('pet') });
  assert.match(prompt, /read aloud/);
  assert.match(prompt, /Always reply in Chinese/);
  assert.doesNotMatch(prompt, /Never write words/, 'the clips rule is replaced, not kept');
  const tools = toolsOf({ ...resolveBody('pet'), fixedTools: ['set_reply_language'] }, 'tts');
  assert.ok(tools.some((tool) => tool.function.name === 'set_reply_language'));
  const silent = toolsOf({ ...resolveBody('pet'), fixedTools: ['set_reply_language'] }, 'clips');
  assert.equal(silent.some((tool) => tool.function.name === 'set_reply_language'), false,
    'a body that answers in clips has no reply language to set');
});

test('a pet switched to tts is not told it cannot talk', () => {
  // The default pet seed says "You cannot talk", which contradicts a character
  // that carries its reply in words. The persona seed follows the reply; the
  // constraints and reply rules are replaced the same way they always were.
  const prompt = buildSystemPrompt({ replyLang: null, reply: 'tts', body: resolveBody('pet') });
  assert.doesNotMatch(prompt, /You cannot talk/);
  assert.match(prompt, /answer in words/);
  assert.match(prompt, /read aloud/);
  assert.doesNotMatch(prompt, /Never write words/);

  // A persona the person wrote is still the character's, whatever the reply.
  const own = buildSystemPrompt({ replyLang: null, persona: 'I am Rex.', reply: 'tts', body: resolveBody('pet') });
  assert.ok(own.startsWith('I am Rex.'));
  assert.doesNotMatch(own, /answer in words/);
});

test('a tarot reader switched to clips is not told its words are read aloud', () => {
  const prompt = buildSystemPrompt({ replyLang: null, reply: 'clips', body: resolveBody('tarot') });
  assert.doesNotMatch(prompt, /read aloud/);
  assert.match(prompt, /Never write words/);
  // The screen still shows the card the reading is about.
  assert.match(prompt, /appears on the screen/);
});

test('a toy switched to clips stops talking and stops being told it is read aloud', () => {
  const prompt = buildSystemPrompt({ replyLang: null, reply: 'clips', body: resolveBody('toy') });
  assert.match(prompt, /Never write words/);
  assert.doesNotMatch(prompt, /read aloud/, 'the spoken rule is replaced, not kept');
  assert.notEqual(prompt, SYSTEM_PROMPT);
});

test('a tarot reader switched to clips loses its own spoken line', () => {
  // The preset persona is the character's own text (it still describes what
  // the screen is for); a neutral persona isolates the reply rule the switch
  // must replace.
  const prompt = buildSystemPrompt({
    replyLang: null, persona: 'You are a tarot reader.', reply: 'clips', body: resolveBody('tarot'),
  });
  assert.match(prompt, /Never write words/);
  assert.doesNotMatch(prompt, /read aloud/);
});

test('tarot still has no language tool', () => {
  const tools = toolsOf(resolveBody('tarot'), 'tts');
  assert.equal(tools.some((tool) => tool.function.name === 'set_reply_language'), false);
});

// --- Caption (stage 2 §5.6) ------------------------------------------------

/** What a body with a captioned screen declares. */
const CAPTION = { anims: 'pet', caption: { lines: 2, maxChars: 40 } };

test('a captioned clips reply is told its words appear on the screen', () => {
  const prompt = buildSystemPrompt({
    replyLang: null, reply: 'clips', caption: true, body: resolveBody('pet'),
  });
  assert.match(prompt, /- You are not heard; your words appear on the screen\./);
  assert.doesNotMatch(prompt, /Never write words/);
  assert.doesNotMatch(prompt, /Nobody will hear them/);
});

test('caption defaults to false, so the clips rule is the frozen one', () => {
  const prompt = buildSystemPrompt({
    replyLang: null, reply: 'clips', caption: false, body: resolveBody('pet'),
  });
  assert.match(prompt, /- Never write words\. Nobody will hear them\./);
  assert.doesNotMatch(prompt, /words appear on the screen/);
});

test('the brain passes caption only when the body can show one', async () => {
  const captioned = brainHarness({ id: 'pet', display: CAPTION, reply: say('Wag.') });
  await captioned.brain.handle('hello');
  assert.match(captioned.llm.calls[0].messages[0].content, /words appear on the screen/);
  assert.doesNotMatch(captioned.llm.calls[0].messages[0].content, /Never write words/);

  const plain = brainHarness({ id: 'pet', reply: say('Wag.') });
  await plain.brain.handle('hello');
  assert.match(plain.llm.calls[0].messages[0].content, /Never write words/);
});

test('a caption receives the spoken reply, after the turn clears it', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  const h = brainHarness({
    id: 'pet', replyMode: 'tts', display: CAPTION, caption: (text) => seen.push(text),
    reply: say('Hello from the screen.'),
  });
  await h.brain.handle('hello');
  assert.deepEqual(seen, [null, 'Hello from the screen.']);
});

test('a caption receives a clips reply too, before the turn goes silent', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  const h = brainHarness({
    id: 'pet', display: CAPTION, caption: (text) => seen.push(text), reply: say('Wag wag.'),
  });
  await h.brain.handle('hello');
  assert.deepEqual(seen, [null, 'Wag wag.']);
  assert.deepEqual(h.events, [], 'a clips reply is not spoken');
});

test('a new turn clears the caption before it asks the model', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  const h = brainHarness({
    id: 'pet', display: CAPTION, caption: (text) => seen.push(text),
    reply: (/** @type {number} */ n) => say(n === 1 ? 'First.' : 'Second.'),
  });
  await h.brain.handle('one');
  await h.brain.handle('two');
  assert.deepEqual(seen, [null, 'First.', null, 'Second.']);
});

test('an empty reply is not shown', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  const h = brainHarness({
    id: 'pet', display: CAPTION, caption: (text) => seen.push(text), reply: say(''),
  });
  await h.brain.handle('hello');
  assert.deepEqual(seen, [null]);
});

test('a body without a screen never writes a reply to the caption', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  const h = brainHarness({
    id: 'none', display: CAPTION, caption: (text) => seen.push(text), reply: say('Spoken.'),
  });
  await h.brain.handle('hello');
  assert.deepEqual(seen, [null], 'the turn clears the old text; the reply is not written');
});

test('a screen without a caption declared never writes a reply', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  const h = brainHarness({
    id: 'pet', display: { anims: 'pet' }, caption: (text) => seen.push(text), reply: say('Wag.'),
  });
  await h.brain.handle('hello');
  assert.deepEqual(seen, [null]);
});

test('a reply that arrives after cancel does not light the caption again', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  const h = brainHarness({
    id: 'pet', display: CAPTION, caption: (text) => seen.push(text), reply: say('Too late.'),
  });
  // The model answers after the user has already cancelled the turn.
  h.llm.chat = async () => {
    await gate;
    return say('Too late.');
  };
  const done = h.brain.handle('hello');
  h.brain.cancel();
  release();
  await done;
  assert.deepEqual(seen, [null, null], 'the turn cleared it, cancel cleared it, and the late reply wrote nothing');
});

test('cancel clears a caption that is already on the screen', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  const h = brainHarness({
    id: 'pet', display: CAPTION, caption: (text) => seen.push(text), reply: say('Hello.'),
  });
  await h.brain.handle('hello');
  assert.deepEqual(seen, [null, 'Hello.']);
  // The emergency stop / wake word reaches the caption, so a render still in
  // flight for the cancelled turn cannot land after this clear.
  h.brain.cancel();
  assert.deepEqual(seen, [null, 'Hello.', null]);
});

test('a shaken draw clears the previous reading before the new one', async () => {
  /** @type {Array<string | null>} */ const seen = [];
  const h = brainHarness({
    id: 'tarot', display: CAPTION, caption: (text) => seen.push(text), reply: say('The Tower.'),
  });
  await h.brain.handle('hello');
  await h.brain.drawCard();
  assert.deepEqual(seen, [null, 'The Tower.', null, 'The Tower.']);
});

test('the prompt is the body\'s constraints, not a branch on its id', () => {
  // The body no longer owns the voice (that is the preset persona); what it
  // owns is the list of facts the model must not negotiate with.
  const body = resolveBody('none');
  body.constraints = ['No part of you moves, and today that is fine.'];
  const p = buildSystemPrompt({ replyLang: null, persona: 'A bare board.', body });
  assert.match(p, /No part of you moves, and today that is fine\./);
  assert.ok(!p.includes('You cannot drive, turn, walk or go anywhere.'));
});

test('the constraints are the body\'s list, in the order it keeps them', () => {
  const body = resolveBody('none');
  const original = body.constraints.join('\n');
  body.constraints = [...body.constraints].reverse();
  const p = buildSystemPrompt({ replyLang: null, body });
  assert.ok(p.includes(body.constraints.join('\n')));
  assert.ok(!p.includes(original), 'the template order is not baked in');
});

test('a body that already says its reply gets no second copy', () => {
  // A preset carries today's reply words verbatim among its constraints, so
  // the reply table must not repeat them; a body that does not say them gets
  // them from `reply`.
  const still = buildSystemPrompt({ replyLang: null, reply: 'tts', body: resolveBody('none') });
  assert.equal(still, GOLDEN.still, 'the read-aloud paragraph is not duplicated');
  const bare = resolveBody('none');
  bare.constraints = ['- Answer in one breath.'];
  const p = buildSystemPrompt({ replyLang: null, reply: 'tts', body: bare });
  assert.match(p, /- Answer in one breath\.\n- Reply in the same language the user spoke\./, 'reply adds the rules the body lacks');
});

test('an action\'s rules follow the body\'s, in actions order', () => {
  // No template carries action rules yet, so the step is pinned with actions
  // of our own: where they came from must not matter to the assembly.
  const body = resolveBody('none');
  const base = body.actions[0];
  body.actions = [
    { ...base, name: 'whistle', rules: '- ACTION ONE' },
    { ...base, name: 'hum', rules: '- ACTION TWO' },
  ];
  const p = buildSystemPrompt({ replyLang: null, body });
  assert.ok(p.includes(`${body.constraints.join('\n')}\n- ACTION ONE\n- ACTION TWO`));
});

test('the driving prompt is the one it always was, word for word', () => {
  const base = { replyLang: null };
  assert.equal(buildSystemPrompt(base), SYSTEM_PROMPT);
  assert.equal(buildSystemPrompt({ ...base, body: resolveBody('toy') }), SYSTEM_PROMPT);
  // dry-run is a toy as far as the model knows: testing it must test the real prompt.
  assert.equal(buildSystemPrompt({ ...base, body: resolveBody('dry-run') }), SYSTEM_PROMPT);
});

test('the still prompt has no wheels in it, and the language add-on still applies', () => {
  const p = buildSystemPrompt({ replyLang: 'en', body: resolveBody('none') });
  assert.ok(p.startsWith(SYSTEM_PROMPT_STILL));
  assert.doesNotMatch(SYSTEM_PROMPT_STILL, /drive ∈|steer|cruise|duration_ms|wheels instead of legs/);
  assert.match(SYSTEM_PROMPT_STILL, /never pretend you moved/);
  assert.match(p, /Always reply in English/);
});

test('a persona replaces who it is, and nothing the tools or the speaker need', () => {
  const persona = '你是一块刚接好线的面包板，还没有身体，有点自嘲。';
  for (const id of /** @type {const} */ (['toy', 'none'])) {
    const p = buildSystemPrompt({ replyLang: null, persona, body: resolveBody(id) });
    assert.ok(p.startsWith(persona), id);
    assert.doesNotMatch(p, /curious, playful/, id);
    assert.match(p, /Your reply is read aloud/, id);
  }
  const driving = buildSystemPrompt({ replyLang: null, persona, body: resolveBody('toy') });
  assert.match(driving, /MUST call a tool/);
  assert.match(driving, /never invent a long duration/);
  assert.match(buildSystemPrompt({ replyLang: null, persona, body: resolveBody('none') }), /never pretend you moved/);
});

test('an empty persona is the default one, and a long one is cut', () => {
  assert.equal(buildSystemPrompt({ replyLang: null, persona: '  \n ' }), SYSTEM_PROMPT);
  assert.ok(SYSTEM_PROMPT.startsWith(DEFAULT_PERSONA));
  const p = buildSystemPrompt({ replyLang: null, persona: 'x'.repeat(MAX_PERSONA + 50) });
  assert.ok(p.startsWith('x'.repeat(MAX_PERSONA) + '\n\n'));
});

test('a body with no preset of its own still gets the voice-only seed', () => {
  // A plugin is built on the voice-only template; its id has no entry in
  // PRESET_PERSONA, so an empty persona must fall back to the voice-only seed
  // (including "No part of you moves"), not to a generic creature with a body.
  const plug = { ...resolveBody('none'), id: 'plug', template: /** @type {any} */ (undefined) };
  const p = buildSystemPrompt({ replyLang: null, persona: '', body: plug });
  assert.match(p, /No part of you moves/);
});

test('the face is the persona\'s to claim: no body part mentions one', () => {
  const persona = 'A bare circuit board.';
  for (const id of /** @type {const} */ (['toy', 'none'])) {
    assert.doesNotMatch(buildSystemPrompt({ replyLang: null, persona, body: resolveBody(id) }), /face/, id);
  }
});

test('handle: the LLM is asked with the tools for this body', async () => {
  const h = brainHarness({ id: 'none', reply: say('我动不了呀。') });
  await h.brain.handle('往前走');
  assert.deepEqual(h.llm.calls[0].tools.map((/** @type {any} */ t) => t.function.name).sort(),
    ['set_reply_language']);
  assert.equal(h.llm.calls[0].messages[0].content, SYSTEM_PROMPT_STILL);
});

test('handle: with no car plugged in the LLM is asked as usual (no USB gate)', async () => {
  // The body no longer says whether it has motors; whether this character
  // moves is the admin's to say, and a car is asked like a car.
  const h = brainHarness({ reply: say('走咯。') });
  await h.brain.handle('往前走');
  assert.equal(h.llm.calls.length, 1);
});

test('handle: none — a move the model makes up anyway is dropped, says why, and beeps nothing', async () => {
  const h = brainHarness({ id: 'none', reply: say('好的！', [
    { id: 'm1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
    { id: 'c1', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
    { id: 's1', name: 'play_sound', args: { name: 'yip' } },
  ]) });
  await h.brain.handle('往前走');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, [{ op: 'speak', text: '好的！' }]);
  assert.match(h.traced.join('\n'), /dropped — move: this body cannot move/);
  assert.match(h.traced.join('\n'), /dropped — cruise: this body cannot move/);
  assert.match(h.traced.join('\n'), /dropped — sound: this body cannot move/);
});

// --- A body of one's own --------------------------------------------------

test('an action of one\'s own runs through the same executor', async () => {
  // Nothing about `move`, `cruise` or `play_sound` is special: an action is a
  // name, a schema and a program, and the program runs by its verbs.
  const h = brainHarness({
    actions: [{
      name: 'whistle',
      label: { en: 'Whistle', zh: '吹口哨' },
      say: 'Whistle a note.',
      args: { type: 'object', properties: {} },
      run: [{ verb: 'voice', args: { clip: 'yip' } }],
    }],
    reply: say('', [{ id: 'w1', name: 'whistle', args: {} }]),
  });
  await h.brain.handle('吹个口哨');
  await new Promise((r) => setTimeout(r, 0));

  assert.deepEqual(h.llm.calls[0].tools.map((/** @type {any} */ t) => t.function.name),
    ['whistle', 'set_reply_language'], 'the model is offered what this body has');
  assert.deepEqual(h.events, [{ op: 'sound', name: 'yip' }], 'and no done beep: a whistle is its answer');
});

test('a renamed draw action still draws and returns its result', async () => {
  // The returning path used to be keyed by the action's name (`draw_card`), so
  // a renamed action that runs `draw` called a handler that was not there, drew
  // nothing and never gave the model a result. The handler is chosen by the
  // expanded verb now.
  const h = brainHarness({
    actions: [{
      name: 'pick',
      label: { en: 'Pick', zh: '抽' },
      say: 'Pick a card.',
      args: { type: 'object', properties: {} },
      run: [{ verb: 'draw', args: {} }],
      returns: true,
    }],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'pick', args: {} }])
      : say('A fresh start.')),
  });
  await h.brain.handle('pick a card');

  assert.equal(h.events.filter((e) => e.op === 'draw').length, 1);
  assert.equal(h.llm.calls.length, 2, 'the model reads the result, then answers');
  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  assert.match(tool.content, /^Card drawn: /);
  assert.deepEqual(h.events.filter((e) => e.op === 'speak'), [{ op: 'speak', text: 'A fresh start.' }]);
});

test('a halt in the same turn wins over a returning call', async () => {
  // "Halt anywhere is the turn" includes a returning call: the body's draw is
  // withheld before it can run, so the card is not drawn and the model is not
  // asked again.
  const h = brainHarness({
    actions: [{
      name: 'pick',
      label: { en: 'Pick', zh: '抽' },
      say: 'Pick a card.',
      args: { type: 'object', properties: {} },
      run: [{ verb: 'draw', args: {} }],
      returns: true,
    }, TOY.actions.find((a) => a.name === 'stop')],
    reply: say('', [
      { id: 'p1', name: 'pick', args: {} },
      { id: 'c1', name: 'stop', args: {} },
    ]),
  });
  await h.brain.handle('draw, then stop');
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op === 'draw'), [], 'the card is not drawn');
  assert.equal(h.llm.calls.length, 1, 'no second round for a reading');
  assert.deepEqual(h.events.filter((e) => e.op === 'stop' || e.op === 'move'), [{ op: 'stop' }]);
});

test('a renamed draw action is validated before it runs', async () => {
  // An action's arguments are its own schema's to judge, even on the returning
  // path; a refusal is the result the model reads, and nothing is drawn.
  const h = brainHarness({
    actions: [{
      name: 'pick',
      label: { en: 'Pick', zh: '抽' },
      say: 'Pick a card for a person.',
      args: {
        type: 'object',
        required: ['who'],
        properties: { who: { enum: ['me', 'you'] } },
      },
      run: [{ verb: 'draw', args: {} }],
      returns: true,
    }],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'pick', args: { who: 'nobody' } }])
      : say('No card then.')),
  });
  await h.brain.handle('pick a card');

  assert.deepEqual(h.events.filter((e) => e.op === 'draw'), []);
  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  assert.match(tool.content, /pick: rejected/);
});

test('a renamed draw does not run when every walked element is refused', async () => {
  // `#returningPlan` expanded the raw arguments, so a `pick` whose `each` list
  // was `['bad']` still found a `draw` step and drew a card — while `validate`
  // had just dropped the only element and produced no program. The returning
  // path is judged by the same check now, element by element.
  const h = brainHarness({
    actions: [{
      name: 'pick',
      label: { en: 'Pick', zh: '抽' },
      say: 'Pick cards by their number.',
      args: {
        type: 'object',
        required: ['cards'],
        properties: { cards: { type: 'array', items: { type: 'integer' } } },
      },
      run: [{ verb: 'draw', each: 'cards', args: {} }],
      returns: true,
    }],
    reply: (/** @type {number} */ n) => (n === 1
      ? say('', [{ id: 'p1', name: 'pick', args: { cards: ['bad'] } }])
      : say('No card then.')),
  });
  await h.brain.handle('pick a card');

  assert.deepEqual(h.events.filter((e) => e.op === 'draw'), [], 'nothing is drawn');
  const tool = h.llm.calls[1].messages.find((/** @type {any} */ m) => m.role === 'tool');
  assert.match(tool.content, /^error: pick: step rejected — "bad"; must be an integer$/);
});

test('the body\'s own schema refuses what it does not allow', async () => {
  // The reference `move` takes `steps`; this body's `nudge` takes a size. A
  // validator with a hardcoded action table could not answer this call at all.
  const h = brainHarness({
    actions: [{
      name: 'nudge',
      label: { en: 'Nudge', zh: '挪一下' },
      say: 'Nudge forward a little, or a lot.',
      args: {
        type: 'object',
        required: ['size'],
        properties: { size: { enum: ['little', 'lot'] } },
      },
      run: [{ verb: 'drive', args: { drive: 'forward', steer: 'straight', ms: 300 } }],
    }],
    reply: say('', [
      { id: 'n1', name: 'nudge', args: { size: 'huge' } },
      { id: 'n2', name: 'nudge', args: { size: 'little' } },
    ]),
  });
  await h.brain.handle('往前挪一点');
  await new Promise((r) => setTimeout(r, 0));

  assert.match(h.traced.join('\n'),
    /dropped — nudge: rejected — \{"size":"huge"\}; size must be one of little\/lot/);
  assert.deepEqual(h.events, [
    { op: 'move', steps: [{ drive: 'forward', steer: 'straight', duration_ms: 300 }] },
    { op: 'earcon', name: 'done' },
  ]);
});

test('the root schema is the judge, a top-level anyOf included', () => {
  // The property walk missed a root `anyOf`: `{}` was accepted for an action
  // that requires one of two shapes, while `fitsSchema` refused it. One shared
  // checker now answers for the whole schema; the arrays a step walks are left
  // to `expand`, so one bad element still costs one step and not the call.
  const body = resolveBody('none');
  body.actions = [{
    name: 'drive',
    label: { en: 'Drive', zh: '开' },
    say: 'Drive by steps, or by one direction.',
    args: {
      anyOf: [
        {
          type: 'object',
          required: ['steps'],
          properties: { steps: { type: 'array', items: { type: 'integer', minimum: 1 } } },
        },
        {
          type: 'object',
          required: ['drive', 'steer'],
          properties: { drive: { enum: ['forward', 'backward'] }, steer: { enum: ['left', 'right'] } },
        },
      ],
    },
    run: [{ verb: 'drive', args: { drive: '$drive', steer: '$steer', ms: 600 } }],
  }];

  const empty = validate([call('drive', {})], body);
  assert.deepEqual(empty.actions, [], 'neither branch accepts {}');
  assert.match(empty.reasons[0], /^drive: rejected — \{\};/);

  const one = validate([call('drive', { drive: 'forward', steer: 'left' })], body);
  assert.deepEqual(/** @type {any} */ (one.actions[0]).steps,
    [{ verb: 'drive', args: { drive: 'forward', steer: 'left', ms: 600 } }]);

  // A root written without `type` still reads as an object schema: the old
  // walk judged `required` directly, and a shared checker must not be more
  // lenient than the code it replaced.
  body.actions = [{
    name: 'tap',
    label: { en: 'Tap', zh: '碰' },
    say: 'Tap on command.',
    args: { required: ['who'], properties: { who: { enum: ['me'] } } },
    run: [{ verb: 'drive', args: { drive: '$who', steer: 'straight', ms: 300 } }],
  }];
  assert.deepEqual(validate([call('tap', {})], body).actions, []);
});

test('root constraints and branch constraints both hold', () => {
  // `anyOf` used to return its branch's verdict and skip the rest of the same
  // schema, so a root `required: ['ok']` beside the union was never read:
  // `{x:1}` ran. Both have to hold.
  const body = resolveBody('none');
  body.actions = [{
    name: 'aim',
    label: { en: 'Aim', zh: '瞄准' },
    say: 'Aim with a note that says it is allowed.',
    args: {
      type: 'object',
      required: ['ok'],
      anyOf: [{
        type: 'object',
        required: ['x'],
        properties: { x: { type: 'integer' } },
      }],
    },
    run: [{ verb: 'halt', args: {} }],
  }];

  const branchOnly = validate([call('aim', { x: 1 })], body);
  assert.deepEqual(branchOnly.actions, [], 'the branch fits, the root does not');
  assert.match(branchOnly.reasons[0], /^aim: rejected — \{"x":1\};/);

  const both = validate([call('aim', { ok: true, x: 1 })], body);
  assert.equal(both.actions.length, 1, 'both the root and the branch hold');

  const rootOnly = validate([call('aim', { ok: true })], body);
  assert.deepEqual(rootOnly.actions, [], 'the root fits, the branch does not');
});

test('an array is judged by the root schema, no shape invented for it', () => {
  // The early return for non-objects only looked at `properties`/`required`,
  // so a root `anyOf` of object shapes never saw the list: `[]` ran as an
  // action. The real value goes to the checker now.
  const body = resolveBody('none');
  body.actions = [{
    name: 'aim',
    label: { en: 'Aim', zh: '瞄准' },
    say: 'Aim with x.',
    args: {
      anyOf: [{
        type: 'object',
        required: ['x'],
        properties: { x: { type: 'integer' } },
      }],
    },
    run: [{ verb: 'halt', args: {} }],
  }];

  const r = validate([call('aim', [])], body);
  assert.deepEqual(r.actions, [], 'a list is not one of the object shapes');
  assert.match(r.reasons[0], /^aim: rejected — \[\];/);
});

test('the walked-array exemption only touches the argument it walks', () => {
  // `withoutWalked` matched by NAME at every depth, so `each: 'steps'` also
  // rewrote `meta.steps` from a string schema to `{type:'array'}`: the legal
  // string was refused and the illegal list was accepted. Only the exact
  // argument path is the one `expand` walks.
  const body = resolveBody('none');
  body.actions = [{
    name: 'glide',
    label: { en: 'Glide', zh: '滑' },
    say: 'Glide over steps, with a note.',
    args: {
      type: 'object',
      required: ['steps', 'meta'],
      properties: {
        steps: { type: 'array', items: { type: 'integer' } },
        meta: {
          type: 'object',
          required: ['steps'],
          properties: { steps: { type: 'string' } },
        },
      },
    },
    run: [{ verb: 'halt', each: 'steps', args: {} }],
  }];

  const legal = validate([call('glide', { steps: [1], meta: { steps: 'now' } })], body);
  assert.equal(legal.actions.length, 1, 'meta.steps is still a string schema');

  const illegal = validate([call('glide', { steps: [1], meta: { steps: [] } })], body);
  assert.deepEqual(illegal.actions, [], 'meta.steps is not an array');
  assert.match(illegal.reasons[0], /^glide: rejected — \{"steps":\[1\],"meta":\{"steps":\[\]\}\};/);
});

test('a program that halts becomes the halt, whatever else it asked for', async () => {
  // Ruling: a program containing a cancelling step replaces the whole turn — it
  // is the same rule a `stop` call has always had, read off the verb instead of
  // off the action's name.
  const h = brainHarness({
    actions: [{
      name: 'brake',
      label: { en: 'Brake', zh: '刹住' },
      say: 'Drive a moment, then stop.',
      args: { type: 'object', properties: {} },
      run: [
        { verb: 'drive', args: { drive: 'forward', steer: 'straight', ms: 600 } },
        { verb: 'halt', args: {} },
      ],
    }],
    reply: say('', [{ id: 'b1', name: 'brake', args: {} }]),
  });
  await h.brain.handle('往前一点然后停');
  await flushMicrotasks();

  assert.deepEqual(h.events.filter((e) => e.op !== 'earcon'),
    [{ op: 'stop' }], 'the halt is the only thing that reaches the executor');
});

// --- The pet body: it poses and barks, and it never speaks ------------------

test('pose offers exactly the three poses', () => {
  assert.deepEqual(byName(PET, 'pose').function.parameters.properties.name.enum, ['sit', 'shake', 'spin', 'stand', 'lie']);
});

test('toolsOf: pet gets pose and play_sound; no other body is offered pose', () => {
  assert.deepEqual(namesOf(PET), ['play_sound', 'pose']);
  assert.deepEqual(namesOf(TOY), ['cruise', 'move', 'play_sound', 'set_reply_language', 'stop']);
  assert.deepEqual(namesOf(DRY), namesOf(TOY));
  assert.deepEqual(namesOf(STILL), ['set_reply_language']);
});

test('pose: rejected unless one of the three', () => {
  const r = validate([
    { id: 'a', name: 'pose', args: { name: 'roll' }, rawArguments: '{"name":"roll"}' },
    { id: 'b', name: 'pose', args: { name: 'sit' }, rawArguments: '{"name":"sit"}' },
  ], PET);
  assert.deepEqual(r.actions, [{ name: 'pose', steps: [{ verb: 'pose', args: { pose: 'sit' } }] }]);
  assert.equal(r.dropped, 1);
  assert.equal(r.hadMoveIntent, false, 'a pose is not a request to move');
  assert.match(r.reasons[0], /pose: rejected.*sit\/shake\/spin\/stand\/lie/);
});

test('pet prompt: a dog that poses and barks, no driving, no spoken rules', () => {
  const p = buildSystemPrompt({ replyLang: 'zh', body: resolveBody('pet') });
  assert.match(p, /golden retriever/i);
  assert.match(p, /`pose`/);
  assert.doesNotMatch(p, /wheels|cruise|read aloud|Always reply in/);
});

test('the car and still prompts are unchanged by pet', () => {
  // The pet branch is a third body, not an edit to the first two: the words
  // that make the car a car and the still thing still are exactly as they were.
  assert.equal(buildSystemPrompt({ replyLang: null }), SYSTEM_PROMPT);
  assert.equal(buildSystemPrompt({ replyLang: null, body: resolveBody('none') }), SYSTEM_PROMPT_STILL);
  for (const p of [SYSTEM_PROMPT, SYSTEM_PROMPT_STILL]) {
    assert.doesNotMatch(p, /golden retriever|`pose`|never write words/i);
  }
});

test('pet never speaks, even when the model writes words', async () => {
  // The user's call (spec §4.3): a dog barks. A model that answers in words
  // anyway is not sent to the voice, and the trace says why it went quiet.
  const h = brainHarness({ id: 'pet', reply: say('汪！', [
    { id: 'p1', name: 'pose', args: { name: 'sit' } },
    { id: 's1', name: 'play_sound', args: { name: 'bark' } },
  ]) });
  await h.brain.handle('坐下');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events.filter((e) => e.op === 'speak'), [], 'nothing is read aloud');
  assert.deepEqual(h.events.filter((e) => e.op === 'pose'), [{ op: 'pose', name: 'sit' }]);
  assert.deepEqual(h.events.filter((e) => e.op === 'sound'), [{ op: 'sound', name: 'bark' }]);
  assert.deepEqual(h.events.filter((e) => e.op === 'earcon'), [], 'a pose is its own answer: no done beep');
  assert.match(h.traced.join('\n'), /\[turn\] pet does not speak/);
});

test('pet: an LLM failure only beeps — the line saying so is words', async () => {
  const h = brainHarness({ id: 'pet', reply: new Error('401 from provider') });
  await h.brain.handle('坐下');
  assert.deepEqual(h.events, [{ op: 'earcon', name: 'error' }]);
  assert.equal(h.faults.length, 1, 'the fault still reaches the caller');
});

test('pose runs before the sound in the same turn, so the dog moves as it barks', async () => {
  const h = brainHarness({ id: 'pet', reply: say('', [
    { id: 's1', name: 'play_sound', args: { name: 'bark' } },
    { id: 'p1', name: 'pose', args: { name: 'spin' } },
  ]) });
  await h.brain.handle('转圈');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, [{ op: 'pose', name: 'spin' }, { op: 'sound', name: 'bark' }]);
});

test('pet drops move/cruise/stop even if the model calls them', async () => {
  const h = brainHarness({ id: 'pet', reply: say('', [
    { id: 'm1', name: 'move', args: { steps: [{ drive: 'forward', steer: 'straight', duration_ms: 600 }] } },
    { id: 'c1', name: 'cruise', args: { drive: 'forward', steer: 'straight' } },
    { id: 'x1', name: 'stop', args: {} },
    { id: 'p1', name: 'pose', args: { name: 'shake' } },
  ]) });
  await h.brain.handle('往前走');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, [{ op: 'pose', name: 'shake' }]);
  assert.match(h.traced.join('\n'), /dropped — move: this body cannot/);
  assert.match(h.traced.join('\n'), /dropped — cruise: this body cannot/);
  assert.match(h.traced.join('\n'), /dropped — stop: this body cannot/);
});

test('reflex fired on a pet: it poses and barks without asking the LLM', async () => {
  const h = brainHarness({ id: 'pet', reply: say('never'), reflex: judgeSaying('fired', [
    { name: 'pose', args: { name: 'sit' }, rawArguments: '{"name":"sit"}' },
    ...BARK,
  ]) });
  await h.brain.handle('坐下');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.llm.calls.length, 0);
  assert.deepEqual(h.events, [{ op: 'pose', name: 'sit' }, { op: 'sound', name: 'bark' }]);
  assert.match(/** @type {any} */ (h.brain.history[0]).content, /you reflexes answered: pose sit; play_sound bark|reflexes answered: pose sit; play_sound bark/);
});

test('a car drops a pose the reflex fired, and says why', async () => {
  const h = brainHarness({ reply: say('never'), reflex: judgeSaying('fired', [
    { name: 'pose', args: { name: 'sit' }, rawArguments: '{"name":"sit"}' },
  ]) });
  await h.brain.handle('坐下');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.events, []);
  assert.match(h.traced.join('\n'), /\[reflex\] pose dropped: body "toy" does not do pose/);
});
