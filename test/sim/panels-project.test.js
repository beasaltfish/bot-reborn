import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error jsdom has no bundled declarations
import { JSDOM } from 'jsdom';
import { createPanels } from '../../sim/panels.js';
import { PROJECTS, projectById } from '../../sim/projects.js';
import { connectionProgress } from '../../sim/project-progress.js';
import { planById } from '../../sim/plan.js';
import { emptyBench } from '../../sim/bench.js';

test('project panel switches modes, focuses connections and yields to Parts', () => {
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'https://example.test/sim/' });
  const previous = { document: globalThis.document, window: globalThis.window, addEventListener: globalThis.addEventListener };
  globalThis.document = dom.window.document; globalThis.window = dom.window; globalThis.addEventListener = dom.window.addEventListener.bind(dom.window);
  try {
    /** @type {string[][]} */ const focused = [];
    /** @type {any[]} */ const built = [];
    /** @type {any[]} */ const optionsSeen = [];
    let left = 0;
    const panels = createPanels(/** @type {any} */ ({ hint() {}, reset() {}, follow() {}, add() {}, carry() {}, start() {}, speed: 1, rememberSpeed() {},
      projectState: (/** @type {string} */ id, /** @type {any} */ options) => { optionsSeen.push([id, options]); const project = projectById(id); return { mode: project ? 'guided' : 'free', evaluated: true, project, progress: project ? connectionProgress(emptyBench(), project) : [], selection: null, diagnoses: [] }; },
      planOptions: (/** @type {any} */ options) => ({ ...options }),
      focusProject: (/** @type {string[]} */ points) => focused.push(points), clearProjectFocus() {},
      build: (/** @type {string} */ id, /** @type {any} */ options) => built.push([id, options]),
      leaveProject: () => { left += 1; },
    }));
    const button = [...dom.window.document.querySelectorAll('#tools button')].find(b => b.textContent === 'Projects');
    assert.ok(button); button.click();
    const panel = /** @type {HTMLElement} */ (dom.window.document.querySelector('#project-panel'));
    assert.equal(panel.hidden, false);
    assert.match(panel.textContent ?? '', /Diagnostics/);
    const select = /** @type {HTMLSelectElement} */ (panel.querySelector('select'));
    const options = [...select.options].map(option => option.value);
    assert.equal(options.length, PROJECTS.length + 1);
    assert.deepEqual([...select.querySelectorAll('optgroup')].map(group => group.getAttribute('label')), ['Demo builds', 'Basics', 'Sensing and displays', 'Actuators']);
    assert.equal(select.querySelector('optgroup')?.firstElementChild?.getAttribute('value'), 'audio');
    assert.ok(options.includes('power-a-rail') && options.includes('environment-display'));
    select.value = 'audio'; select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    select.value = 'screen'; select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    assert.ok(optionsSeen.some(([id]) => id === 'screen'));
    assert.ok(panel.querySelector('[data-status="missing"]'));
    /** @type {HTMLButtonElement} */ (panel.querySelector('[data-status] button')).click();
    assert.deepEqual(focused, [['mic:VDD', 'esp:3V3']]);
    panels.selectProject('power-a-rail');
    assert.match(panel.textContent ?? '', /0\/5 complete/);
    /** @type {HTMLButtonElement} */ (panel.querySelector('[data-action="build"]')).click();
    assert.equal(built[0]?.[0], 'power-a-rail');
    assert.ok(built[0]?.[1]);
    const leave = /** @type {HTMLButtonElement} */ (panel.querySelector('[data-action="leave"]'));
    assert.ok(leave); leave.click();
    assert.equal(select.value, '');
    assert.equal(left, 1);
    panels.selectProject('power-a-rail');
    panels.selectProject('toy');
    assert.equal(select.value, 'toy');
    const parts = [...dom.window.document.querySelectorAll('#tools button')].find(b => b.textContent === 'Parts');
    assert.ok(parts); parts.click();
    assert.equal(panel.hidden, true);
    assert.equal(/** @type {HTMLElement} */ (dom.window.document.querySelector('#partsbin')).hidden, false);
    Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true });
    button.click();
    /** @type {HTMLButtonElement} */ (panel.querySelector('[data-status] button')).click();
    assert.equal(panel.hidden, true, 'small screens free the bench when focusing');
    assert.ok(focused.length >= 2);
  } finally { globalThis.document = previous.document; globalThis.window = previous.window; globalThis.addEventListener = previous.addEventListener; dom.window.close(); }
});

