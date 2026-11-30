import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_KEY, STICKY, REFLEX_TOOLS, defaultConfig, loadConfig, saveConfig, resetSticky, layerReady,
  reflexReady, reflexMissing, normalizeReflex, DEFAULT_STATE } from '../core/config.js';
import { buildSystemPrompt, toolsOf } from '../core/brain.js';
import { TEMPLATES, registerPlugins, resolveBody } from '../core/bodies.js';
import { switchBody } from '../core/body-switch.js';

/** A localStorage stand-in. The real one is not available in node, and every
 * function under test takes it as a parameter for exactly this reason. */
function fakeStorage(/** @type {Record<string, string>} */ initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (/** @type {string} */ k) => (m.has(k) ? m.get(k) ?? null : null),
    setItem: (/** @type {string} */ k, /** @type {string} */ v) =>
      void m.set(k, String(v)),
  };
}

test('defaults are the ones spec §8.2 fixed', () => {
  const d = defaultConfig('en-US');
  assert.equal(d.lang, 'en');
  // null ≠ lang. "No preference recorded" and "prefers the UI language" are
  // different things, and the default must be the former (§11.1).
  assert.equal(d.replyLang, null);
  // Measured by waiting item ⑥, not guessed (§8.2).
  assert.equal(d.bargeIn, true);
  assert.equal(d.ttsPath, 'webaudio');
  // Off: turning the screen on is already the robot being called (2026-09-27).
  assert.equal(d.wakeWord, false);
});

test('a stored wakeWord of true survives the read, and an old config gets the default', () => {
  const on = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ wakeWord: true }) }));
  assert.equal(on.wakeWord, true);
  const old = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ bargeIn: false }) }));
  assert.equal(old.wakeWord, false);
});

test('lang is English whatever the handset says', () => {
  // Inferred from navigator.language until 2026-09-17. It was changed because
  // this is an open-source project: the default has to be the language its
  // readers share, and inferring one from the phone made the source's default
  // and the running default two different things. The zh table is still there
  // and still complete; the switcher that reaches it arrives with i18n.
  assert.equal(defaultConfig('zh-CN').lang, 'en');
  assert.equal(defaultConfig('zh').lang, 'en');
  assert.equal(defaultConfig('fr-FR').lang, 'en');
  assert.equal(defaultConfig(undefined).lang, 'en');
});

test('preferences sit flat beside the three layers, not nested (§8.2)', () => {
  const d = defaultConfig('en');
  assert.ok(!('providers' in d) && !('prefs' in d));
  assert.deepEqual(Object.keys(d.tts).sort(),
    ['apiKey', 'baseURL', 'model', 'voice']);
});

test('a config saved before the preference fields existed still reads back', () => {
  // This is the whole argument for flat-plus-a-field: an old config is just
  // missing keys, so `?? default` covers it. No version number, no migration.
  const old = { stt: { baseURL: 'a', apiKey: 'b', model: 'c' } };
  const storage = fakeStorage({ [CONFIG_KEY]: JSON.stringify(old) });
  const cfg = loadConfig(storage);
  assert.equal(cfg.stt.baseURL, 'a');
  assert.equal(cfg.llm.baseURL, '');
  assert.equal(cfg.bargeIn, true);
  assert.equal(cfg.ttsPath, 'webaudio');
  assert.equal(cfg.replyLang, null);
  // Saved before stt.prompt existed: it reads back empty, which sends none.
  assert.equal(cfg.stt.prompt, '');
});

test('stt.prompt is empty by default, and a stored one survives the read', () => {
  assert.equal(defaultConfig().stt.prompt, '');
  const storage = fakeStorage({
    [CONFIG_KEY]: JSON.stringify({ stt: { baseURL: 'a', apiKey: 'b', model: 'c', prompt: 'p' } }),
  });
  assert.equal(loadConfig(storage).stt.prompt, 'p');
});

test('an stt layer without a prompt is still ready', () => {
  // The prompt is optional. Requiring it would mark every existing setup as
  // unconfigured the moment this field shipped.
  assert.equal(layerReady({ baseURL: 'a', apiKey: 'b', model: 'c', prompt: '' }), true);
});

test('a stored bargeIn of false survives the read', () => {
  // `||` would turn it back into true here; `??` is required. The user who
  // most needs this flag remembered is the one whose device failed calibration.
  const storage = fakeStorage({
    [CONFIG_KEY]: JSON.stringify({ bargeIn: false, ttsPath: 'speechSynthesis' }),
  });
  const cfg = loadConfig(storage);
  assert.equal(cfg.bargeIn, false);
  assert.equal(cfg.ttsPath, 'speechSynthesis');
});

