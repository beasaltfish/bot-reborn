import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEMPLATES, TEMPLATE_IDS, bodyById, bodyProblem, labelOf, pluginBodies, registerPlugins, resolveBody,
  PRESET_PERSONA, crossProblem, defaultReply, displayProblem, hardwareProblem, replyProblem, toolsProblem,
  triggersProblem,
} from '../core/bodies.js';
import { DEFAULT_PERSONA } from '../core/persona.js';
import { pluginBody, pointCommand, pointResources } from './fixtures/plugin.js';

/** Every template, in the admin's order. The table is the only list. */
const BODIES = Object.values(TEMPLATES);

/** The parts a way asks for, in order. A need is `{ part }`, not a bare string,
 * because the wand is a part that is optional. */
const parts = (/** @type {{ needs: { part: string }[] }} */ way) => way.needs.map((n) => n.part);

/** A body written by hand, to be broken one field at a time. */
const row = () => structuredClone(TEMPLATES.pet);

test('the five templates exist, with unique ids and a preview each', () => {
  assert.deepEqual(TEMPLATE_IDS, ['none', 'pet', 'tarot', 'dry-run', 'toy']);
  for (const body of BODIES) {
    assert.equal(bodyProblem(body), null, body.id);
    assert.ok(body.label.en && body.label.zh, body.id);
    assert.ok(body.preview, body.id);
  }
  assert.equal(bodyById('pet')?.actions.some((a) => a.name === 'pose'), true);
  assert.equal(bodyById('nope'), undefined);
});

test('a preset carries constraints and display, not persona or reply', () => {
  const pet = TEMPLATES.pet;
  assert.equal('reply' in pet, false);
  assert.equal('prompts' in pet, false);
  assert.equal('firmware' in pet, false);
  assert.ok(pet.constraints.some((line) => line.includes('Never write words')));
  assert.deepEqual(pet.channels, ['audio-in', 'audio-out', 'screen']);
  assert.ok(pet.display);
  assert.equal(pet.display.anims, 'pet');
  assert.equal(PRESET_PERSONA.pet.startsWith(DEFAULT_PERSONA), true);
  assert.match(PRESET_PERSONA.pet, /golden retriever/);
  assert.equal(defaultReply('pet'), 'clips');
  assert.equal(defaultReply('toy'), 'tts');
});

test('replyProblem refuses tts without speak', () => {
  const still = TEMPLATES.none;
  assert.equal(replyProblem('tts', still), null);
  assert.equal(replyProblem('clips', still), null);
  assert.match(replyProblem('tts', { ...still, capabilities: ['hear', 'show'] }) ?? '', /speak/);
  assert.match(replyProblem('loud', still) ?? '', /tts|clips/);
});

test('resolveBody replaces tools, appends extra constraints, merges display', () => {
  const base = resolveBody('pet');
  const own = resolveBody('pet', {
    extraConstraints: ['Speak like a pirate.'],
    display: { anims: 'cat', caption: { lines: 2, maxChars: 40 } },
  });
  assert.deepEqual(own.constraints.slice(0, base.constraints.length), base.constraints);
  assert.equal(own.constraints.at(-1), 'Speak like a pirate.');
  assert.ok(own.display);
  // A written `anims` still wins over the template's.
  assert.equal(own.display.anims, 'cat');
  assert.deepEqual(own.display.caption, { lines: 2, maxChars: 40 });
});

test('a caption override does not pin the template anims across a switch', () => {
  const display = { caption: { lines: 2, maxChars: 40 } };
  const pet = resolveBody('pet', { display });
  assert.deepEqual(pet.display, { anims: 'pet', caption: display.caption });

  const tarot = resolveBody('pet', { template: 'tarot', display });
  assert.deepEqual(tarot.display, { anims: 'tarot', caption: display.caption });

  // The same merge keeps an explicit removal beside the base animation.
  const off = resolveBody('pet', { display: { caption: null } });
  assert.deepEqual(off.display, { anims: 'pet', caption: null });

  // A malformed override is not spread into an object: the typo must reach
  // `displayProblem` whole.
  const malformed = resolveBody('pet', { display: /** @type {any} */ ('screen') });
  assert.equal(malformed.display, 'screen');
  assert.match(displayProblem(malformed) ?? '', /not an object/);
});