test('the status line can mark a sentence as an error', () => {
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'https://example.test/sim/' });
  const previous = { document: globalThis.document, window: globalThis.window, addEventListener: globalThis.addEventListener };
  globalThis.document = dom.window.document; globalThis.window = dom.window; globalThis.addEventListener = dom.window.addEventListener.bind(dom.window);
  try {
    const panels = createPanels(/** @type {any} */ ({ hint: () => null, reset() {}, follow() {}, add() {}, carry() {}, start() {}, speed: 1, rememberSpeed() {},
      projectState: () => ({ mode: 'free', evaluated: true, project: null, progress: [], selection: null, diagnoses: [] }),
      focusProject() {}, clearProjectFocus() {},
    }));
    const status = /** @type {HTMLElement} */ (dom.window.document.querySelector('#status'));
    panels.status('Tarot wand could not start: no board', undefined, 'error');
    assert.equal(status.hidden, false);
    assert.equal(status.dataset.tone, 'error');
    assert.match(status.textContent ?? '', /could not start/);
    panels.status('Tarot wand built.');
    assert.equal(status.dataset.tone, undefined, 'a plain sentence clears the error tone');
  } finally { globalThis.document = previous.document; globalThis.window = previous.window; globalThis.addEventListener = previous.addEventListener; dom.window.close(); }
});

test('guidance explains why it needs a project', () => {
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'https://example.test/sim/' });
  const previous = { document: globalThis.document, window: globalThis.window, addEventListener: globalThis.addEventListener };
  globalThis.document = dom.window.document; globalThis.window = dom.window; globalThis.addEventListener = dom.window.addEventListener.bind(dom.window);
  try {
    const panels = createPanels(/** @type {any} */ ({ hint: () => null, reset() {}, follow() {}, add() {}, carry() {}, start() {}, speed: 1, rememberSpeed() {},
      projectState: (/** @type {string} */ id) => ({ mode: id ? 'guided' : 'free', project: id ? projectById(id) : null, progress: [], selection: null, diagnoses: [] }),
      focusProject() {}, clearProjectFocus() {},
    }));
    /** @param {string} label */
    const button = label => /** @type {HTMLButtonElement} */ ([...dom.window.document.querySelectorAll('#tools button')].find(b => b.textContent === label));
    button('Next hint').click();
    assert.match(dom.window.document.querySelector('#hint')?.textContent ?? '', /Choose a project first/);
    button('Next hint').click();
    assert.equal(/** @type {HTMLElement} */ (dom.window.document.querySelector('#hint')).hidden, true);
    button('Wiring overview').click();
    assert.match(dom.window.document.querySelector('#hint')?.textContent ?? '', /Choose a project first/);
    button('Wiring overview').click();
    assert.equal(/** @type {HTMLElement} */ (dom.window.document.querySelector('#hint')).hidden, true);
    assert.ok(panels);
  } finally { globalThis.document = previous.document; globalThis.window = previous.window; globalThis.addEventListener = previous.addEventListener; dom.window.close(); }
});

test('the overview button toggles closed even after the project selection clears', () => {
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { url: 'https://example.test/sim/' });
  const previous = { document: globalThis.document, window: globalThis.window, addEventListener: globalThis.addEventListener };
  globalThis.document = dom.window.document; globalThis.window = dom.window; globalThis.addEventListener = dom.window.addEventListener.bind(dom.window);
  try {
    createPanels(/** @type {any} */ ({ hint: () => null, reset() {}, follow() {}, add() {}, carry() {}, start() {}, speed: 1, rememberSpeed() {},
      projectState: (/** @type {string} */ id) => { const plan = planById(id); return { mode: plan ? 'guided' : 'free', evaluated: true, project: plan, progress: [], selection: null, diagnoses: [] }; },
      planOptions: (/** @type {any} */ options) => options, clearProjectFocus() {}, focusProject() {},
    }));
    const select = /** @type {HTMLSelectElement} */ (dom.window.document.querySelector('#project-panel select'));
    const button = /** @type {HTMLButtonElement} */ ([...dom.window.document.querySelectorAll('#tools button')].find(item => item.textContent === 'Wiring overview'));
    const panel = /** @type {HTMLElement} */ (dom.window.document.querySelector('#diagram'));
    select.value = 'audio'; select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    button.click();
    assert.equal(panel.hidden, false);
    select.value = ''; select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    button.click();
    assert.equal(panel.hidden, true);
    button.click();
    assert.equal(panel.hidden, true, 'no project keeps the overview closed');
  } finally { globalThis.document = previous.document; globalThis.window = previous.window; globalThis.addEventListener = previous.addEventListener; dom.window.close(); }
});