test('unreadable storage yields defaults rather than throwing', () => {
  assert.equal(loadConfig(fakeStorage({ [CONFIG_KEY]: 'not json' })).bargeIn, true);
  assert.equal(loadConfig(undefined).bargeIn, true);
});

test('save then load round-trips every field', () => {
  const storage = fakeStorage();
  /** @type {import('../core/config.js').Config} */
  // `reply` is written out here because it is one of the fields the load path
  // fills from the body when the file does not say: an absent one does not
  // round-trip as absent, it round-trips as the preset's answer.
  const cfg = { ...defaultConfig(), lang: 'zh', replyLang: 'en', bargeIn: false, reply: 'tts' };
  cfg.tts.voice = 'alloy';
  saveConfig(cfg, storage);
  assert.deepEqual(loadConfig(storage), cfg);
});

test('resetSticky clears exactly the two states the user cannot otherwise see', () => {
  assert.deepEqual([...STICKY], ['ttsPath', 'replyLang']);
  /** @type {import('../core/config.js').Config} */
  // lang set explicitly, not asked of defaultConfig: since 2026-09-17 that
  // returns 'en' whatever it is handed, and asserting the reset kept 'en' when
  // 'en' is also the default would pass without testing anything.
  const cfg = {
    ...defaultConfig(), lang: 'zh', replyLang: 'en', ttsPath: 'speechSynthesis',
  };
  cfg.llm.apiKey = 'keep me';
  const reset = resetSticky(cfg);
  assert.equal(reset.replyLang, null);
  assert.equal(reset.ttsPath, 'webaudio');
  assert.equal(reset.llm.apiKey, 'keep me');
  assert.equal(reset.lang, 'zh', 'lang is a visible setting, not sticky state');
});

// --- calibration ----------------------------------------------------------

test('calibration starts as "never measured", which is null and not false', () => {
  // false is a measurement result — "I checked, it is not reversed". Writing it
  // as the default would make the checklist tick itself on a car nobody has
  // touched, and the one step that stops the car driving the wrong way is
  // exactly the step people skip.
  const d = defaultConfig();
  assert.equal(d.calibration.steerSwapped, null);
  assert.equal(d.calibration.driveSwapped, null);
  assert.equal(d.calibration.bytesPerMs, null);
});

test('calibration survives a save and load', () => {
  const storage = fakeStorage();
  const cfg = { ...defaultConfig() };
  cfg.calibration = { steerSwapped: true, driveSwapped: false, bytesPerMs: 0.42 };
  saveConfig(cfg, storage);
  assert.deepEqual(
    loadConfig(storage).calibration,
    { steerSwapped: true, driveSwapped: false, bytesPerMs: 0.42 },
  );
});

test('a config saved when only ① existed loads ①b as "never measured"', () => {
  // The real migration: anybody who calibrated before today has a stored
  // calibration object with steerSwapped in it and no driveSwapped. The spread
  // has to reach inside the object, not just supply it when it is absent
  // altogether — otherwise driveSwapped reads undefined, which is neither
  // null nor a measurement, and the checklist compares it against null.
  const storage = fakeStorage();
  const old = { ...defaultConfig(), calibration: { steerSwapped: true, bytesPerMs: null } };
  storage.setItem(CONFIG_KEY, JSON.stringify(old));
  assert.equal(loadConfig(storage).calibration.driveSwapped, null);
  assert.equal(loadConfig(storage).calibration.steerSwapped, true);
});

test('a config saved before calibration existed still loads', () => {
  // Anybody who used this before today has a stored object with no calibration
  // key at all. Reading undefined.steerSwapped would throw on startup and the
  // product would not open — for a field whose whole meaning is "not measured".
  const storage = fakeStorage();
  const old = { ...defaultConfig() };
  delete (/** @type {any} */ (old).calibration);
  storage.setItem(CONFIG_KEY, JSON.stringify(old));
  assert.deepEqual(
    loadConfig(storage).calibration,
    { steerSwapped: null, driveSwapped: null, bytesPerMs: null },
  );
});

const LAYER = { baseURL: 'http://192.168.3.47:8888/v1', apiKey: 'k', model: 'jev-latest' };
const QUESTION = {
  name: 'action',
  instructions: 'Is it a move?',
  options: [
    { choice: 'left', description: 'Turn left.', actions: [{ name: 'move', args: { steps: [{ drive: 'forward', steer: 'left', duration_ms: 600 }] } }] },
    { choice: 'pass', description: 'Anything else.', actions: [] },
  ],
};

test('persona: empty by default, a stored string kept, anything else empty', () => {
  assert.equal(defaultConfig().persona, '');
  const read = (/** @type {unknown} */ persona) => loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ persona }) })).persona;
  assert.equal(read('一块面包板'), '一块面包板');
  assert.equal(read(42), '');
  assert.equal(loadConfig(fakeStorage({ [CONFIG_KEY]: '{}' })).persona, '');
});