test('a malformed base display is not spread under the override', () => {
  registerPlugins({
    'bad-display': /** @type {any} */ ({ ...pluginBody({ id: 'bad-display' }), display: 'screen' }),
  });
  try {
    const resolved = resolveBody('bad-display', { display: { caption: { lines: 2, maxChars: 40 } } });
    assert.deepEqual(resolved.display, { caption: { lines: 2, maxChars: 40 } });
  } finally {
    registerPlugins({});
  }
});

test('five templates say what today says: same actions, same names', () => {
  assert.deepEqual(TEMPLATES.toy.actions.map((a) => a.name), ['move', 'cruise', 'stop', 'play_sound']);
  assert.deepEqual(TEMPLATES.pet.actions.map((a) => a.name), ['pose', 'play_sound']);
  assert.deepEqual(TEMPLATES.tarot.actions.map((a) => a.name), ['draw_card']);
  assert.deepEqual(TEMPLATES.none.actions, []);
  assert.deepEqual(TEMPLATES['dry-run'].actions.map((a) => a.name), TEMPLATES.toy.actions.map((a) => a.name));
});

test('an action without its capability is refused', () => {
  assert.match(bodyProblem({ ...row(), capabilities: ['hear', 'speak'] }) ?? '', /show/);
});

test('draw needs a screen, not a wand', () => {
  assert.equal(TEMPLATES.tarot.capabilities.includes(/** @type {any} */ ('sense')), false);
  assert.match(bodyProblem({ ...structuredClone(TEMPLATES.tarot), capabilities: ['hear', 'speak'] }) ?? '', /show/);
  const tarot = bodyById('tarot');
  const wand = tarot?.ways[0].needs.find((n) => n.part === 'wand');
  assert.equal(wand?.optional, true, 'the wand is optional: the screen is what a draw needs');
});

test('a body with a pose action and a draw action is refused', () => {
  // One screen, one surface: the pet's animator and the tarot's would fight
  // over the same display, so a body may have one or the other.
  const both = {
    ...structuredClone(TEMPLATES.toy),
    capabilities: /** @type {any} */ (['hear', 'speak', 'show']),
    actions: [structuredClone(TEMPLATES.pet.actions[0]), structuredClone(TEMPLATES.tarot.actions[0])],
  };
  assert.match(bodyProblem(both) ?? '', /one screen|both pose and draw/);
});

test('a draw step needs returns: true, and a returning action is exactly one draw', () => {
  const tarot = structuredClone(TEMPLATES.tarot);
  const draw = tarot.actions[0];
  assert.equal(bodyProblem(tarot), null, 'the template is the one legal shape');

  // The reverse of the old check: a draw that does not say `returns` is
  // resolved in the brain and does nothing. Silently, until now.
  const mute = { ...tarot, actions: [{ ...draw, returns: /** @type {any} */ (undefined) }] };
  assert.match(bodyProblem(mute) ?? '', /draw step but does not return/);

  // ... and `returns` still means one draw, not a programme with a draw in it.
  const busy = {
    ...tarot,
    actions: [{ ...draw, run: [{ verb: 'draw' }, { verb: 'pose', args: { pose: 'sit' } }] }],
  };
  assert.match(bodyProblem(busy) ?? '', /only from a single draw or a single command that returns/);
});

test('a schema keyword with the wrong value shape is refused, not thrown at call time', () => {
  // `required: true` passes a name check and then `for…of true` is a TypeError
  // on every turn; `enum: 'forward'` silently becomes a substring test.
  const badRequired = structuredClone(TEMPLATES.toy);
  badRequired.actions[0].args = /** @type {any} */ ({ type: 'object', required: true });
  assert.match(bodyProblem(badRequired) ?? '', /required/);

  const badEnum = structuredClone(TEMPLATES.toy);
  badEnum.actions[0].args = /** @type {any} */ ({
    type: 'object',
    properties: { name: { enum: 'forward' } },
  });
  assert.match(bodyProblem(badEnum) ?? '', /enum/);

  const badType = structuredClone(TEMPLATES.toy);
  badType.actions[0].args = /** @type {any} */ ({ type: 'object', properties: { name: { type: 'nil' } } });
  assert.match(bodyProblem(badType) ?? '', /\.type/);

  const badBound = structuredClone(TEMPLATES.toy);
  badBound.actions[0].args = /** @type {any} */ ({
    type: 'object',
    properties: { name: { type: 'string', maxItems: '3' } },
  });
  assert.match(bodyProblem(badBound) ?? '', /maxItems/);
});

