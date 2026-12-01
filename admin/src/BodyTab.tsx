// The body, as a card per template — plus one per plugin body the brain loaded,
// which reaches this page through `/api/bodies` and is registered with
// `core/bodies.js` before it is drawn.
//
// The old Basic tab had a dropdown of five names the firmware understood. A
// name is not a decision anyone can make: "tarot" tells you nothing about
// whether it moves, and nothing at all about whether you have the hardware.
// So each row of core/bodies.js is a card, and the attributes are the ones a
// person can check against the box on their desk. What a body lacks is not
// printed: five lines of "cannot" is a page that argues against itself, and
// the badges above already say what it does.
//
// Above them sits the module panel: a module is a body this repository ships,
// so it is installed and its example actions adopted in one step rather than
// retyped — see `core/body-switch.js` for the write that step makes.
import { useEffect, useState } from 'react';
import { TEMPLATES, bodyById, bodyProblem, labelOf, pluginBodies, resolveBody } from '../../core/bodies.js';
import { ActionsEditor } from './ActionsEditor';
import { BodyDiagram } from './BodyDiagram';
import { BodyManifestEditor } from './BodyManifestEditor';
import { DisplayEditor } from './DisplayEditor';
import { adoptModule } from '../../core/body-switch.js';
import { lang, t, type Key } from './i18n';
import { pluginBody, takeBodies, type BenchBody, type PluginBody } from './pluginBodies';
import type { BodyAction, Detail, Patch } from './types';

const CAP: Record<string, Key> = {
  hear: 'capHear', speak: 'capSpeak', show: 'capShow', move: 'capMove',
};
const SOURCE: Record<string, Key> = {
  board: 'sourceBoard', phone: 'sourcePhone', none: 'sourceNone',
};
/** What to do next, one line per way this body can be reached. */
const NEXT: Record<string, Key> = {
  board: 'bodyNextBoard', phone: 'bodyNextPhone', none: 'bodyNextNone',
};
const NEED: Record<string, Key> = {
  board: 'needBoard', mic: 'needMic', amp: 'needAmp', toy: 'needToy', ftdi: 'needFtdi',
  screen: 'needScreen', wand: 'needWand', phone: 'needPhone',
};

/** The string entries of a list from the brain, and nothing else. */
const strings = (value: unknown): string[] => (
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
);

/** A count line, singular at one: the tables carry the plural. */
const counted = (n: number, one: Key, many: Key) => (
  n === 1 ? t(one) : t(many).replace('{n}', String(n))
);

/** The confirmation, singular when it is one. */
const confirmCopy = (n: number) => counted(n, 'confirmExampleOne', 'confirmExamples');

/** One module as `/api/modules` lists it: enough for a card and the adopt step. */
interface Module {
  id: string;
  label: { en: string; zh: string };
  parts: string[];
  note: { en: string; zh: string } | null;
  installed: boolean;
  examples: BodyAction[];
  commands: string[];
}

/** One module, if it has what a card needs; a bad row is skipped, not fatal. */
function asModule(value: unknown): Module | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const label = row.label as { en?: unknown; zh?: unknown } | undefined;
  if (typeof row.id !== 'string' || row.id === '') return null;
  if (!label || typeof label.en !== 'string' || typeof label.zh !== 'string') return null;
  // The examples are what adoption writes into a character, so a row without a
  // list of them is not a row to offer: it would install a body and then have
  // nothing to merge, which is a card the person cannot use.
  if (!Array.isArray(row.examples)) return null;
  const note = row.note as { en?: unknown; zh?: unknown } | null | undefined;
  return {
    id: row.id,
    label: { en: label.en, zh: label.zh },
    parts: strings(row.parts),
    note: note && typeof note.en === 'string' && typeof note.zh === 'string'
      ? { en: note.en, zh: note.zh }
      : null,
    installed: row.installed === true,
    examples: row.examples as BodyAction[],
    commands: strings(row.commands),
  };
}