// --- reply ----------------------------------------------------------------

test('a character with no stored reply answers the way its body is meant to', () => {
  // `reply` belongs to the character (spec §5.3), so the file need not carry
  // it: an old character follows its preset, which is exactly what it did
  // before the field existed. A new character starts as `none`, so `tts`.
  const read = (/** @type {any} */ body) => loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body }) }));
  assert.equal(defaultConfig().body.id, 'none');
  assert.equal('reply' in defaultConfig(), false, 'the default answers "follow the body", not "tts"');
  assert.equal(read({ id: 'none' }).reply, 'tts');
  assert.equal(read({ id: 'toy' }).reply, 'tts');
  assert.equal(read({ id: 'tarot' }).reply, 'tts');
  assert.equal(read({ id: 'pet' }).reply, 'clips');
  // A body of one's own follows the template it copied.
  assert.equal(read({ id: 'my-dog', template: 'pet', tools: [] }).reply, 'clips');
  // No body key at all is the old car, and a car speaks.
  assert.equal(loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ wakeWord: true }) })).reply, 'tts');
});

test('a stored reply is kept, and one the body refuses is not', () => {
  const load = (/** @type {Record<string, unknown>} */ config) =>
    loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify(config) }));
  // Kept as written, even against the preset: a pet body can speak.
  assert.equal(load({ reply: 'tts', body: { id: 'pet' } }).reply, 'tts');
  assert.equal(load({ reply: 'clips', body: { id: 'toy' } }).reply, 'clips');
  // Not a reply at all: refused rather than repaired, and the preset decides.
  for (const reply of ['loud', 42, '', null]) {
    assert.equal(load({ reply, body: { id: 'pet' } }).reply, 'clips', JSON.stringify(reply));
    assert.equal(load({ reply, body: { id: 'toy' } }).reply, 'tts', JSON.stringify(reply));
  }
});

test('a body that cannot speak refuses a stored tts, and is given clips', (t) => {
  // `replyProblem`'s other half: tts needs the speak capability. The preset
  // default for such a body is tts too, so the fallback itself has to be
  // checked, or the character would be left with a reply its body cannot carry.
  const mute = {
    ...structuredClone(TEMPLATES.none), id: 'mute-box', label: { en: 'Mute box', zh: '哑盒子' },
    capabilities: /** @type {any} */ (['hear']), channels: /** @type {any} */ (['audio-in']),
    constraints: ['You cannot speak.'],
  };
  registerPlugins({ 'mute-box': mute });
  t.after(() => registerPlugins({}));
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ reply: 'tts', body: { id: 'mute-box', template: 'mute-box' } }) }));
  assert.equal(c.reply, 'clips');
});

// --- the old character file -----------------------------------------------

test('an old body.actions is read as tools, and resolves the same actions', () => {
  // `actions` was the character's key for its own tools until 2026-11-30. It
  // still names the same thing, so an old file keeps working and the next
  // write saves it under the new key.
  const actions = [{
    name: 'pose',
    label: { en: 'Pose', zh: '做个动作' },
    say: 'Sit.',
    args: { type: 'object', properties: { name: { enum: ['sit'] } } },
    run: [{ verb: 'pose', args: { pose: '$name' } }],
  }];
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { id: 'my-dog', actions } }) }));
  assert.equal(c.body.id, 'my-dog');
  assert.deepEqual(c.body.tools, actions);
  assert.equal('actions' in c.body, false, 'the old key is gone once read');
  assert.deepEqual(resolveBody(c.body.id, c.body).actions.map((a) => a.name), ['pose']);
});

test('an old body.prompts.rules replaces the preset constraints, as it did before', () => {
  // `prompts.rules` was never an addition: it said this body's facts instead
  // of the template's. Reading it as `extraConstraints` would leave the
  // preset's wheels and duration rules in a dog's prompt.
  const body = { id: 'toy', prompts: { rules: ['Only a dog.'] } };
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body }) }));
  assert.deepEqual(c.body.constraints, ['Only a dog.']);
  assert.equal('prompts' in c.body, false);
  const resolved = resolveBody(c.body.id, c.body);
  const prompt = buildSystemPrompt({ replyLang: null, body: resolved });
  assert.match(prompt, /Only a dog\./);
  assert.doesNotMatch(prompt, /If the user wants you to move, you MUST call a tool/,
    'the preset rule is replaced, not appended');
  assert.doesNotMatch(prompt, /duration_ms: default 600/);
});