test('an action name must be one the model could call, and only once', () => {
  const body = row();
  assert.match(bodyProblem({ ...body, actions: [{ ...body.actions[1], name: 'Play Sound' }] }) ?? '', /Play Sound/);
  assert.match(bodyProblem({ ...body, actions: [body.actions[1], structuredClone(body.actions[1])] }) ?? '', /play_sound/);
});

test('the tool that writes config is not an action a body may take', () => {
  // The caller adds it to every body; an action with its name would be offered
  // twice and shadowed. `bodyProblem` says so where a person can read it,
  // rather than `toolsOf` throwing when the body is put to work.
  const body = row();
  assert.match(
    bodyProblem({ ...body, actions: [{ ...body.actions[1], name: 'set_reply_language' }] }) ?? '',
    /set_reply_language.*may not take its name/,
  );
});

test('a trigger has to name an action the body actually has', () => {
  const tarot = structuredClone(TEMPLATES.tarot);
  assert.deepEqual(tarot.triggers, [{ on: 'shake', action: 'draw_card' }]);
  assert.equal(triggersProblem(tarot), null);
  assert.match(triggersProblem({ ...tarot, actions: [] }) ?? '', /draw_card/);
  assert.match(
    bodyProblem({ ...tarot, actions: [], triggers: [{ on: 'shake', action: 'draw_card' }] }) ?? '',
    /draw_card/,
  );
});

test('a copied tarot body can shed the shake that no longer has an action', () => {
  // The trigger follows the template's action. Replacing that action must not
  // leave a body permanently invalid with no way to remove the trigger.
  const pose = structuredClone(TEMPLATES.pet.actions[0]);
  assert.deepEqual(resolveBody('copy').triggers, undefined);
  assert.deepEqual(resolveBody('mine', { template: 'tarot' }).triggers, [{ on: 'shake', action: 'draw_card' }]);
  const mine = resolveBody('mine', { template: 'tarot', actions: [pose] });
  assert.equal(mine.triggers, undefined);
  assert.equal(bodyProblem(mine), null);

  // A trigger the person declares survives when its action does.
  const own = resolveBody('mine', {
    template: 'pet',
    actions: [structuredClone(TEMPLATES.tarot.actions[0])],
    triggers: [{ on: 'shake', action: 'draw_card' }],
  });
  assert.deepEqual(own.triggers, [{ on: 'shake', action: 'draw_card' }]);
  assert.equal(bodyProblem(own), null);

  // And one that names nothing the body has is dropped — leaving an explicit
  // empty list, so reading it back does not inherit the template's again.
  const dropped = resolveBody('mine', {
    template: 'pet',
    triggers: [{ on: 'shake', action: 'draw_card' }],
  });
  assert.deepEqual(dropped.triggers, []);
  assert.equal(bodyProblem(dropped), null);
});

test('an emptied trigger list stays empty when it is read back', () => {
  // Absent means "inherit the template's", so a deleted shake must resolve to
  // an explicit empty list, or the admin's delete undoes itself on reload.
  const emptied = resolveBody('mine', { template: 'tarot', triggers: [] });
  assert.deepEqual(emptied.triggers, []);
  assert.equal(bodyProblem(emptied), null);

  const again = resolveBody('mine', emptied);
  assert.deepEqual(again.triggers, []);
  assert.equal(bodyProblem(again), null);

  // Absent still inherits: a plain copy of the tarot reader keeps its shake.
  assert.deepEqual(resolveBody('mine', { template: 'tarot' }).triggers, [{ on: 'shake', action: 'draw_card' }]);
});

test('a trigger that is not a list resolves to no triggers instead of throwing', () => {
  const mine = resolveBody('mine', { template: 'tarot', triggers: /** @type {any} */ ('shake') });
  assert.deepEqual(mine.triggers, []);
  assert.equal(bodyProblem(mine), null);
});

test('a trigger has to be one the hardware can report', () => {
  const tarot = structuredClone(TEMPLATES.tarot);
  assert.equal(bodyProblem(tarot), null);
  assert.equal(bodyProblem({ ...tarot, triggers: [{ on: 'button', action: 'draw_card' }] }), null);
  assert.match(
    bodyProblem({ ...tarot, triggers: [/** @type {any} */ ({ on: 'wobble', action: 'draw_card' })] }) ?? '',
    /wobble/,
  );
});


