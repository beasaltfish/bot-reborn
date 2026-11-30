// The page around the bench: the buttons (Wire it for me, Parts, Wiring diagram, Hint, Reset
// bench), the one-line status at the bottom, the parts bin, the wiring diagram
// and the character picker that opens when the bench powers up. Plain DOM;
// what any of it means is main.js's business. A burnt part is not swapped out
// any more: it stays on the bench until the user drops it in the bin (spec §5.4).
//
// Nothing here is shown by default but the buttons: explanations and the parts
// bin wait until asked for (spec §5, anti-goal: a busy screen).

import { SCREENS } from '../core/screens.js';
import { catalogueView } from './ui/catalogue-model.js';
import { createCataloguePanel } from './ui/catalogue-panel.js';
import { createProjectPanel } from './ui/project-panel.js';
import { createShoppingPanel } from './ui/shopping-panel.js';
import { simText } from './ui/strings.js';
import { createLanguageControl } from './ui/language-control.js';
import { RECIPES, DEFAULT_SCREEN } from './recipes.js';
import { PROJECTS, projectGroups } from './projects.js';
import { WIRE_PALETTE } from './wire-color.js';
import { createPropertyEditor } from './ui/property-editor.js';
import { createBme280Panel } from './ui/bme280-panel.js';
import { createPartThumbnails } from './scene/thumbnails.js';
import { createWiringOverview } from './ui/wiring-overview.js';
import { planById } from './plan.js';

/** @typedef {{ id: string, name: string, note: string | null }} Choice */

const SVG = 'http://www.w3.org/2000/svg';
const HINT_MS = 7000;

/**
 * @param {string} tag
 * @param {Record<string, string>} [attrs]
 * @param {(Node | string)[]} [kids]
 */
function el(tag, attrs = {}, kids = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
}

/**
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 */
function svg(tag, attrs = {}) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/**
 * A point the way the diagram labels it: "GPIO 12", "mic SCK", "speaker 2 +".
 * @param {string} point
 */
function pointName(point) {
  const [id, pin] = point.split(':');
  if (id === 'esp') return pin.replace(/^GPIO(\d+)$/, 'GPIO $1');
  const m = /^([a-z]+?)(\d*)$/.exec(id);
  const stem = m ? m[1] : id;
  const num = m ? m[2] : '';
  const label = /** @type {Record<string, string>} */ ({ mic: 'mic', amp: 'amp', spk: 'speaker', scr: 'screen' })[stem] ?? stem;
  return `${label}${num ? ` ${num}` : ''} ${pin}`;
}

// ---- The panels -------------------------------------------------------------

/**
 * @param {{
 *   hint(projectId?: string, options?: {screenId?: string, wand?: boolean}): string|null,
 *   planOptions?(options?: {screenId?: string, wand?: boolean}): {screenId?: string, wand?: boolean},
 *   leaveProject?(): void,
 *   reset(): void,
 *   follow(el: HTMLElement, id: string): void,
 *   add(part: string): void,
 *   carry(part: string, e: PointerEvent): void,
 *   learn?(part: string): void,
 *   changeLanguage?(lang:'en'|'zh'): boolean,
 *   projectState?(id: string, options?: {screenId?: string, wand?: boolean}): import('./ui/project-panel.js').State,
 *   focusProject?(points: string[]): void,
 *   build?(id: string, options?: {screenId?: string, wand?: boolean}): void,
 *   clearProjectFocus?(): void,
 *   start(id: string, mode: 'watch' | 'step',
 *     hooks: { onSay(text: string): void, onEnd(): void }, speed: number): { next(): void, finish(): void, skip(): void, stop(): void, speed(x: number): void } | null,
 *   speed: number,
 *   rememberSpeed(x: number): void,
 *   firmwareDrivers?(): string[] | null,
 *   bench?(): import('./bench.js').Bench,
 *   catalogueFailed?: boolean,
 *   bodyState?(id: string): { text: string, button: string | null, action: 'install' | 'adopt' | null } | null,
 *   bodyAction?(action: 'install' | 'adopt' | null, projectId: string): void,
 * }} opts
 */