test('an old body.prompts.voice becomes the persona of a body of one\'s own', () => {
  // The five presets seed the prompt from `PRESET_PERSONA`; a body of one's
  // own has no seed, so the voice it used to carry is the only persona it has.
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'my-dog', template: 'pet', tools: [], prompts: { voice: 'You are Rex.' } },
  }) }));
  assert.equal(c.persona, 'You are Rex.');
  const prompt = buildSystemPrompt({
    replyLang: null, persona: c.persona, body: resolveBody(c.body.id, c.body),
  });
  assert.ok(prompt.startsWith('You are Rex.'));
});

test('the whole old character file migrates: actions, voice, rules and no reply', () => {
  // A file as it was written before 2026-11-30, with every legacy key at once
  // and no `reply`: `actions` was the tools list, `prompts.voice` the persona,
  // `prompts.rules` the constraints replacement, and the answer mode came from
  // the preset. Each key has its own test above; this one proves they migrate
  // together, and that the file the next save writes keeps the result.
  const actions = [{
    name: 'pose',
    label: { en: 'Pose', zh: '做个动作' },
    say: 'Sit.',
    args: { type: 'object', properties: { name: { enum: ['sit'] } } },
    run: [{ verb: 'pose', args: { pose: '$name' } }],
  }];
  const storage = fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: {
      id: 'my-dog',
      template: 'pet',
      actions,
      prompts: { voice: 'You are Rex.', rules: ['Only a dog.'] },
    },
  }) });

  const c = loadConfig(storage);
  assert.equal(c.body.id, 'my-dog');
  assert.deepEqual(c.body.tools, actions, 'actions become tools');
  assert.equal('actions' in c.body, false, 'the old key is gone once read');
  assert.equal('prompts' in c.body, false, 'the old key is gone once read');
  assert.equal(c.persona, 'You are Rex.', 'the old voice is the persona');
  assert.deepEqual(c.body.constraints, ['Only a dog.'], 'the old rules replace the pet\'s facts');
  assert.equal(c.reply, 'clips', 'the pet preset answers, and the file did not say otherwise');

  // The resolved body is the one character all of this describes: its own tool,
  // the replacement facts, and no trace of the preset's constraints in the
  // assembled prompt.
  const resolved = resolveBody(c.body.id, c.body);
  assert.deepEqual(resolved.actions.map((a) => a.name), ['pose']);
  assert.deepEqual(resolved.constraints, ['Only a dog.']);
  const prompt = buildSystemPrompt({ replyLang: null, persona: c.persona, body: resolved });
  assert.ok(prompt.startsWith('You are Rex.'));
  assert.match(prompt, /Only a dog\./);
  assert.doesNotMatch(prompt, /call\s+`pose` with that pose/, 'the pet rule is replaced, not appended');

  // Load → save → load keeps every migrated field under its new name.
  saveConfig(c, storage);
  const again = loadConfig(storage);
  assert.deepEqual(again.body.tools, actions);
  assert.deepEqual(again.body.constraints, ['Only a dog.']);
  assert.equal(again.persona, 'You are Rex.');
  assert.equal(again.reply, 'clips');
  assert.equal('prompts' in again.body, false);
  assert.equal('actions' in again.body, false);
});

test('an old body.prompts.voice does not override a preset or a written persona', () => {
  const load = (/** @type {Record<string, unknown>} */ config) =>
    loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify(config) }));
  // A preset's voice is its `PRESET_PERSONA`; promoting it would drop the
  // default creature the seed is made of.
  assert.equal(load({ body: { id: 'pet', prompts: { voice: 'You are Rex.' } } }).persona, '');
  // What the person wrote wins, always.
  assert.equal(load({
    persona: 'Mine.', body: { id: 'my-dog', tools: [], prompts: { voice: 'You are Rex.' } },
  }).persona, 'Mine.');
});

test('a stored body keeps its own extra constraints and display', () => {
  const display = { anims: 'pet', caption: { lines: 2, maxChars: 80 } };
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'pet', extraConstraints: ['Call me Rex.'], display },
  }) }));
  assert.deepEqual(c.body.extraConstraints, ['Call me Rex.']);
  assert.deepEqual(c.body.display, display);
  const resolved = resolveBody(c.body.id, c.body);
  assert.ok(resolved.constraints.includes('Call me Rex.'), 'appended to the pet\'s own facts');
  assert.deepEqual(resolved.display, display);
});

test('a stored display: null removes the template\'s display, it does not re-inherit it', () => {
  // `display: null` is the page's way of removing an override (a PATCH merges
  // and cannot drop a key). Dropping it on read would put the template's own
  // display back, so the removal would undo itself on the next load.
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'pet', template: 'tarot', display: null },
  }) }));
  assert.equal('display' in c.body, true);
  assert.equal(c.body.display, null);
  const resolved = resolveBody(c.body.id, c.body);
  assert.equal(resolved.id, 'pet');
  assert.equal(resolved.template, 'tarot');
  assert.equal(resolved.display, undefined, 'the tarot screen is not inherited');
});