test('constraints and channels are data the body has to carry', () => {
  const pet = row();
  assert.match(bodyProblem({ ...pet, constraints: /** @type {any} */ ('text') }) ?? '', /constraints/);
  assert.match(bodyProblem({ ...pet, constraints: ['ok', /** @type {any} */ (3)] }) ?? '', /constraints/);
  assert.match(bodyProblem({ ...pet, channels: /** @type {any} */ ('screen') }) ?? '', /channels/);
  assert.match(bodyProblem({ ...pet, channels: /** @type {any} */ (['telepathy']) }) ?? '', /telepathy/);
  assert.match(bodyProblem({ ...pet, channels: ['audio-in', 'audio-out'] }) ?? '', /screen/);
  assert.equal(bodyProblem(pet), null);
});

test('a constraint patch replaces the list; extraConstraints append', () => {
  const own = resolveBody('pet', { constraints: ['Only a dog.'] });
  assert.deepEqual(own.constraints, ['Only a dog.']);

  const more = resolveBody('pet', { extraConstraints: ['Speak like a pirate.'] });
  assert.deepEqual(more.constraints, [...TEMPLATES.pet.constraints, 'Speak like a pirate.']);
});

test('a malformed constraints patch survives resolveBody and is refused', () => {
  // The real entry point is `resolveBody`: silently dropping the typo would
  // make a body read as if it had said nothing, instead of refusing it.
  const mine = resolveBody('mine', {
    template: 'pet',
    constraints: /** @type {any} */ ('Say it plainly.'),
  });
  assert.equal(mine.constraints, 'Say it plainly.');
  assert.match(bodyProblem(mine) ?? '', /constraints/);
});

test('display null removes the override instead of inheriting it', () => {
  const base = resolveBody('pet');
  assert.equal(base.display?.anims, 'pet');
  const bare = resolveBody('pet', { display: null });
  assert.equal('display' in bare, false);
  assert.equal(bodyProblem(bare), null);
});

test('a display needs a screen, and caption values are positive integers', () => {
  const pet = row();
  assert.equal(displayProblem(pet), null);
  assert.match(displayProblem({ ...pet, channels: ['audio-in', 'audio-out'] }) ?? '', /screen/);
  const noShow = crossProblem({ ...pet, actions: [], capabilities: ['hear', 'speak'] }) ?? '';
  assert.match(noShow, /display needs the show capability/);
  assert.doesNotMatch(noShow, /screen/, 'the screen is there; only the capability is missing');
  assert.match(
    displayProblem({ ...pet, display: { caption: { lines: 0, maxChars: 40 } } }) ?? '',
    /lines/,
  );
  assert.match(
    displayProblem({ ...pet, display: { anims: 'pet', caption: { lines: 2, maxChars: 0 } } }) ?? '',
    /maxChars/,
  );
});

test('a screen-less body may keep a bare caption removal, but not an anims or a caption', () => {
  const none = resolveBody('none');
  // Closing a caption on a screen body writes `{ caption: null }`; switching to
  // a voice-only body must not then refuse the character for holding it.
  const removed = resolveBody('none', { display: { caption: null } });
  assert.equal(displayProblem(removed), null);
  assert.equal(crossProblem(removed), null);
  assert.equal(bodyProblem(removed), null);

  // An absent caption is the same removal.
  assert.equal(displayProblem({ ...none, display: { caption: undefined } }), null);

  // Anything that would actually draw still needs the glass.
  assert.match(displayProblem({ ...none, display: { anims: 'pet' } }) ?? '', /screen/);
  assert.match(
    displayProblem({ ...none, display: { caption: { lines: 2, maxChars: 40 } } }) ?? '',
    /screen/,
  );
});

test('caption values are bounded the way the preview route reads them', () => {
  const pet = row();
  assert.match(
    displayProblem({ ...pet, display: { caption: { lines: 5, maxChars: 40 } } }) ?? '',
    /lines must be a whole number from 1 to 4/,
  );
  assert.match(
    displayProblem({ ...pet, display: { caption: { lines: 2, maxChars: 201 } } }) ?? '',
    /maxChars must be a whole number from 10 to 200/,
  );
});