export function createPanels(opts) {
  const lang = document.documentElement.lang === 'zh' ? 'zh' : 'en';
  const t = (/** @type {string} */ key) => simText(lang, `tools.${key}`);
  const bar = el('div', { id: 'tools' });
  const diagramBtn = el('button', { type: 'button', class: 'pill' }, [t('diagram')]);
  const hintBtn = el('button', { type: 'button', class: 'pill' }, [t('hint')]);
  const resetBtn = el('button', { type: 'button', class: 'pill' }, [t('reset')]);
  const resetAsk = el('span', { class: 'pill confirm', hidden: '' }, [
    t('confirmReset'),
    el('button', { type: 'button', class: 'link danger' }, [t('confirm')]),
    el('button', { type: 'button', class: 'link' }, [t('keep')]),
  ]);
  bar.append(diagramBtn, hintBtn, resetBtn, resetAsk);
  if (opts.changeLanguage) bar.append(createLanguageControl(document.documentElement.lang === 'zh' ? 'zh' : 'en', opts.changeLanguage).element);

  const bubble = el('div', { id: 'hint', role: 'status', hidden: '' });
  const status = el('div', { id: 'status', role: 'status', hidden: '' });
  const picker = el('div', { id: 'picker', hidden: '' });

  const diagramHost = el('div', { id: 'diagram-view' });
  const diagramNote = el('p', { class: 'note', hidden: '' }, ['GAIN and SD on the amp stay unconnected. The speaker plays the same either way round.']);
  const close = el('button', { type: 'button', class: 'close', 'aria-label': t('close') }, ['×']);
  const panel = el('div', { id: 'diagram', role: 'dialog', 'aria-label': t('diagram'), hidden: '' }, [
    el('header', {}, [el('h2', {}, [t('diagram')]), close]),
    diagramHost,
    diagramNote,
  ]);
  // ---- The parts catalogue ----
  const favouriteKey = 'botreborn.sim.favourites';
  /** @type {string[]} */
  let favourites = [];
  try {
    const stored = JSON.parse(window.localStorage.getItem(favouriteKey) ?? '[]');
    if (Array.isArray(stored)) favourites = stored.filter(value => typeof value === 'string');
  } catch { /* storage unavailable or corrupt: use an empty list */ }
  let query = '';
  /** @type {string[]} */ let categories = [];
  /** @type {string[]} */ let tags = [];
  /** @param {string[]} values @param {string} value */
  const toggle = (values, value) => values.includes(value) ? values.filter(v => v !== value) : [...values, value];
  const all = catalogueView({ lang, drivers: opts.firmwareDrivers?.() ?? null }).map(section => ({ ...section, entries: section.entries.filter(entry => entry.part !== 'esp32') })).filter(section => section.entries.length);
  const availableCategories = all.map(section => ({ id: section.id, label: section.label }));
  const availableTags = [...new Set(all.flatMap(section => section.entries.flatMap(entry => entry.interfaces)))].sort();
  /** @type {ReturnType<typeof createPartThumbnails>|null} */ let thumbnails = null;
  const catalogue = createCataloguePanel({
    lang,
    thumbnail: part => thumbnails ? thumbnails(part) : null,
    add: opts.add,
    carry: opts.carry,
    learn: part => opts.learn?.(part),
    setQuery: value => { query = value; renderCatalogue(); },
    toggleCategory: value => { categories = toggle(categories, value); renderCatalogue(); },
    toggleTag: value => { tags = toggle(tags, value); renderCatalogue(); },
    toggleFavourite: value => {
      favourites = toggle(favourites, value);
      try { window.localStorage.setItem(favouriteKey, JSON.stringify(favourites)); } catch { /* not saved */ }
      renderCatalogue();
    },
  });
  function renderCatalogue() {
    const sections = catalogueView({ query, categories, tags, favourites, lang, drivers: opts.firmwareDrivers?.() ?? null }).map(section => ({ ...section, entries: section.entries.filter(entry => entry.part !== 'esp32') })).filter(section => section.entries.length);
    catalogue.render({ query, sections, categories: availableCategories, tags: availableTags, selectedCategories: categories, selectedTags: tags });
  }
  renderCatalogue();
  const partsPanel = catalogue.element;
  partsPanel.id = 'partsbin';
  partsPanel.setAttribute('role', 'dialog');
  const partsBtn = el('button', { type: 'button', class: 'pill' }, [t('parts')]);
  const projectBtn = el('button', { type: 'button', class: 'pill' }, [simText(lang, 'project.button')]);
  const shoppingBtn = el('button', { type: 'button', class: 'pill', 'data-action': 'shopping' }, [simText(lang, 'shopping.open')]);
  bar.prepend(partsBtn, projectBtn, shoppingBtn);
  const shoppingView = createShoppingPanel({
    lang,
    bench: () => opts.bench?.() ?? /** @type {any} */ ({ placed: [], boards: [] }),
    // The state's `project` is the full plan; ProjectView is the narrower shape the panel draws.
    plan: () => /** @type {import('./plan.js').Plan | null} */ (opts.projectState?.(projectSelect.value, planChoice())?.project ?? null),
    onClose: () => showShopping(false),
  });
  const shoppingPanel = el('div', { id: 'shopping-sheet', role: 'region', 'aria-label': simText(lang, 'shopping.title'), hidden: '' }, [
    shoppingView.element,
  ]);
  const showShopping = (/** @type {boolean} */ on) => {
    shoppingPanel.hidden = !on;
    if (on) shoppingView.render();
  };
  const projectView = createProjectPanel({ lang, note: opts.catalogueFailed ? simText(lang, 'project.catalogueFailed') : null, bodyAction: (action, id) => opts.bodyAction?.(action, id), focus: points => {
    // On a phone the sidebar leaves too little bench visible to frame two pins.
    if (window.innerWidth < 600) showProject(false);
    opts.focusProject?.(points);
  }, demo: id => runDemo(id, 'watch'), step: id => runDemo(id, 'step'), build: (id) => opts.build?.(id, planChoice()), leave: () => {
    projectSelect.value = '';
    projectView.showProject('');
    showDiagram(false);
    opts.leaveProject?.();
    opts.clearProjectFocus?.();
    refreshProject();
  } });
  const projectSelect = /** @type {HTMLSelectElement} */ (el('select', { 'aria-label': simText(lang, 'project.choosePlaceholder') }));
  projectSelect.append(el('option', { value: '', disabled: '' }, [simText(lang, 'project.choosePlaceholder')]));
  const byId = new Map(PROJECTS.map(project => [project.id, project]));
  const listed = new Set();
  /** @param {import('./projects.js').Project} project */
  const optionFor = project => {
    const label = simText(lang, `project.${project.id}`);
    return el('option', { value: project.id }, [label === `project.${project.id}` ? project.name : label]);
  };
  for (const group of projectGroups()) {
    const optgroup = el('optgroup', { label: simText(lang, group.key) });
    for (const id of group.ids) {
      const project = byId.get(id);
      if (!project || listed.has(id)) continue;
      listed.add(id);
      optgroup.append(optionFor(project));
    }
    if (optgroup.children.length) projectSelect.append(optgroup);
  }
  for (const project of PROJECTS) if (!listed.has(project.id)) projectSelect.append(optionFor(project));
  projectSelect.selectedIndex = 0;
  projectSelect.required = true;
  const projectClose = el('button', { type: 'button', class: 'close', 'aria-label': simText(lang, 'project.close') }, ['×']);
  const projectPanel = el('div', { id: 'project-panel', role: 'region', 'aria-label': simText(lang, 'project.button'), hidden: '' }, [
    el('header', {}, [el('h2', {}, [simText(lang, 'project.panelTitle')]), projectClose]), projectSelect, projectView.element,
  ]);
  function refreshProject() {
    if (projectPanel.hidden) return;
    const state = opts.projectState?.(projectSelect.value, planChoice());
    if (state && state.project && opts.bodyState) state.body = opts.bodyState(state.project.id);
    const free = opts.projectState?.('');
    if (state) projectView.render(state, free ?? state);
  }
  /** @param {string} id */
  function selectProject(id) { projectSelect.value = id; projectView.showProject(id); refreshProject(); }
  const showProject = (/** @type {boolean} */ on) => {
    if (!on && !projectPanel.hidden) opts.clearProjectFocus?.();
    projectPanel.hidden = !on;
    if (on) refreshProject();
  };
  projectSelect.addEventListener('change', () => { opts.clearProjectFocus?.(); projectView.showProject(projectSelect.value); refreshProject(); });
  projectClose.addEventListener('click', () => showProject(false));
  projectBtn.addEventListener('click', () => { showParts(false); showDiagram(false); showProject(Boolean(projectPanel.hidden)); });
  shoppingBtn.addEventListener('click', () => showShopping(true));
  const showParts = (/** @type {boolean} */ on) => {
    if (on && !thumbnails) { thumbnails = createPartThumbnails(); renderCatalogue(); }
    if (on) catalogue.open(); else catalogue.close();
  };
  partsBtn.addEventListener('click', () => { showProject(false); showDiagram(false); showParts(Boolean(partsPanel.hidden)); });
  document.body.append(bar, bubble, status, picker, panel, partsPanel, projectPanel, shoppingPanel);

  const runBar = el('div', { id: 'runbar', role: 'status', hidden: '' });
  document.body.append(runBar);
  /** Options after the bench's placed screen model has had its say. */
  function planChoice() { return opts.planOptions?.({}) ?? {}; }

  /**
   * The bar while a run is on: the step's words (step by step) and the controls.
   * @param {'watch' | 'step'} mode
   */
  /** @param {string} id @param {'watch'|'step'} mode */
  function runDemo(id, mode) {
    if (!id) return;
    // On a phone the panel and the run bar would fight for the same top space.
    if (window.innerWidth < 700) showProject(false);
    if (window.innerWidth < 700) document.body.classList.add('demo-running');
    runBar.replaceChildren();
    const words = el('span', { class: 'say' });
    // The remembered pace, if it is one of the buttons; 1× otherwise.
    let speed = [1, 2, 3, 4].includes(opts.speed) ? opts.speed : 1;
    /** @type {ReturnType<typeof opts.start>} */
    const run = opts.start(id, mode, {
      onSay: (text) => { words.textContent = text; },
      onEnd: () => { runBar.hidden = true; runBar.replaceChildren(); document.body.classList.remove('demo-running'); },
    }, speed);
    if (!run) { document.body.classList.remove('demo-running'); return; }
    /** @param {string} label @param {() => void} f */
    const button = (label, f) => {
      const b = el('button', { type: 'button', class: 'link' }, [label]);
      b.addEventListener('click', f);
      return b;
    };
    // The pace belongs to the run, not to the dialog it was started from: any
    // of them can be picked while the bench is being built, and it is
    // remembered. Each button keeps its place, so none of them dodges the pointer.
    const paces = el('span', { class: 'pace' });
    /** @type {HTMLButtonElement[]} */
    const paceButtons = [1, 2, 3, 4].map((x) => {
      const b = /** @type {HTMLButtonElement} */ (el('button', {
        type: 'button', class: 'link', 'aria-pressed': String(x === speed),
      }, [`${x}×`]));
      b.addEventListener('click', () => {
        speed = x;
        run.speed(speed);
        opts.rememberSpeed(speed);
        for (const other of paceButtons) other.setAttribute('aria-pressed', String(other === b));
      });
      paces.append(b);
      return b;
    });
    if (mode === 'step') runBar.append(words, paces, button('Next', run.next), button('Finish', run.finish), button('Stop', run.stop));
    else runBar.append(words, paces, button('Skip', run.skip), button('Stop', run.stop));
    runBar.hidden = false;
  }

  // ---- Wiring diagram ----
  const showDiagram = (/** @type {boolean} */ on) => { panel.hidden = !on; };
  diagramBtn.addEventListener('click', () => {
    // Closing always wins, even if the project selection changed while open.
    if (!panel.hidden) { showDiagram(false); return; }
    if (!projectSelect.value) {
      // A second press on the same button dismisses its own explanation.
      if (!bubble.hidden) { hideHint(); return; }
      explainNeedsPlan();
      return;
    }
    const plan = planById(projectSelect.value, planChoice());
    if (!plan) { explainNeedsPlan(); return; }
    const view = createWiringOverview(plan);
    diagramHost.replaceChildren(view);
    diagramNote.hidden = view.dataset.layout !== 'true';
    hideHint(); showParts(false); showProject(false); showDiagram(true);
  });
  close.addEventListener('click', () => showDiagram(false));

  // ---- Hint ----
  /** @type {ReturnType<typeof setTimeout> | null} */
  let hintTimer = null;
  const hideHint = () => {
    bubble.hidden = true;
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = null;
  };
  /** Put a one-line reason in the existing hint bubble. */
  function explainNeedsPlan() {
    bubble.textContent = simText(lang, 'guidance.needsPlan');
    bubble.hidden = false;
    hintTimer = setTimeout(hideHint, HINT_MS);
  }
  hintBtn.addEventListener('click', () => {
    if (!bubble.hidden) return hideHint();
    if (!projectSelect.value) { explainNeedsPlan(); return; }
    showDiagram(false);
    bubble.textContent = opts.hint(projectSelect.value || undefined, planChoice()) ?? '';
    bubble.hidden = false;
    hintTimer = setTimeout(hideHint, HINT_MS);
  });

  // ---- Reset bench, confirmed in place ----
  const asking = (/** @type {boolean} */ on) => {
    resetBtn.hidden = on;
    resetAsk.hidden = !on;
  };
  resetBtn.addEventListener('click', () => asking(true));
  const [yes, no] = resetAsk.querySelectorAll('button');
  yes.addEventListener('click', () => { asking(false); hideHint(); opts.reset(); });
  no.addEventListener('click', () => asking(false));

  addEventListener('keydown', (e) => {
    if (e.code !== 'Escape') return;
    showDiagram(false);
    
    showParts(false);
    showProject(false);
    hideHint();
    asking(false);
  });

  // ---- Status line ----
  /**
   * One line at the bottom; null hides it. Text only, except a pointer: a
   * link that opens in a new tab, or an action that runs in place. `tone`
   * marks a sentence as a failure, so it is not mistaken for a plain hint.
   * @param {string | null} text
   * @param {{ href: string, label: string } | { action: { label: string, run(): void } } | { actions: { label: string, run(): void }[] }} [link]
   * @param {'error'} [tone]
   */
  function setStatus(text, link, tone) {
    status.hidden = !text;
    status.replaceChildren(text ?? '');
    if (tone) status.dataset.tone = tone; else delete status.dataset.tone;
    if (!text || !link) return;
    if ('action' in link || 'actions' in link) {
      const all = 'actions' in link ? link.actions : [link.action];
      all.forEach((act, i) => {
        const a = el('a', { href: '#', role: 'button' }, [act.label]);
        a.addEventListener('click', (e) => { e.preventDefault(); act.run(); });
        status.append(i ? ' · ' : ' ', a);
      });
    } else {
      status.append(' ', el('a', { href: link.href, target: '_blank', rel: 'noopener' }, [link.label]));
    }
  }

  // ---- Character picker ----
  /** @type {(() => void) | null} */
  let onCancel = null;
  function closePicker() {
    picker.hidden = true;
    picker.replaceChildren();
    onCancel = null;
  }
  /**
   * Which character this bench plugs in as. Those that cannot be used now
   * are listed, greyed, with why.
   * @param {Choice[]} choices
   * @param {{ pick(id: string, name: string): void, cancel(): void }} on
   */
  function pick(choices, on) {
    closePicker();
    onCancel = on.cancel;
    const list = el('div', { class: 'choices' });
    for (const c of choices) {
      const b = el('button', { type: 'button', class: 'choice' }, [el('span', { class: 'name' }, [c.name])]);
      if (c.note) {
        b.setAttribute('disabled', '');
        b.append(el('span', { class: 'why' }, [c.note]));
      }
      b.addEventListener('click', () => { closePicker(); on.pick(c.id, c.name); });
      list.append(b);
    }
    const cancel = el('button', { type: 'button', class: 'link' }, ['Unplug']);
    cancel.addEventListener('click', () => { const f = onCancel; closePicker(); f?.(); });
    picker.append(el('div', { class: 'head' }, ['Power is on. Plug into which character?']), list, cancel);
    picker.hidden = false;
    /** @type {HTMLButtonElement | null} */ (list.querySelector('button:not([disabled])'))?.focus();
  }
  addEventListener('keydown', (e) => {
    if (e.code !== 'Escape' || picker.hidden) return;
    const f = onCancel;
    closePicker();
    f?.();
  });

  const wireMenuElement = el('div', { id: 'wire-menu', hidden: '', role: 'group', 'aria-label': 'Wire options' });
  /** @type {(() => void) | null} */
  let releasePressed = null;
  /** @type {{id:string, editor:ReturnType<typeof createPropertyEditor>, sensor:ReturnType<typeof createBme280Panel>|null} | null} */
  let activePart = null;
  function closeOptions() {
    const release = releasePressed;
    releasePressed = null;
    activePart = null;
    wireMenuElement.hidden = true;
    release?.();
  }
  document.body.append(wireMenuElement);
  document.addEventListener('pointerdown', (event) => {
    if (!wireMenuElement.hidden && event.target instanceof Node && !wireMenuElement.contains(event.target)) closeOptions();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeOptions();
  });
  /** @param {string} id @param {number} x @param {number} y @param {{color(value: string): void, remove(): void}} actions */
  function wireMenu(id, x, y, actions) {
    closeOptions();
    wireMenuElement.replaceChildren(el('span', {}, [`Wire ${id}`]));
    for (const { id: name, color } of WIRE_PALETTE) {
      if (!color) continue;
      const label = name[0].toUpperCase() + name.slice(1);
      const button = el('button', { type: 'button', 'aria-label': label, title: label, class: 'swatch', style: `background:${color}` });
      button.addEventListener('click', () => { actions.color(color); wireMenuElement.hidden = true; });
      wireMenuElement.append(button);
    }
    const remove = el('button', { type: 'button', class: 'link danger' }, ['Remove']);
    remove.addEventListener('click', () => { actions.remove(); wireMenuElement.hidden = true; });
    const closeMenu = el('button', { type: 'button', class: 'link', 'aria-label': 'Close wire options' }, ['×']);
    closeMenu.addEventListener('click', () => { wireMenuElement.hidden = true; });
    wireMenuElement.append(remove, closeMenu);
    wireMenuElement.style.left = `${Math.max(8, Math.min(x, window.innerWidth - Math.min(340, window.innerWidth - 16)))}px`;
    wireMenuElement.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 60))}px`;
    wireMenuElement.hidden = false;
  }
  /** @param {string} id @param {number} x @param {number} y @param {Record<string, import('./devices/catalog.js').PropertyDef>} schema @param {Record<string, number|string|boolean>} values @param {{state:string,currentMa:number}|null} led @param {(key:string,value:number|string|boolean)=>void} change @param {{state:import('./ui/bme280-panel.js').SensorState,environment:import('./ui/bme280-panel.js').Environment,change(key:string,value:number):void}} [bme] */
  function partMenu(id, x, y, schema, values, led, change, bme) {
    closeOptions();
    wireMenuElement.replaceChildren(el('strong', {}, [id]));
    if (led) {
      const message = /** @type {Record<string, string>} */ ({ off: 'No powered loop detected.', short: 'The supply terminals are shorted; separate the positive and negative connections.', reversed: 'LED polarity is reversed; connect A towards positive and K towards negative.', on: 'LED is lit.', limited: 'Supply current limit is active.', overcurrent: 'Current exceeds the LED rating.', unsupported: 'This circuit topology is not supported.', burnt: 'LED is burnt. Replace it and check the current limit.' })[led.state] ?? led.state;
      wireMenuElement.append(el('span', {}, [`${message} ${led.currentMa.toFixed(2)} mA`]));
    }
    const { pressed, ...ordinarySchema } = schema;
    if (pressed?.kind === 'boolean') {
      const press = /** @type {HTMLButtonElement} */ (el('button', { type: 'button', class: 'pin', 'aria-label': 'Hold to press' }, ['Hold to press']));
      let down = false;
      const release = () => { if (down) { down = false; change('pressed', false); } };
      releasePressed = release;
      press.addEventListener('pointerdown', event => { event.preventDefault(); down = true; press.setPointerCapture(event.pointerId); change('pressed', true); });
      press.addEventListener('pointerup', release);
      press.addEventListener('pointercancel', release);
      press.addEventListener('lostpointercapture', release);
      press.addEventListener('keydown', event => { if (!event.repeat && (event.key === ' ' || event.key === 'Enter')) { event.preventDefault(); down = true; change('pressed', true); } });
      press.addEventListener('keyup', event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); release(); } });
      press.addEventListener('blur', release);
      wireMenuElement.append(press);
    }
    const editor = createPropertyEditor(ordinarySchema, values, change);
    const sensor = bme ? createBme280Panel({ lang, change: bme.change }) : null;
    if (sensor && bme) sensor.update(bme.state, bme.environment);
    activePart = { id, editor, sensor };
    wireMenuElement.append(editor.element);
    if (sensor) wireMenuElement.append(sensor.element);
    const close = el('button', { type: 'button', class: 'link', 'aria-label': 'Close part options' }, ['×']);
    close.addEventListener('click', closeOptions);
    wireMenuElement.append(close);
    wireMenuElement.style.left = `${Math.max(8, Math.min(x, window.innerWidth - Math.min(340, window.innerWidth - 16)))}px`;
    wireMenuElement.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 100))}px`;
    wireMenuElement.hidden = false;
    const rect = wireMenuElement.getBoundingClientRect();
    wireMenuElement.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    wireMenuElement.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  }
  /** @param {string} id @param {Record<string, number|string|boolean> | null} values @param {import('./ui/bme280-panel.js').SensorState} [state] @param {import('./ui/bme280-panel.js').Environment} [environment] */
  function refreshPart(id, values, state, environment) {
    if (!activePart || activePart.id !== id || wireMenuElement.hidden) return;
    if (values === null) closeOptions();
    else {
      activePart.editor.update(values);
      if (state && environment) activePart.sensor?.update(state, environment);
    }
  }
  return { status: setStatus, pick, closePicker, wireMenu, partMenu, refreshPart, openPartId: () => activePart?.id ?? null, refreshProject, selectProject, openProject: (/** @type {string} */ id) => { selectProject(id); showParts(false); showDiagram(false); showProject(true); } };
}