test('a malformed tools entry is dropped on read, so it cannot crash the brain', () => {
  // `resolveBody` reads each tool's name, so `tools: [null]` throws there — and
  // every consumer (the robot at hello, the admin's list) calls it without a
  // guard. A hand-edited file must not take the brain down: the bad list is
  // dropped here and the template's tools apply. Refusing it stays
  // `bodyProblem`'s job when a person writes the body.
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'pet', tools: [null] }, persona: 'Mine.',
  }) }));
  assert.equal(c.body.id, 'pet');
  assert.equal('tools' in c.body, false, 'the corrupt list is not handed on');
  assert.equal(c.persona, 'Mine.');
  assert.equal(c.reply, 'clips');
  // What the consumers actually do with it: resolve, then offer the tools.
  const body = resolveBody(c.body.id, c.body);
  assert.doesNotThrow(() => resolveBody(c.body.id, c.body));
  assert.deepEqual(body.actions.map((a) => a.name), ['pose', 'play_sound'], 'the pet\'s own tools');
  assert.doesNotThrow(() => toolsOf(body));
  assert.deepEqual(toolsOf(body).map((tool) => tool.function.name), ['pose', 'play_sound']);
  assert.doesNotThrow(() => buildSystemPrompt({ replyLang: null, body }));
});

test('a malformed trigger entry is dropped on read too', () => {
  // The same throw: `resolveBody` filters triggers by `t.action`.
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'toy', triggers: [null] },
  }) }));
  assert.equal('triggers' in c.body, false);
  assert.doesNotThrow(() => resolveBody(c.body.id, c.body));
  assert.equal('tools' in c.body, false);
});

test('a constraints replacement survives a save and a load', () => {
  // The legacy migration turns `prompts.rules` into `constraints`; the next
  // write saves the new key, and reading it back must keep the replacement, or
  // the preset's own facts return after a restart.
  const store = fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'toy', prompts: { rules: ['Only a dog.'] } },
  }) });
  const first = loadConfig(store);
  assert.deepEqual(first.body.constraints, ['Only a dog.']);
  saveConfig(first, store);
  const second = loadConfig(store);
  assert.deepEqual(second.body, first.body);
  assert.deepEqual(resolveBody(second.body.id, second.body).constraints, ['Only a dog.']);

  // When a page writes the new key beside a leftover `prompts`, the new key is
  // the answer: it is where the replacement lives now.
  const merged = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'toy', constraints: ['New.'], prompts: { rules: ['Old.'] } },
  }) }));
  assert.deepEqual(merged.body.constraints, ['New.']);
});

test('an extra-constraints list that is not a list of strings is dropped', () => {
  // Load is not the place to refuse a body — that is `bodyProblem`, when it is
  // written. A list a prompt cannot join is not a list, so it costs that key.
  for (const extraConstraints of ['one line', ['ok', 3], 42]) {
    const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { id: 'pet', extraConstraints } }) }));
    assert.equal('extraConstraints' in c.body, false, JSON.stringify(extraConstraints));
  }
});

test('reflex is off by default: no layer and no question', () => {
  const d = defaultConfig();
  assert.deepEqual(d.reflex, {
    baseURL: '', apiKey: '', model: '', enabled: true, threshold: 0.8, state: DEFAULT_STATE, question: null,
  });
  assert.equal(DEFAULT_STATE, 'Robot said: "{robot}"\nPerson said: "{person}"');
  assert.equal(reflexReady(d.reflex), false);
});

test('a config saved before the question existed loads with the reflex off', () => {
  // Configurable reflex spec §2.3: three connection fields and no question is
  // today's 小黑 — off until the admin picks a preset.
  const storage = fakeStorage({ [CONFIG_KEY]: JSON.stringify({ reflex: LAYER }) });
  const r = loadConfig(storage).reflex;
  assert.equal(layerReady(r), true);
  assert.equal(r.question, null);
  assert.equal(reflexReady(r), false);
});

test('a stored reflex with a question survives the read, and is on', () => {
  const reflex = { ...LAYER, enabled: true, threshold: 0.6, state: 'Person said: {person}', question: QUESTION };
  const r = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ reflex }) })).reflex;
  assert.deepEqual(r, reflex);
  assert.equal(reflexReady(r), true);
});

test('a reflex switched off keeps its question and does not run', () => {
  const reflex = { ...LAYER, enabled: false, question: QUESTION };
  const r = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ reflex }) })).reflex;
  assert.equal(r.enabled, false);
  assert.deepEqual(r.question, QUESTION);
  assert.equal(reflexReady(r), false);
  assert.deepEqual(reflexMissing(r), []);
});