test('caption null removes the caption and keeps the animation', () => {
  const pet = row();
  const display = { anims: 'pet', caption: null };
  assert.equal(displayProblem({ ...pet, display }), null);
  assert.equal(bodyProblem({ ...pet, display }), null);
  const resolved = resolveBody('pet', { display });
  assert.equal(resolved.display?.anims, 'pet');
  assert.equal(resolved.display?.caption, null);
});

test('the four checks compose into bodyProblem', () => {
  const pet = row();
  assert.equal(hardwareProblem(pet), null);
  assert.equal(toolsProblem(pet), null);
  assert.equal(displayProblem(pet), null);
  assert.equal(crossProblem(pet), null);
  assert.match(hardwareProblem({ ...pet, capabilities: /** @type {any} */ (['telepathy']) }) ?? '', /telepathy/);
  assert.match(crossProblem({ ...pet, capabilities: ['hear', 'speak'] }) ?? '', /show/);
});

test('a capability nobody implements is refused, not ignored', () => {
  assert.match(bodyProblem({ ...row(), capabilities: /** @type {any} */ (['telepathy']) }) ?? '', /telepathy/);
  assert.match(
    bodyProblem({ ...row(), capabilities: /** @type {any} */ (['hear', 'speak', 'show', 'telepathy']) }) ?? '',
    /telepathy/,
  );
});

test('the five templates declare their channels, display and default reply', () => {
  const channels = Object.fromEntries(BODIES.map((b) => [b.id, b.channels]));
  assert.deepEqual(channels, {
    none: ['audio-in', 'audio-out'],
    pet: ['audio-in', 'audio-out', 'screen'],
    tarot: ['audio-in', 'audio-out', 'screen'],
    'dry-run': ['audio-in', 'audio-out'],
    toy: ['audio-in', 'audio-out'],
  });
  assert.deepEqual(BODIES.filter((b) => b.display).map((b) => b.id), ['pet', 'tarot']);
  assert.equal(TEMPLATES.tarot.display?.anims, 'tarot');
  const replies = Object.fromEntries(BODIES.map((b) => [b.id, defaultReply(b.id)]));
  assert.deepEqual(replies, {
    none: 'tts',
    pet: 'clips',
    tarot: 'tts',
    'dry-run': 'tts',
    toy: 'tts',
  });
  // Task 8 depends on exactly one hidden template being the dry run.
  assert.deepEqual(BODIES.filter((b) => b.hidden).map((b) => b.id), ['dry-run']);
  for (const b of BODIES) {
    assert.equal('reply' in b || 'prompts' in b || 'firmware' in b, false, b.id);
  }
});

test('a body may be reached more than one way, and each way says what it needs', () => {
  const toy = bodyById('toy');
  assert.deepEqual(toy?.ways.map((w) => w.source), ['board']);
  assert.ok(parts(/** @type {any} */ (toy?.ways[0])).includes('toy'), 'the toy is the thing being driven');
  assert.ok(parts(/** @type {any} */ (toy?.ways[0])).includes('mic'), 'a board needs ears to hear the order');
  assert.deepEqual(bodyById('pet')?.ways.map((w) => w.source), ['board']);
  // Every board body hears and speaks, so every board list has a mic and an amp.
  for (const b of BODIES) {
    for (const w of b.ways.filter((x) => x.source === 'board')) {
      assert.ok(parts(w).includes('mic') && parts(w).includes('amp'), b.id);
    }
  }

  // Two bodies on the same board, two different bills of materials.
  const voice = bodyById('none');
  assert.deepEqual(voice?.ways.map((w) => w.source), ['board']);
  assert.ok(parts(/** @type {any} */ (voice?.ways[0])).includes('mic'), 'a board voice-only body needs a microphone');
});

// The phone page still works, but it is not offered as a way to get a body
// until the ESP32 path is settled: one body, one way, one thing to explain.
test('no body offers the phone while the ESP32 path is being settled', () => {
  for (const b of BODIES) {
    assert.ok(!b.ways.some((w) => w.source === 'phone'), b.id);
  }
  // A dry run still has no hardware at all; everything else is a board build.
  assert.deepEqual(bodyById('dry-run')?.ways.map((w) => w.source), ['none']);
});

