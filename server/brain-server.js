// The brain as a server: the admin page and its API, and the wiring simulator
// on /sim/, for this machine only; the phone's page on /phone/ and what it
// loads for this network (server/pages.js says which addresses those are);
// the body link on /body for anyone with a character's token; and a
// robot for each body that connects — built from that character's config
// (server/body split spec §1.1, admin spec §2). Construction only; main.js
// decides where the pieces come from.

import { createServer } from 'node:http';
import { createLink } from './link.js';
import { createScreenLink } from './screen-link.js';
import { BODY_PATH, SCREEN_PATH } from '../core/protocol.js';
import { startRobot } from './robot.js';
import { listCharacters, findByToken, updateConfig, ready } from './characters.js';
import { isLocalRequest } from './local-guard.js';
import { lanAllowed, pathOf } from './pages.js';
import { servePreview } from './preview.js';
import { createDistPages, DIST_DIR, FIXTURES_DIR } from './dist-pages.js';
import { createAdminApi, setupIdFor } from './admin-api.js';
import { createPresence } from './presence.js';
import { resolveBody } from '../core/bodies.js';
import { loadModules } from './modules.js';
import { BODIES_DIR } from './plugin-startup.js';
import { framesForBody } from './screen/source.js';

/**
 * @param {{
 *   dir: string,
 *   pages?: (http: import('node:http').Server) => import('./pages.js').PageServer,
 *   fetch?: typeof fetch,
 *   makeEars: () => { kws: any, vad: any },
 *   sfx: Map<any, Int16Array>, earcons: Record<string, Int16Array>,
 *   log?: (line: string) => void, slackMs?: number, allowedOrigins?: string[],
 *   addresses?: () => string[], petFrames?: import('./pet/frames.js').PetFrames,
 *   tarotFrames?: import('./tarot/frames.js').TarotFrames,
 *   dev?: boolean,
 *   modulesDir?: string, bodiesDir?: string,
 * }} opts
 *   `modulesDir` is the catalogue the repository ships (read once, here);
 *   `bodiesDir` is where an install writes, and must be the directory the boot
 *   step loaded plugins from, or a reload would forget them.
 */