test('normalizeReflex: a reflex saved before the switch existed is on', () => {
  assert.equal(normalizeReflex({ ...LAYER, question: QUESTION }).enabled, true);
  assert.equal(normalizeReflex({ enabled: 'no' }).enabled, true);
});

test('reflexMissing names what the reflex still needs, in page order', () => {
  assert.deepEqual(reflexMissing(defaultConfig().reflex), ['baseURL', 'apiKey', 'model', 'question']);
  assert.deepEqual(reflexMissing({ ...defaultConfig().reflex, ...LAYER }), ['question']);
  assert.deepEqual(reflexMissing({ ...defaultConfig().reflex, ...LAYER, apiKey: '', question: /** @type {any} */ (QUESTION) }), ['apiKey']);
});

test('normalizeReflex: bad threshold and state fall back to the defaults', () => {
  for (const threshold of [-0.1, 1.1, '0.5', NaN, null]) {
    assert.equal(normalizeReflex({ threshold }).threshold, 0.8, String(threshold));
  }
  assert.equal(normalizeReflex({ threshold: 0 }).threshold, 0);
  assert.equal(normalizeReflex({ threshold: 1 }).threshold, 1);
  assert.equal(normalizeReflex({ state: 'no placeholder' }).state, DEFAULT_STATE);
  assert.equal(normalizeReflex({ state: 42 }).state, DEFAULT_STATE);
});

test('normalizeReflex: a question needs a name, instructions and two good options', () => {
  assert.equal(normalizeReflex({ question: { ...QUESTION, name: '' } }).question, null);
  assert.equal(normalizeReflex({ question: { ...QUESTION, instructions: 3 } }).question, null);
  assert.equal(normalizeReflex({ question: { ...QUESTION, options: 'x' } }).question, null);
  assert.equal(normalizeReflex({ question: { ...QUESTION, options: [QUESTION.options[0]] } }).question, null);
  assert.equal(normalizeReflex({ question: 'action' }).question, null);
});

test('a reflex option may carry a pose action, which survives the read', () => {
  const q = normalizeReflex({ question: { ...QUESTION, options: [
    { choice: 'sit', description: 'Sit down.', actions: [
      { name: 'pose', args: { name: 'sit' } },
      { name: 'play_sound', args: { name: 'bark' } },
    ] },
    QUESTION.options[1],
  ] } }).question;
  assert.deepEqual(q?.options[0].actions, [
    { name: 'pose', args: { name: 'sit' } },
    { name: 'play_sound', args: { name: 'bark' } },
  ]);
});

test('normalizeReflex: bad options and bad actions are dropped one by one', () => {
  const q = normalizeReflex({ question: { ...QUESTION, options: [
    ...QUESTION.options,
    { choice: 'left', description: 'duplicate', actions: [] },
    { choice: '', description: 'empty', actions: [] },
    { choice: 'right', description: 7, actions: [] },
    { choice: 'stop', description: 'Stop.', actions: [
      { name: 'stop', args: {} },
      // Survives: the parse layer only checks shape. `set_reply_language`
      // writes config and is not an action, but whether the body can do a
      // thing is a trigger-time question, not one this layer can answer.
      { name: 'set_reply_language', args: { lang: 'en' } },
      { name: 'move', args: [] },
      'stop',
    ] },
    { choice: 'odd', description: 'no actions array', actions: 'stop' },
  ] } }).question;
  assert.deepEqual(q?.options.map((o) => o.choice), ['left', 'pass', 'stop', 'odd']);
  assert.deepEqual(q?.options[2].actions, [
    { name: 'stop', args: {} },
    { name: 'set_reply_language', args: { lang: 'en' } },
  ]);
  assert.deepEqual(q?.options[3].actions, []);
});

test('a saved reflex keeps an action this body cannot do', () => {
  // The body is not known at parse time, and an action is not illegal just
  // because the five templates do not carry it: a person's own body may.
  // "Can this body do it" is decided when the reflex fires, against the
  // resolved body's actions, and the editor says so. Dropping it here would
  // lose the configuration for good when the user switches body and back.
  const actions = [{ name: 'wag', args: { times: 2 } }];
  const reflex = { ...LAYER, question: { ...QUESTION, options: [
    { ...QUESTION.options[0], actions },
    QUESTION.options[1],
  ] } };
  const r = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ reflex }) })).reflex;
  assert.deepEqual(r.question?.options[0].actions, actions);
});

test('a reflex may call every action a body can carry out, and draw_card', () => {
  assert.ok(REFLEX_TOOLS.includes('draw_card'));
  assert.ok(REFLEX_TOOLS.includes('pose'));
});

test('a new character has no body worth speaking of', () => {
  // Nothing is picked yet. A brand-new character is not a car by accident:
  // the admin asks, and until it answers there are no wheels to promise.
  assert.deepEqual(defaultConfig().body, { id: 'none' });
});