test('a way nobody can follow is refused', () => {
  const base = { ...row(), ways: [], actions: [] };
  assert.match(bodyProblem({ ...base, ways: [] }) ?? '', /way/);
  assert.match(bodyProblem({ ...base, ways: [{ source: 'telepathy', needs: [] }] }) ?? '', /telepathy/);
  assert.match(bodyProblem({ ...base, ways: [{ source: 'phone', needs: [{ part: 'unobtainium' }] }] }) ?? '', /unobtainium/);
});

test('what a body senses with is in the list of things it needs', () => {
  const tarot = bodyById('tarot');
  assert.ok(tarot, 'tarot is one of the five');
  const needs = tarot.ways.flatMap(parts);
  assert.ok(needs.includes('wand'), 'a tarot reader senses with the MPU-6050 wand');
});

test('the driving body is a toy with wheels, not a category called car', () => {
  const toy = bodyById('toy');
  assert.equal(toy?.label.en, 'Toy on wheels');
  assert.equal(toy?.label.zh, '会动的玩具');
  // The parts a buyer shops for, not a chip number: the model lives in docs/hardware.md.
  assert.deepEqual(parts(/** @type {any} */ (toy?.ways[0])), ['toy', 'board', 'mic', 'amp']);
});

test('a voice-only body does not borrow the phone\'s face', () => {
  const voice = bodyById('none');
  assert.deepEqual(voice?.capabilities, ['hear', 'speak']);
  assert.equal(voice?.label.en, 'Voice only');
});

test('a body that shows has a screen in its parts', () => {
  // `show` is what the `pose` verb needs, and the brain builds a screen
  // animator only for a body whose actions ask for one. A template with no
  // screen must not promise a face nothing can draw.
  assert.deepEqual(
    BODIES.filter((b) => b.capabilities.includes('show')).map((b) => b.id),
    ['pet', 'tarot'],
  );
  for (const body of BODIES) {
    const screens = body.ways.some((w) => parts(/** @type {any} */ (w)).includes('screen'));
    assert.equal(body.capabilities.includes('show'), screens, body.id);
  }
});

test('the label is the reader\'s language', () => {
  assert.equal(labelOf(bodyById('pet') ?? BODIES[0], 'en'), 'Pet on a screen');
  assert.equal(labelOf(bodyById('pet') ?? BODIES[0], 'zh'), '屏幕宠物');
});

// The templates are the only list now: the reflex editor and the simulator
// both read these names. A tarot reader draws and nothing else — it has no
// wheels and it does not pose — and what it says is the robot's audio, which
// is not a tool call.
test('the actions are the ones the bodies already carry out', () => {
  const actions = Object.fromEntries(BODIES.map((b) => [b.id, b.actions.map((a) => a.name)]));
  assert.deepEqual(actions, {
    toy: ['move', 'cruise', 'stop', 'play_sound'],
    pet: ['pose', 'play_sound'],
    tarot: ['draw_card'],
    'dry-run': ['move', 'cruise', 'stop', 'play_sound'],
    none: [],
  });
});

test('a user copy resolves to its template until it carries actions', () => {
  const copy = resolveBody('mine', { template: 'pet' });
  assert.equal(copy.id, 'mine');
  assert.equal(copy.template, 'pet');
  assert.deepEqual(copy.label, { en: 'Pet on a screen', zh: '屏幕宠物' });
  assert.deepEqual(copy.actions.map((a) => a.name), ['pose', 'play_sound']);

  // A renamed copy still follows the template's constraints.
  const named = resolveBody('mine', { template: 'pet', label: { en: 'Rex', zh: '雷克斯' } });
  assert.deepEqual(named.constraints, TEMPLATES.pet.constraints);
  assert.deepEqual(named.display, TEMPLATES.pet.display);
  assert.deepEqual(named.label, { en: 'Rex', zh: '雷克斯' });

  // Carrying its own actions is what makes it a body of its own.
  const own = resolveBody('mine', {
    template: 'pet',
    actions: [{
      name: 'nod',
      label: { en: 'Nod', zh: '点头' },
      say: 'Nod once, as if agreeing.',
      args: { type: 'object', properties: {} },
      run: [{ verb: 'pose', args: { pose: 'sit' } }],
    }],
  });
  assert.deepEqual(own.actions.map((a) => a.name), ['nod']);
  assert.equal(bodyProblem(own), null);
});

test('an id nobody knows falls back to the voice-only template', () => {
  const lost = resolveBody('nope');
  assert.equal(lost.template, 'none');
  assert.deepEqual(lost.actions, []);
});

