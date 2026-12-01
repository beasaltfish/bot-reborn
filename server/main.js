// `npm start`: the brain on this computer, and its admin page in the browser.
// Characters are made on that page; a body on the same Wi-Fi connects to
// ws://<this machine>:<port>/body, and a phone opens the page this brain
// serves at http://<this machine>:<port>/phone/ (the admin page's QR code).
//
// `npm run dev`: the same, with the pages from Vite instead of dist/ — edits
// reload the page, and node --watch-path restarts the brain when server/ or
// core/ change, so it never runs a core/ older than the one the pages get.

import { spawn } from 'node:child_process';
import { listCharacters, CHARACTERS_DIR } from './characters.js';
import { createBrainServer } from './brain-server.js';
import { lanAddresses } from './admin-api.js';
import { prepareBuild } from './build.js';
import { createDevPages } from './dev-pages.js';
import { renderEarcons, loadSfx } from './audio/render.js';
import {
  modelsPresent, loadSherpaNode, loadKeywords, createSpotter, createVoiceDetector,
} from './audio/sherpa-node.js';
import { BODY_PATH } from '../core/protocol.js';
import { keepPublished, BRAIN_HOST, SERVICE_TYPE } from './discovery.js';
import { hostname } from 'node:os';
import { loadPetFrames } from './pet/frames.js';
import { loadTarotFrames } from './tarot/frames.js';
import { loadBodyPlugins, BODIES_DIR } from './plugin-startup.js';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 8787);
const DEV = process.argv.includes('--dev');

if (!modelsPresent()) {
  console.error('Models missing. Run: npm run setup');
  process.exit(1);
}
if (!DEV) try {
  prepareBuild();
} catch (err) {
  console.error(`The pages could not be built (${/** @type {Error} */ (err).message}), so the brain does not start: a phone would get pages older than the brain. Fix the error above, or run: npm run setup`);
  process.exit(1);
}
for (const p of listCharacters().problems) console.error(`skipped ${p}`);
// Plugin bodies are installed locally, one directory each. A refused one is a
// line in this log, not a failed boot: the templates are unaffected.
loadBodyPlugins();

const sherpa = loadSherpaNode();
const keywords = loadKeywords();
const server = createBrainServer({
  dir: CHARACTERS_DIR,
  makeEars: () => ({ kws: createSpotter(sherpa, keywords), vad: createVoiceDetector(sherpa) }),
  sfx: loadSfx(),
  earcons: renderEarcons(),
  // The dog is the same for every character, so it is loaded once (spec §7).
  // It is trusted repository art and bigger than the plugin cap (414 JPEGs),
  // and it loads at boot rather than in a connection callback, so it gets a
  // ceiling of its own while a plugin's frames keep the default budget.
  petFrames: loadPetFrames(
    fileURLToPath(new URL('./pet/frames', import.meta.url)),
    undefined,
    { maxFiles: 600 },
  ),
  // Likewise the cards: the same deck for every tarot character.
  tarotFrames: loadTarotFrames(fileURLToPath(new URL('./tarot/cards', import.meta.url))),
  dev: DEV,
  // What this repository ships, and where an install writes: the same bodies
  // directory `loadBodyPlugins()` just read, or a reload would clear it.
  modulesDir: fileURLToPath(new URL('../modules', import.meta.url)),
  bodiesDir: BODIES_DIR,
  ...(DEV ? { pages: (/** @type {import('node:http').Server} */ http) => createDevPages(http) } : {}),
});
const port = await server.listen(PORT);

// A body with no url typed finds the brain by this. Failing to advertise
// costs only that convenience, so the brain starts anyway.
try {
  const ad = keepPublished({ port, name: hostname(), addresses: lanAddresses });
  console.log(`advertising as ${BRAIN_HOST} (_${SERVICE_TYPE}._tcp)`);
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { ad.stop(); process.exit(0); });
} catch (err) {
  console.error(`could not advertise on the network (${/** @type {Error} */ (err).message}); a body needs its url typed`);
}

const admin = `http://localhost:${port}/`;
const lan = lanAddresses();
console.log(`admin page: ${admin}`);
for (const ip of lan) {
  console.log(`body URL: ws://${ip}:${port}${BODY_PATH}`);
  console.log(`phone page: http://${ip}:${port}/phone/`);
}
console.log('phone: Chrome must treat that address as secure — chrome://flags/#unsafely-treat-insecure-origin-as-secure');

if (DEV) console.log('dev mode: edits reload the page; server/ and core/ edits restart the brain');
// Not in dev mode: every restart would open another tab.
else if (process.env.BOT_REBORN_NO_OPEN !== '1') openBrowser(admin);

/** Best effort: a machine with no browser just doesn't get one. @param {string} url */
function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  spawn(cmd, /** @type {string[]} */ (args), { stdio: 'ignore', detached: true })
    .on('error', () => {}).unref();
}