export function createBrainServer(opts) {
  const log = opts.log ?? console.log;
  // Who this process has met and answered. Memory only: a restart forgets.
  const presence = createPresence();
  /** @type {((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>) | null} */
  let api = null;
  /** @param {import('node:http').ServerResponse} res @param {number} status @param {string} text */
  const say = (res, status, text) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  };
  const http = createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      // A page that vanished mid-read (npm run build empties dist/) or a page
      // Vite could not transform: one failed request, not every body dropped.
      log(`serving ${req.url} failed: ${/** @type {Error} */ (err).message}`);
      if (!res.headersSent) say(res, 500, 'Something went wrong serving this page.\n');
      else res.destroy();
    }
  });
  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
  async function route(req, res) {
    const path = pathOf(req);
    // The phone's page and what it loads first: they are for the whole
    // network, and hold no key. The body link is a WebSocket upgrade and
    // never reaches here.
    if (path !== null && lanAllowed(path)) {
      if (!(await pages.serve(req, res))) say(res, 404, 'Not found\n');
      return;
    }
    // Everything else is the admin page or its API, both holding keys and
    // tokens, or the simulator, a bench tool: this machine only.
    if (!isLocalRequest(req)) {
      say(res, 403, 'The admin page only opens on the computer the brain runs on.\n');
      return;
    }
    if ((req.url ?? '').startsWith('/api/')) return void api?.(req, res);
    // The body previews: frames the pet and tarot bodies already render. After
    // the local check above, like the admin page — a body's picture is not
    // something the network gets to enumerate.
    if (path?.startsWith('/preview/')) return void (await servePreview(req, res));
    if (!(await pages.serve(req, res))) say(res, 404, 'Not found\n');
  }
  const pages = (opts.pages ?? (() => createDistPages({ dist: DIST_DIR, fixtures: FIXTURES_DIR })))(http);
  // The catalogue is the repository's, read once so no request touches disk:
  // a module refused here is one line in the log, not a failed boot. The bodies
  // directory defaults to the one plugin-startup.js reads.
  const corpus = loadModules(opts.modulesDir);
  const bodiesDir = opts.bodiesDir ?? BODIES_DIR;
  for (const problem of corpus.problems) log(problem);
  // An upgrade socket outlives every HTTP timeout, so one nobody takes is
  // refused here rather than left open: /body is the link's, /screen is the
  // pet screen's, hot reload is the dev pages', and nothing else is anyone's.
  http.on('upgrade', (req, socket) => {
    const path = pathOf(req);
    if (path === BODY_PATH || path === SCREEN_PATH || pages.upgrades?.(req)) return;
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });

  /** Looked up when admitted, used when built: the same object in between. */
  /** @type {Map<string, import('./characters.js').Character>} */
  const admitted = new Map();
  /**
   * The last body kind admitted for a pairing, for this process only. A
   * reconnect replaces it, so a board after a phone is a board again; a
   * re-created character has a new setup id and inherits nothing.
   * @type {Map<string, 'phone'>}
   */
  const bodyKinds = new Map();

  /**
   * A token to a character, read fresh at every hello so an edited file needs
   * no restart. Refused at the door rather than answering every turn with
   * apiFailed: a body can show "this character is not set up" once, plainly.
   * Shared by the body link and the screen link, which must not touch the
   * body's `admitted` map — a screen says nothing about whether a body is up.
   * @param {string} token
   * @returns {{ id: string, name: string, character: import('./characters.js').Character } | string}
   */
  const tokenLookup = (token) => {
    const now = listCharacters(opts.dir);
    for (const p of now.problems) log(`skipped ${p}`);
    const c = findByToken(now.characters, token);
    if (!c) return 'token';
    if (!ready(c.config)) return 'unconfigured';
    return { id: c.id, name: c.name, character: c };
  };

  const screen = createScreenLink({
    server: http, log, allowedOrigins: opts.allowedOrigins, admit: tokenLookup,
  });

  /** The robot each connected character is running, by character id. @type {Map<string, { drawCard(): boolean, stop(): void }>} */
  const robots = new Map();
  // One cache for the process: a plugin's frames directory is read once,
  // however many characters follow it, and a directory that failed is not read
  // again. The key is the directory (see screen/source.js), so two bodies can
  // never answer for each other's frames.
  /** @type {Map<string, import('./screen/source.js').FrameSource | null>} */
  const framesCache = new Map();

  // While a body has no source, its screens are kept blank at a low rate: one
  // frame a second is enough to catch a screen that was backpressured for the
  // first one, or one that connected after the body did. The generation is the
  // guard against a late async render overwriting a new source's first frame.
  const BLANK_INTERVAL_MS = 1000;
  /** @type {Map<string, NodeJS.Timeout>} */ const blankTimers = new Map();
  /** @type {Map<string, number>} */ const screenGenerations = new Map();
  /** @param {string} id @returns {number} */
  const newScreenGeneration = (id) => {
    const timer = blankTimers.get(id);
    if (timer) clearInterval(timer);
    blankTimers.delete(id);
    const generation = (screenGenerations.get(id) ?? 0) + 1;
    screenGenerations.set(id, generation);
    return generation;
  };

  const link = createLink({
    server: http,
    log,
    allowedOrigins: opts.allowedOrigins,
    admit: (token, hello) => {
      const who = tokenLookup(token);
      if (typeof who === 'string') return who;
      admitted.set(who.id, /** @type {import('./characters.js').Character} */ (who.character));
      // A plugin body is the only one that answers `cmd`/`result`; the link
      // refuses one that greets with protocol 2, because it would do nothing.
      const body = resolveBody(
        who.character.config.body?.id ?? 'toy',
        who.character.config.body,
      );
      // The optional marker is read only after the token was accepted; the
      // link records it only after its own one-body-per-character admission,
      // so a rejected second body cannot change what the summary says.
      return {
        id: who.id,
        name: who.name,
        ...(hello?.body === 'phone' ? { bodyKind: /** @type {const} */ ('phone') } : {}),
        ...(body.commands?.length ? { plugin: true } : {}),
      };
    },
    onBody: (conn, who) => {
      const c = /** @type {import('./characters.js').Character} */ (admitted.get(who.id));
      admitted.delete(who.id);
      const setupId = setupIdFor(c.token);
      if (who.bodyKind === 'phone') bodyKinds.set(setupId, 'phone');
      else bodyKinds.delete(setupId);
      presence.saw(c.id, setupId);
      // The body's screen source, resolved once per connection: the built-in
      // names draw the frames this process loaded at startup, any other name
      // draws the plugin's own directory. It is handed to the robot as the
      // animator's input rather than as a name, so nothing downstream has to
      // guess at a path — and no body inherits the previous one's frames.
      const body = resolveBody(c.config.body?.id ?? 'toy', c.config.body);
      // A new connection owns the screen source from here on: any blank tick
      // or pending render from the previous body is now stale.
      const generation = newScreenGeneration(c.id);
      const source = framesForBody(body, {
        cache: framesCache,
        builtin: { pet: opts.petFrames, tarot: opts.tarotFrames },
        log: (line) => log(`[${c.name}] ${line}`),
      });
      // A resolved source is exactly one renderer's input: tarot draws the
      // deck, and both pet and a plugin's own frames draw through the pet
      // animator. No source means neither; the screen is cleared below.
      /** @type {{ petFrames?: import('./pet/frames.js').PetFrames,
       *           tarotFrames?: import('./tarot/frames.js').TarotFrames }} */
      const frames = source?.kind === 'tarot'
        ? { tarotFrames: /** @type {import('./tarot/frames.js').TarotFrames} */ (source.frames) }
        : source
          ? { petFrames: /** @type {import('./pet/frames.js').PetFrames} */ (source.frames) }
          : {};
      // A body with no source owns a blank screen, not the last frame some
      // earlier body left on the panel. The screen link draws a solid JPEG in
      // each connected screen's size; repeating it once a second covers a
      // screen that was backpressured or connected later, and the generation
      // stops it the moment this body is replaced by a source.
      if (!source) {
        const tick = () => {
          void screen.blank(c.id, () => screenGenerations.get(c.id) === generation);
        };
        tick();
        blankTimers.set(c.id, setInterval(tick, BLANK_INTERVAL_MS));
      }
      // Fresh ears per body: the VAD holds the last body's half sentence.
      const robot = startRobot(conn, {
        config: c.config,
        // Only the field a robot changes by itself (§11.1's reply language).
        save: (cfg) => updateConfig(c.path, (disk) => { disk.replyLang = cfg.replyLang; }),
        fetch: opts.fetch,
        ears: opts.makeEars(),
        sfx: opts.sfx,
        earcons: opts.earcons,
        slackMs: opts.slackMs,
        ...frames,
        // Frames go to whichever screens this character has right now; with
        // none, the animator still runs and show() is a no-op.
        screen: (pick) => screen.show(c.id, pick),
        log: (line) => log(`[${c.name}] ${line}`),
        // The first time this body answers out loud: speech, or a pet's bark.
        onSpoke: () => presence.spoke(c.id, setupId),
      });
      robots.set(c.id, robot);
      conn.onClose(() => {
        robot.stop();
        // Stop the blank loop and invalidate any blank still being rendered.
        newScreenGeneration(c.id);
        if (robots.get(c.id) === robot) robots.delete(c.id);
      });
    },
  });

  api = createAdminApi({
    dir: opts.dir, link, addresses: opts.addresses, fetch: opts.fetch, presence,
    bodyKind: (setupId) => bodyKinds.get(setupId),
    modules: corpus.modules,
    bodiesDir,
    log,
    // Only in dev mode: a way to draw a card before the wand has a message of its own.
    dev: opts.dev ? { draw: (id) => robots.get(id)?.drawCard() ?? false } : undefined,
  });

  return {
    /** @param {number} port @returns {Promise<number>} the port actually bound */
    listen(port) {
      return new Promise((resolve) => http.listen(port, () =>
        resolve(/** @type {import('node:net').AddressInfo} */ (http.address()).port)));
    },
    async close() {
      for (const timer of blankTimers.values()) clearInterval(timer);
      blankTimers.clear();
      screen.close();
      link.close();
      await pages.close();
      return new Promise((resolve) => http.close(() => resolve(undefined)));
    },
  };
}