test('a resolved body owns its actions: editing one does not edit the template', () => {
  const mine = resolveBody('toy');
  // A copy is the point: the admin hands the person this object to edit.
  const steps = /** @type {any} */ (mine.actions[0].args).properties.steps;
  steps.maxItems = 1;
  assert.equal(/** @type {any} */ (TEMPLATES.toy.actions[0].args).properties.steps.maxItems, 5);
});

test('a registered plugin resolves like any other body', (t) => {
  t.after(() => registerPlugins({}));
  registerPlugins({ 'my-servo': pluginBody({ id: 'my-servo', commands: [pointCommand] }) });

  assert.deepEqual(Object.keys(pluginBodies()), ['my-servo']);
  assert.equal(bodyById('my-servo')?.id, 'my-servo');

  const b = resolveBody('my-servo', { template: 'my-servo' });
  assert.equal(b.template, 'my-servo');
  assert.equal(b.commands?.[0].name, 'point');
  assert.deepEqual(b.capabilities, ['hear', 'speak']);

  // Registering replaces the whole set: a plugin removed from disk is gone.
  registerPlugins({});
  assert.deepEqual(pluginBodies(), {});
  assert.equal(resolveBody('my-servo').template, 'none');
});


test('a plugin body validates an action that calls its own command', () => {
  const point = {
    name: 'point_at',
    args: { type: 'object', properties: {} },
    run: [{ command: 'point', args: { angle: 90 } }],
  };
  const own = pluginBody({ id: 'my-servo', commands: [pointCommand] });
  /** @type {any} */ (own).actions = [point];
  assert.equal(bodyProblem(own), null);

  // The same action on a body that carries no such command is refused at load,
  // where the author can read it — not at call time when the model asks.
  const bare = pluginBody({ id: 'bare', commands: [] });
  /** @type {any} */ (bare).actions = [point];
  assert.match(bodyProblem(bare) ?? '', /unknown command "point"/);
});

test('registering a plugin under a template id changes nothing', () => {
  // `bodyById` reads the registry before the templates, so a plugin called
  // `pet` would redefine every character that follows `pet` — and the loader
  // is not the only caller of `registerPlugins` (the admin page registers what
  // the brain lists).
  registerPlugins({ pet: pluginBody({ id: 'pet', commands: [pointCommand] }) });
  assert.deepEqual(pluginBodies(), {});
  assert.equal(bodyById('pet'), TEMPLATES.pet);
  registerPlugins({});
});

test('a command that returns is a result only when the action says returns', () => {
  /** @type {import('../core/io-program.js').Command} */
  const isPressed = {
    name: 'is_pressed',
    timeoutMs: 50,
    returns: true,
    run: [{ op: 'pin.read', args: { pin: 'button' } }],
  };
  const resources = [
    ...structuredClone(pointResources),
    { kind: 'gpio', name: 'button', gpio: 4, direction: 'input' },
  ];
  const body = pluginBody({ id: 'reader', commands: [isPressed], resources });
  const action = (extra = {}) => ({
    name: 'pressed',
    args: { type: 'object', properties: {} },
    run: [{ command: 'is_pressed' }],
    ...extra,
  });

  /** @type {any} */ (body).actions = [action({ returns: true })];
  assert.equal(bodyProblem(body), null, 'the single returning command is the one legal shape');

  // The value would be dropped on the floor: the dispatcher runs the op and
  // nobody hands the answer to the model.
  /** @type {any} */ (body).actions = [action()];
  assert.match(bodyProblem(body) ?? '', /command that returns and does not return its result/);

  // And `returns` is for one step: two of them have no single value.
  /** @type {any} */ (body).actions = [action({
    returns: true,
    run: [{ command: 'is_pressed' }, { command: 'is_pressed' }],
  })];
  assert.match(bodyProblem(body) ?? '', /only from a single draw or a single command that returns/);
});

test('a step naming both a verb and a command is refused, not silently read as one', () => {
  const h = { ...TEMPLATES.toy };
  const mixed = {
    ...structuredClone(h.actions[0]),
    name: 'mixed',
    run: [{ verb: 'halt', command: 'point' }],
  };
  const body = { ...structuredClone(h), actions: [/** @type {any} */ (mixed)] };
  assert.match(bodyProblem(body) ?? '', /is both a verb and a command/);
});