test('a file with no body key at all is still a toy', () => {
  // Every character written before this field existed was a car. The two
  // cases differ on purpose: absent means "the old default", `none` is a
  // choice somebody made (or a fresh character).
  const old = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ wakeWord: true }) }));
  assert.deepEqual(old.body, { id: 'toy' });
});

test('a stored body.id survives the read', () => {
  for (const id of ['toy', 'dry-run', 'none', 'pet', 'tarot']) {
    const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { id } }) }));
    assert.equal(c.body.id, id);
  }
});

test('the body that drives kept its old id readable', () => {
  /** @param {any} body */
  const load = (body) => loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body }) }));
  assert.equal(load({ id: 'car' }).body.id, 'toy', 'a file saved before the rename');
  assert.equal(load({ motion: 'car' }).body.id, 'toy', 'a file saved before the field was renamed');
  assert.equal(load({ id: 'toy' }).body.id, 'toy');
});

test('an old body.motion becomes body.id, and the old key is gone', () => {
  const saved = { name: 'A', body: { motion: 'pet' } };
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify(saved) }));
  assert.equal(c.body.id, 'pet');
  // The default file written before this field was renamed: same five names.
  assert.equal('motion' in c.body, false);
  // An id wins over a leftover motion, so a half-migrated file is not a trap.
  const both = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { id: 'tarot', motion: 'pet' } }) }));
  assert.equal(both.body.id, 'tarot');
});

test('an unknown id falls to none, and does not throw', () => {
  // A hand-edited file with a typo must not claim wheels. `none` is the body
  // that promises nothing, and the id is still readable enough to be fixed.
  for (const body of [{ id: 'Car' }, { id: 'dryrun' }, { id: 42 }, { id: null }, { id: '' }, { motion: 'bogus' }]) {
    const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body }) }));
    assert.equal(c.body.id, 'none', `body ${JSON.stringify(body)}`);
  }
  const notObject = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: 'car' }) }));
  assert.equal(notObject.body.id, 'none');
});

test('a known body keeps its id and the rest of the patch', () => {
  // The stored value is the patch, not a resolved body: no template is
  // flattened in, and no key the file did not have is invented. An old
  // `prompts.rules` is the one key that is rewritten on the way in: it becomes
  // the constraints it always was.
  const body = {
    id: 'pet',
    template: 'pet',
    label: { en: 'Rex', zh: '雷克斯' },
    prompts: { rules: ['Only a dog.'] },
    triggers: [{ on: 'button', action: 'pose' }],
  };
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { ...body, wheels: true } }) }));
  assert.deepEqual(c.body, {
    id: 'pet',
    template: 'pet',
    label: { en: 'Rex', zh: '雷克斯' },
    constraints: ['Only a dog.'],
    triggers: [{ on: 'button', action: 'pose' }],
  });
});

test('a malformed prompts patch is dropped, and the template\'s own words apply', () => {
  // `prompts.rules` is joined by buildSystemPrompt, so a string here would
  // throw inside the prompt and read from outside as an LLM failure. Load
  // catches it: one bad field costs that field, not the character.
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'toy', prompts: { rules: 'text' } },
  }) }));
  assert.equal(c.body.id, 'toy');
  assert.equal('prompts' in c.body, false, 'the malformed key is gone, not passed on');
  const body = resolveBody(c.body.id, c.body);
  assert.doesNotThrow(() => buildSystemPrompt({ replyLang: null, body }));
  assert.match(buildSystemPrompt({ replyLang: null, body }), /Your reply is read aloud/);

  // Both halves are checked the same way: an empty voice is no voice, and a
  // rules list with a non-string in it is not a list of rules.
  for (const prompts of [{ voice: '' }, { voice: 7 }, { rules: ['ok', 3] }, { rules: [] , voice: ' ' }, 'x']) {
    const bad = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { id: 'toy', prompts } }) }));
    assert.equal('prompts' in bad.body, false, JSON.stringify(prompts));
  }
});

test('a malformed prompts.rules does not cost an old body its voice', () => {
  // `promptsOf` drops the whole key when `rules` is not a list, because the
  // prompt joins it. The persona is a separate fact and used to be recovered
  // from the same object: a bad rules value must not silently erase the voice a
  // body of one's own carried.
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'my-dog', template: 'pet', tools: [], prompts: { voice: 'You are Rex.', rules: 'text' } },
  }) }));
  assert.equal(c.persona, 'You are Rex.');
});