export function BodyTab({ detail, update }: { detail: Detail; update(p: Patch): void }) {
  const patch = detail.config.body;
  // A body of one's own keeps its own id (`my-dog`) and names the template it
  // copied; the cards are the templates, so the template is what is chosen.
  // The brain resolves `template ?? id` too, so an old config with no template
  // must land on the same card as the solver does — not on a missing id.
  const chosen = resolveBody(patch.id ?? 'toy', patch).template ?? 'toy';
  /** The sentence `bodyProblem` wrote when a switch was refused, and whether
   * the switch then dropped the user's edits or wrote nothing at all. */
  const [notice, setNotice] = useState<{ text: string; cleared: boolean } | null>(null);
  // A dry run is a bench tool: it moves nothing and shows nothing, and next to
  // four real bodies it reads as a fifth one. `?bench` brings it back for the
  // person trying a body without hardware — and it is always shown when it is
  // already the choice, or the card would vanish from under them.
  const bench = new URLSearchParams(window.location.search).has('bench');
  const bodies = Object.values(TEMPLATES);
  const shown = bodies.filter((b) => bench || !b.hidden || b.id === chosen);
  // The fallback is the id config.js falls back to, not whatever sorts first.
  const body = bodyById(chosen) ?? TEMPLATES.toy;
  // The body as the brain reads it: the character's display override applied,
  // and with it the channels that decide whether a caption has anywhere to go.
  const effective = resolveBody(patch.id ?? chosen, patch);
  // Frame paths come from the brain: the admin bundle has no idea what the
  // render tools left on disk, and a guessed path is a broken picture.
  const [art, setArt] = useState<Record<string, string[]>>({});
  // A plugin is installed on the brain, not in this bundle: the page asks for
  // the bodies, registers them so `resolveBody`/`bodyById` can find a plugin id,
  // and draws a card each. A brain without the endpoint (or a page opened while
  // it was down) simply shows the templates it already has.
  const [plugins, setPlugins] = useState<PluginBody[]>([]);
  useEffect(() => {
    let live = true;
    fetch('/api/bodies')
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => {
        if (!live) return;
        const entries = takeBodies(j);
        if (entries) setPlugins(entries);
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  // The modules this repository ships, and whether each body is already here.
  // A brain without the endpoint simply offers none, like the plugin list.
  const [modules, setModules] = useState<Module[]>([]);
  /** The module whose request is in flight, so its card cannot be clicked
   * twice. */
  const [installing, setInstalling] = useState<string | null>(null);
  /** A failed step in the module panel: the sentence the brain sent, or '' when
   * it sent none, plus whether the install itself worked but this page could not
   * re-read the body, and whether the step was a save rather than an install —
   * the two say different things. `null` means no failure to show. */
  const [failure, setFailure] = useState<{ text: string; refresh: boolean; saved?: true } | null>(null);
  /** The body waiting for the person to say yes to its examples, and which card
   * asked: a module and a plugin body can be the same id, and the question must
   * appear once, under the button that was clicked. A dialog the page draws
   * itself, so it can be tested and read. */
  const [pendingExamples, setPendingExamples] = useState<{
    id: string; examples: BodyAction[]; openedBy: 'module' | 'plugin';
  } | null>(null);
  useEffect(() => {
    let live = true;
    fetch('/api/modules')
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => {
        if (!live || !Array.isArray(j)) return;
        setModules(j.map(asModule).filter((m): m is Module => m !== null));
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  /**
   * Re-read `/api/bodies` and register it on this page. `null` means the answer
   * was not a list: the install may have written a body, but adopting before
   * this page knows its commands would refuse the module's own examples.
   * @returns {Promise<PluginBody[] | null>}
   */
  const refreshBodies = async () => {
    const listed = await fetch('/api/bodies')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const entries = takeBodies(listed);
    if (entries) setPlugins(entries);
    return entries;
  };

  /**
   * After the editor saves a new body: re-read `/api/bodies` and register it,
   * then make the character follow it. The refresh comes first because the
   * switch names an id this page has not resolved yet; a list that failed, or
   * one that does not carry the saved body, leaves the character where it was
   * rather than pointing at a body the page cannot draw.
   *
   * The tools and triggers the old body overrode are removed in the same write:
   * the saved file is the whole body now, so its actions and triggers are the
   * file's again, and a body that was paired before must pair again. The
   * character's own display settings stay: `display: null` would remove the
   * display entirely, animation included, not just the override.
   */
  const followSaved = async (id: string) => {
    setFailure(null);
    setPendingExamples(null);
    // A refusal about the body this character is leaving has no business under
    // the body it just saved.
    setNotice(null);
    const entries = await refreshBodies();
    if (!entries || !entries.some((entry) => entry.id === id)) {
      setFailure({ text: '', refresh: true, saved: true });
      return;
    }
    setNotice({ text: t('bodySavedPairAgain'), cleared: false });
    update({
      config: {
        body: {
          id, template: id, tools: null, triggers: null, extraConstraints: null,
        },
      },
    });
  };

  /**
   * Install a module and then, in this order: re-read `/api/bodies` and
   * register it, replace the plugin cards, ask about the examples, write the
   * adoption. The refresh must come before the question: an example that calls
   * `led_on` is refused as "unknown command" if the page has not registered the
   * body yet, and the person would be told their own module is broken.
   *
   * The same call is the reinstall: the brain rewrites the body, and this page
   * asks about the examples again. A failure to read it back is its own
   * sentence: the install did happen, so telling the person it failed would be
   * false.
   */
  const installModule = async (id: string) => {
    setInstalling(id);
    setFailure(null);
    setPendingExamples(null);
    try {
      const res = await fetch(`/api/modules/${encodeURIComponent(id)}/install`, {
        method: 'POST', headers: { 'X-Bot-Reborn': '1' },
      });
      const answer = await res.json().catch(() => ({})) as { error?: unknown; examples?: unknown };
      // Every failure is a 404 with a sentence: the sentence is what the person
      // reads, so it is shown instead of a status code.
      if (!res.ok || typeof answer.error === 'string') {
        setFailure({ text: typeof answer.error === 'string' ? answer.error : '', refresh: false });
        return;
      }
      // The brain has the body now, even if this page cannot read it back.
      setModules((rows) => rows.map((row) => (row.id === id ? { ...row, installed: true } : row)));
      const entries = await refreshBodies();
      if (!entries) {
        setFailure({ text: '', refresh: true });
        return;
      }
      setPendingExamples({
        id,
        examples: (Array.isArray(answer.examples) ? answer.examples : []) as BodyAction[],
        openedBy: 'module',
      });
    } catch {
      // The brain is down or the answer was not JSON: the copy says the install
      // failed, and nothing has been written.
      setFailure({ text: '', refresh: false });
    } finally {
      setInstalling(null);
    }
  };

  /**
   * Offer an already installed module's examples to this character. Installation
   * is body-level and global; adoption is per character, so a second character —
   * or this page after a reload — must still get an entry. The plugin registry
   * is per page, not per brain: when it lacks the id, re-read `/api/bodies`
   * before asking, or the examples would read as unknown commands.
   *
   * A plugin body offers its own examples through the same call: what the step
   * needs is an id and a list of actions, not a module card.
   */
  const addExamples = async ({
    id, examples, openedBy,
  }: { id: string; examples: BodyAction[]; openedBy: 'module' | 'plugin' }) => {
    setFailure(null);
    setPendingExamples(null);
    if (!Object.hasOwn(pluginBodies(), id)) {
      setInstalling(id);
      const entries = await refreshBodies();
      setInstalling(null);
      if (!entries) {
        setFailure({ text: '', refresh: true });
        return;
      }
    }
    setPendingExamples({ id, examples, openedBy });
  };

  /**
   * The one write of an adoption: the body follows the module, with the
   * actions the character already had plus the examples that were confirmed.
   * An action the module body cannot run is left behind and named, because a
   * written one would be offered to the model and then refused by the hardware.
   */
  const adopt = (id: string, examples: BodyAction[]) => {
    // Only the character's own tools are carried: what it merely inherited
    // belongs to the template it is leaving. The panel says so in words, because
    // a dropped `draw_card` would otherwise leave no trace in this list.
    // `actions` is the old key for the same list.
    const own = patch.tools ?? patch.actions;
    const current = Array.isArray(own) ? own : [];
    const moduleBody = bodyById(id) ?? resolveBody(id, { template: id });
    /** `bodyProblem` for the module body carrying these actions; triggers are
     * judged against the actions that survived, as `resolveBody` reads them. */
    const accepts = (actions: BodyAction[]) => {
      const names = new Set(actions.map((action) => action.name));
      const triggers = (moduleBody.triggers ?? []).filter((trigger) => names.has(trigger.action));
      return bodyProblem({ ...moduleBody, actions, triggers });
    };
    const { body, dropped } = adoptModule(
      patch, id, current, examples, (name) => Object.hasOwn(TEMPLATES, name), accepts,
    );
    // What the brain will read after this PATCH. A body still refused is not
    // written: the sentence names the reason and the character keeps what it
    // had, rather than saving tools nothing can run.
    const problem = bodyProblem(resolveBody(body.id ?? patch.id ?? id, { ...patch, ...body }));
    if (problem) {
      setNotice({ text: problem, cleared: false });
      return;
    }
    setNotice(dropped.length > 0
      ? { text: `${t('moduleActionsDropped')}${dropped.join(', ')}`, cleared: false }
      : null);
    update({ config: { body } });
    setPendingExamples(null);
  };
  useEffect(() => {
    let live = true;
    fetch('/preview/list.json')
      .then((r) => (r.ok ? r.json() : {}))
      .then((j: unknown) => { if (live && j && typeof j === 'object') setArt(j as Record<string, string[]>); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  const frames = (art[body.preview] ?? []).map((rel) => `/preview/${body.preview}/${rel}`);
  // A switch is a merge: the new id, the actions and triggers the body already
  // carried. Validate that merge before writing it — an action copied from a
  // pet cannot run on a voice-only body, and the editor would otherwise save a
  // body `bodyProblem` refuses. What still fits is kept; what does not is
  // cleared back to inherited, and the sentence says which.
  const pick = (next: string) => {
    // A question about the previous body's examples does not belong under the
    // body being picked now: it would adopt actions onto a body never asked for.
    setPendingExamples(null);
    // A body of one's own keeps its name. Only an id that is itself a template
    // is rewritten: `my-dog` stays `my-dog`, and `template` says what it
    // follows. The chosen template is still written beside a template id.
    // Leaving the old template in place made a switch only cosmetic: the brain
    // resolves `template ?? id`, so a stale `pet` kept winning after a click on
    // `toy`. `hasOwn`, not a property read: `TEMPLATES.constructor` is a
    // function, so a body named `constructor` would lose its name.
    const named = Object.hasOwn(TEMPLATES, patch.id ?? '');
    /** The body keys this switch writes: a template id, or the template alone. */
    const follow = (value: string) => (named ? { id: value, template: value } : { template: value });
    /** The body as the brain will read it after a PATCH carrying this patch. */
    const read = (p: typeof patch) => {
      const candidate = resolveBody(next, { ...p, template: next });
      const base = bodyById(candidate.template ?? next) ?? TEMPLATES.none;
      const rawTriggers = /** @type {any} */ (p.triggers ?? base.triggers ?? []);
      return { ...candidate, triggers: Array.isArray(rawTriggers) ? rawTriggers : [] };
    };
    const problem = bodyProblem(read(patch));
    if (!problem) {
      setNotice(null);
      update({ config: { body: follow(next) } });
      return;
    }
    // A switch drops what the new body cannot carry: the tools it wrote and the
    // triggers that may name them. Nothing else follows the character across —
    // the persona and the reply are the Basic tab's, and the old `prompts` key
    // is read by the brain on load rather than re-sent by this page.
    const own = patch.tools ?? patch.actions;
    const dropped = Array.isArray(own)
      ? { ...follow(next), tools: null, triggers: null }
      : patch.triggers !== undefined
        ? { ...follow(next), triggers: null }
        : follow(next);
    // Validate the patch that would actually be written, not just the merge.
    const settled = bodyProblem(read({ ...patch, ...dropped }));
    if (settled) {
      setNotice({ text: settled, cleared: false });
      return;
    }
    setNotice({ text: problem, cleared: true });
    update({ config: { body: dropped } });
  };
  const name = labelOf(body, lang);

  return (
    <div className="body-tab">
      <p className="hint">{t('bodyIntro')}</p>
      {/* Above the cards: a module is not a body to pick, it is a body to
          install and then adopt. Only the panel writes it, in one step. */}
      {modules.length > 0 && (
        <section className="body-modules">
          <h3>{t('modules')}</h3>
          <p className="hint">{t('addModule')}</p>
          {modules.map((m) => (
            <div key={m.id} className="module-card">
              <strong>{lang === 'zh' ? m.label.zh : m.label.en}</strong>
              <span className="caps">{m.parts.join(' · ')}</span>
              <span className="hint">{counted(m.examples.length, 'moduleExampleOne', 'moduleExamples')}</span>
              {m.commands.length > 0 && (
                <span className="hint">{t('moduleCommands').replace('{n}', String(m.commands.length))}</span>
              )}
              {m.note && <p className="hint">{lang === 'zh' ? m.note.zh : m.note.en}</p>}
              {/* Installed is body-level and global; adoption is per character.
                  Both entries stay: a second character, or this page after a
                  reload, still needs the examples. */}
              {m.installed ? (
                <>
                  <span className="badge ok">{t('installed')}</span>
                  <div className="toggle">
                    <button type="button" disabled={installing !== null} onClick={() => addExamples({ id: m.id, examples: m.examples, openedBy: 'module' })}>
                      {t('addExamples')}
                    </button>
                    <button
                      type="button" className="secondary"
                      disabled={installing !== null} onClick={() => installModule(m.id)}
                    >
                      {t('reinstall')}
                    </button>
                  </div>
                  <p className="hint">{t('moduleReconnected')}</p>
                </>
              ) : (
                <button type="button" disabled={installing !== null} onClick={() => installModule(m.id)}>
                  {t('addToCharacter')}
                </button>
              )}
              {pendingExamples?.id === m.id && pendingExamples.openedBy === 'module' && (
                <div className="toggle">
                  <button type="button" onClick={() => adopt(m.id, pendingExamples.examples)}>
                    {confirmCopy(pendingExamples.examples.length)}
                  </button>
                  <button type="button" className="secondary" onClick={() => adopt(m.id, [])}>
                    {t('cancel')}
                  </button>
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {/* Outside the module panel: a plugin card asks for the same refresh, and
          a page with no modules still needs to be told it failed. */}
      {failure !== null && (
        <p className="error" role="alert">
          {failure.refresh
            ? (failure.saved ? t('bodyRefreshFailed') : t('moduleRefreshFailed'))
            : failure.text.trim() === ''
              ? t('moduleInstallFailed')
              : `${t('moduleInstallFailed')} ${failure.text}`}
        </p>
      )}
      {/* Under both panels: a refusal or a dropped action is about the body as
          a whole, whether it came from a card above or the module panel. */}
      {notice && (
        <p className="hint" role="status">
          {notice.cleared && <>{t('bodySwitchCleared')} </>}
          <span>{notice.text}</span>
        </p>
      )}
      <div className="body-cards">
        {shown.map((b) => {
          return (
            <div key={b.id} className="body-card" data-selected={b.id === chosen}>
              {/* The card's own box is drawn, not labelled: the label is the
                  padded grid inside it, and a card's controls (a plugin's
                  example buttons) sit beside the label, outside the radio's
                  accessible name. */}
              <label className="body-card-main">
                <input
                  type="radio" name="body" value={b.id} aria-label={labelOf(b, lang)}
                  checked={b.id === chosen} onChange={() => pick(b.id)}
                />
                <strong>{labelOf(b, lang)}</strong>
                {/* One line per way: the badge is how you get it, the list is
                    what that way costs you — they are different shopping lists
                    for the same abilities. */}
                {b.ways.map((w) => (
                  <span key={w.source} className="way">
                    <span className="badge">{t(SOURCE[w.source])}</span>
                    <span>{(w.needs ?? []).length > 0 ? (w.needs ?? []).map((n) => t(NEED[n.part])).join(' · ') : t('bodyNeedsNothing')}</span>
                  </span>
                ))}
                <span className="caps">{b.capabilities.map((c) => t(CAP[c])).join(' · ')}</span>
              </label>
            </div>
          );
        })}
        {plugins.map((p) => {
          // The manifest's hardware is the truth: a plugin that declares
          // `show` has a screen, and one that declares none hears and speaks
          // like the bare board it was built on.
          const pb = pluginBody(p);
          const name = lang === 'zh' ? p.label.zh : p.label.en;
          return (
            <div key={p.id} className="body-card" data-selected={p.id === chosen}>
              <label className="body-card-main">
                <input
                  type="radio" name="body" value={p.id} aria-label={name}
                  checked={p.id === chosen} onChange={() => pick(p.id)}
                />
                <strong>{name}</strong>
                {/* The ways and abilities are the manifest's, not a promise of
                    firmware: a plugin card also says it is simulator-only. */}
                {pb.ways.map((w) => (
                  <span key={w.source} className="way">
                    <span className="badge">{t('sourcePlugin')}</span>
                    <span>{(w.needs ?? []).length > 0 ? (w.needs ?? []).map((n) => t(NEED[n.part])).join(' · ') : t('bodyNeedsNothing')}</span>
                  </span>
                ))}
                <span className="hint">{t('pluginOnBoard')}</span>
                <span className="caps">
                  {pb.capabilities.map((c) => t(CAP[c])).join(' · ')}
                  {p.commands.length > 0 && <> · {t('pluginCommands')}: {p.commands.map((c) => c.name).join(' · ')}</>}
                </span>
              </label>
              {/* Beside the label, not in it: the card's controls must not be
                  part of the radio's name. */}
              {p.examples.length > 0 && (
                <span className="toggle">
                  <button
                    type="button" disabled={installing !== null}
                    onClick={() => addExamples({ id: p.id, examples: p.examples, openedBy: 'plugin' })}
                  >
                    {t('addExamples')}
                  </button>
                </span>
              )}
              {pendingExamples?.id === p.id && pendingExamples.openedBy === 'plugin' && (
                <span className="toggle">
                  <button type="button" onClick={() => adopt(p.id, pendingExamples.examples)}>
                    {confirmCopy(pendingExamples.examples.length)}
                  </button>
                  {/* Cancel on a plugin card is the word it is: the question
                      closes and nothing is written. A module card's cancel is
                      its install step and keeps `adopt(id, [])`. */}
                  <button type="button" className="secondary" onClick={() => setPendingExamples(null)}>
                    {t('cancel')}
                  </button>
                </span>
              )}
            </div>
          );
        })}
        {/* Under the cards: the actions are this body's, and a body of one's
            own is told apart by carrying them. Remounted on a switch, so the
            box starts from the newly chosen body. */}
        <ActionsEditor key={chosen} detail={detail} update={update} />
        {/* The caption override: character-level, so it sits beside the actions
            rather than in the manifest editor. A body with no screen still gets
            the section, and one line saying why there is nothing to set. */}
        <DisplayEditor
          key={`display-${chosen}`}
          display={effective.display}
          hasScreen={effective.capabilities.includes('show') && effective.channels.includes('screen')}
          update={update}
        />
        {/* The bench half, made editable: a pin number and the examples the
            model reads. Every effective body gets it — a template has no pins
            of its own, but saving it writes the sections its card promised. */}
        <BodyManifestEditor
          key={`manifest-${chosen}`}
          body={effective}
          manifest={(effective as BenchBody).manifest}
          resources={effective.resources ?? []}
          commands={effective.commands ?? []}
          actions={effective.actions}
          wiring={effective.wiring}
          parts={effective.parts ?? []}
          onSaved={followSaved}
        />
      </div>
        <div className="body-side">
          <div className="body-preview" data-testid="body-preview">
            <BodyDiagram key={body.id} kind={body.preview} frames={frames} label={name} />
          </div>
          <small>{t('previewNote')}</small>
          {/* A plugin body is reached through the bench, not through the body
              firmware: its ways come from the template it was built on, and
              repeating that template's "flash it" line would promise a board
              that cannot answer a command yet. */}
          {plugins.some((p) => p.id === body.id)
            ? <p>{t('pluginNext')}</p>
            : body.ways.map((w) => <p key={w.source}>{t(NEXT[w.source])}</p>)}
        </div>
    </div>
  );
}
