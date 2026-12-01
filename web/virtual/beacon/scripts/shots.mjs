// Screenshots the virtual light window (web/virtual/beacon/) for the visual check of the
// virtual-light spec, design "Visual check". Each state is driven by a State_Message posted on
// the `sirenus-light` BroadcastChannel, no backend. Writes web/virtual/beacon/screenshots/
// light-<state>-420.png and a README.md that pairs each PNG with its wireframe in
// docs/images/light-phone-wireframes/ (format of web/screenshots/README.md).
//
// Usage: node web/virtual/beacon/scripts/shots.mjs [filter]   (from the repo root)
// Env: BASE_URL (default http://localhost:5174; a vite dev server is started there if nothing
// answers), CHROME_PATH (default: Chrome for Testing in ~/.cache/chrome, as scripts/ui-shots.sh).
// Same browser approach as scripts/wireframe-shots/app.mjs; puppeteer-core is taken from there.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const outDir = resolve(here, '../screenshots');
const filter = process.argv[2] ?? '';
const base = process.env.BASE_URL ?? 'http://localhost:5174';
const PATH = '/virtual/beacon/index.html';
const SIZE = [420, 600]; // A small popup, as the window port opens it.

// [state, State_Message without sentAt (null = none sent, so no-data), action, wireframe ids]
const SHOTS = [
  ['level0', { kind: 'light-state', state: 'level', level: 0 }, null, ['2b']],
  ['level1', { kind: 'light-state', state: 'level', level: 1 }, null, ['2b']],
  ['level2', { kind: 'light-state', state: 'level', level: 2 }, null, ['2b']],
  ['level3', { kind: 'light-state', state: 'level', level: 3 }, null, ['2a', '2b']],
  ['offline', { kind: 'light-state', state: 'offline' }, null, ['2b']],
  ['no-data', null, null, ['2b']],
  ['muted', { kind: 'light-state', state: 'level', level: 3 }, 'mute', ['2a']],
  ['audio-locked', { kind: 'light-state', state: 'level', level: 2 }, 'locked', ['2b']],
];

const require = createRequire(join(root, 'scripts/wireframe-shots/package.json'));
const puppeteer = require('puppeteer-core');

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = process.env.CHROME_CACHE ?? join(homedir(), '.cache/chrome');
  try {
    const dirs = readdirSync(join(cache, 'chrome')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (dirs.length) return join(cache, 'chrome', dirs[dirs.length - 1], 'chrome-linux64/chrome');
  } catch {
    // fall through
  }
  console.error('No Chrome found: set CHROME_PATH or run scripts/ui-shots.sh once to install it.');
  process.exit(2);
}

const reachable = async () => {
  try {
    await fetch(`${base}/`);
    return true;
  } catch {
    return false;
  }
};

let server;
if (!(await reachable())) {
  const port = new URL(base).port || '5174';
  server = spawn('npx', ['vite', '--mode', 'fixture', '--port', port, '--strictPort'], {
    cwd: join(root, 'web'),
    stdio: 'ignore',
    detached: true,
  });
  for (let i = 0; i < 60 && !(await reachable()); i++) await new Promise((r) => setTimeout(r, 500));
  if (!(await reachable())) {
    console.error(`dev server did not start at ${base}`);
    process.exit(1);
  }
}
const stopServer = () => {
  if (server?.pid) {
    try {
      process.kill(-server.pid);
    } catch {
      // already gone
    }
  }
};

const chrome = findChrome();
const launch = (policy) =>
  puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', `--autoplay-policy=${policy}`],
  });
// Audio allowed shows "Mute" rather than the unlock button; the locked browser needs a gesture.
const browser = await launch('no-user-gesture-required');
let lockedBrowser;
try {
  await mkdir(outDir, { recursive: true });
  if (!filter) for (const f of await readdir(outDir)) if (f.endsWith('.png')) await rm(join(outDir, f));
  for (const [state, message, action] of SHOTS) {
    const name = `light-${state}-${SIZE[0]}`;
    if (filter && !name.includes(filter)) continue;
    if (action === 'locked') lockedBrowser ??= await launch('document-user-activation-required');
    const page = await (action === 'locked' ? lockedBrowser : browser).newPage();
    await page.setViewport({ width: SIZE[0], height: SIZE[1], deviceScaleFactor: 1 });
    await page.goto(`${base}${PATH}`, { waitUntil: 'networkidle0' });
    await new Promise((r) => setTimeout(r, 500));
    if (message) {
      // Another channel object in the same page, like a Control_Room tab sending it.
      await page.evaluate((m) => {
        const ch = new BroadcastChannel('sirenus-light');
        ch.postMessage({ ...m, sentAt: Date.now() });
        ch.close();
      }, message);
    }
    if (action === 'mute') await page.click('[data-testid="mute-button"]');
    // Fixed delay after the state starts, so each blink is shot at the same phase every run
    // (levels 2 and 3 are in their red "on" phase).
    await new Promise((r) => setTimeout(r, 40));
    await page.screenshot({ path: join(outDir, `${name}.png`) });
    await page.close();
  }
} finally {
  await browser.close();
  if (lockedBrowser) await lockedBrowser.close();
  stopServer();
}

// The README lists every shot whose PNG is on disk, so a filtered run keeps the others.
const present = new Set(await readdir(outDir));
const wf = (ids) =>
  ids.map((id) => `[${id}](../../../../docs/images/light-phone-wireframes/${id}.png)`).join(' + ');
const rows = SHOTS.map(([state, , , ids]) => [`light-${state}-${SIZE[0]}`, ids]).filter(([name]) =>
  present.has(`${name}.png`),
);
const md = [
  '# Virtual light screenshots',
  '',
  'Generated by `web/virtual/beacon/scripts/shots.mjs`. Do not edit; regenerate.',
  '',
  `Each row pairs a screenshot with its wireframe (\`docs/images/light-phone-wireframes/<id>.png\`, text in \`<id>.md\`). The page \`${PATH}\` at ${SIZE[0]}×${SIZE[1]} is driven by State_Messages on the \`sirenus-light\` channel (no backend) and shot about 40 ms after the state starts (red phase for levels 2 and 3).`,
  '',
  '| Screenshot | Wireframe |',
  '| --- | --- |',
  ...rows.map(([name, ids]) => `| [${name}](${name}.png) | ${wf(ids)} |`),
  '',
].join('\n');
await writeFile(join(outDir, 'README.md'), md);
console.log(`${rows.length} screenshots → ${outDir}`);