test('the page\'s "use the template" sends null, which reads as inherited', () => {
  // A PATCH merges and cannot drop a key, so the admin removes the override by
  // sending null. It is not a tools list, so the next read drops it and the
  // template's own actions apply again; an emptied trigger list stays explicit.
  // Both names are read: `tools` is the key, `actions` is what a page built
  // before the rename sends.
  for (const key of ['tools', 'actions']) {
    const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
      body: { id: 'toy', [key]: null, triggers: [] },
    }) }));
    assert.equal(key in c.body, false, key);
    assert.equal('tools' in c.body, false);
    assert.deepEqual(c.body.triggers, []);
    assert.deepEqual(resolveBody(c.body.id, c.body).actions.map((a) => a.name), ['move', 'cruise', 'stop', 'play_sound']);
  }
  // A stale `actions` list does not undo the `tools: null` a page sent after
  // the rename: once the file has the new key, it is the one that answers.
  const renamed = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({
    body: { id: 'toy', tools: null, actions: [{ name: 'stop', run: [{ verb: 'halt' }] }] },
  }) }));
  assert.equal('tools' in renamed.body, false);
  assert.deepEqual(resolveBody(renamed.body.id, renamed.body).actions.map((a) => a.name),
    ['move', 'cruise', 'stop', 'play_sound']);
});

test('a switch to a template is not undone by a stale actions list on disk', () => {
  // The page's switch writes `tools: null`; a PATCH merge can leave the old
  // `actions` array beside it. The null is the key's answer, so the template's
  // own tools apply rather than the list the character is leaving behind.
  const stale = { name: 'stop', label: { en: 'Stop', zh: '停' }, say: 'Stop.', run: [{ verb: 'halt' }] };
  const { body } = switchBody({ id: 'none', template: 'none' }, 'pet', [], (id) => id === 'none' || id === 'pet', () => null);
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { ...body, actions: [stale] } }) }));
  assert.equal('tools' in c.body, false);
  assert.equal('actions' in c.body, false);
  assert.deepEqual(resolveBody(c.body.id, c.body).actions.map((a) => a.name), ['pose', 'play_sound']);
});

test('a body that carries tools is kept as written, id included', () => {
  // A body of one's own is told apart by carrying tools (or by naming the
  // template it copied), not by its id, so an id the templates do not know is
  // not a typo in this case. The admin reads the id back, so rewriting it to
  // `none` made a user body show as "Voice only".
  const tools = [{
    name: 'pose',
    label: { en: 'Pose', zh: '做个动作' },
    say: 'Sit.',
    args: { type: 'object', properties: { name: { enum: ['sit'] } } },
    run: [{ verb: 'pose', args: { pose: '$name' } }],
  }];
  const body = { id: 'my-dog', template: 'pet', label: { en: 'My dog', zh: '我的狗' }, tools };
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body }) }));
  assert.equal(c.body.id, 'my-dog');
  assert.deepEqual(c.body.tools, tools);
  assert.equal(c.body.template, 'pet');
  assert.deepEqual(c.body.label, body.label);

  // An id with no tools and no template is still a typo, not a body.
  const typo = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { id: 'my-dog' } }) }));
  assert.equal(typo.body.id, 'none');

  // Through the real pair, not just the read: what saveConfig writes is what
  // loadConfig reads back, the whole body as the user wrote it.
  const store = fakeStorage();
  saveConfig(/** @type {any} */ ({ ...defaultConfig(), body }), store);
  assert.deepEqual(loadConfig(store).body, c.body, 'the same body after a save and a load');
});

test('an actions-only body with no id has one face, and it is not the toy', () => {
  // `actions` alone says the body is one's own, but there is no id to keep.
  // `{ id: undefined }` would read as `toy` in the brain (`body?.id ?? 'toy'`)
  // and as `none` in the admin (`resolveBody`): one file, two bodies. The
  // fallback is `none`, so both sides agree.
  const actions = [{
    name: 'pose',
    label: { en: 'Pose', zh: '做个动作' },
    say: 'Sit.',
    args: { type: 'object', properties: { name: { enum: ['sit'] } } },
    run: [{ verb: 'pose', args: { pose: '$name' } }],
  }];
  const c = loadConfig(fakeStorage({ [CONFIG_KEY]: JSON.stringify({ body: { actions } }) }));
  assert.equal(c.body.id, 'none');
  // What the brain resolves from the stored body, and what the admin resolves
  // from the id it reads back: the same body either way.
  const asBrain = resolveBody(c.body.id ?? 'toy', c.body);
  const asAdmin = resolveBody(c.body.id, c.body);
  assert.equal(asBrain.id, 'none');
  assert.equal(asAdmin.id, 'none');
  assert.equal(asBrain.template, 'none');
  assert.equal(asAdmin.template, 'none');
  assert.deepEqual(asAdmin.actions.map((a) => a.name), ['pose']);
  assert.deepEqual(asAdmin.fixedTools, ['set_reply_language']);
});
