// Screenshots the virtual phone window (web/virtual/phone/) for the visual check of the
// virtual-phone spec, design "Visual check". Each state is driven by fake relay messages on the
// `sirenus-phone` BroadcastChannel, no backend. Writes web/virtual/phone/screenshots/
// phone-<state>-<width>.png and a README.md that pairs each PNG with its wireframe in
// docs/images/light-phone-wireframes/ (format of web/screenshots/README.md).
//
// Usage: node web/virtual/phone/scripts/shots.mjs [filter]   (from the repo root)
// Env: BASE_URL (default http://localhost:5174; a vite dev server is started there if nothing
// answers), CHROME_PATH (default: Chrome for Testing in ~/.cache/chrome, as scripts/ui-shots.sh).
// Same browser approach as web/virtual/beacon/scripts/shots.mjs; puppeteer-core is taken from
// scripts/wireframe-shots.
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
const PATH = '/virtual/phone/index.html';
const SIZE = [380, 760]; // A small popup, as the window port opens it.

const CALL = { kind: 'call-event', type: 'call_requested', incidentId: 'inc-1', at: '2026-11-27T14:02:00Z', tier: 1, name: 'Linh N.', role: 'Primary on-call' };
const CALL2 = { ...CALL, tier: 2, name: 'Minh T.', role: 'Secondary on-call' };
const ev = (type) => ({ kind: 'call-event', type, incidentId: 'inc-1', at: '2026-11-27T14:03:00Z' });

// Steps: ['send', message] posts as the relay; ['click', testid]; ['wait', ms];
// ['ack', result] sets the answer to the next ack-request; ['audio', 'ok'|'fail'] likewise.
// [name, steps, wireframe ids]
const SHOTS = [
  ['waiting', [['send', { kind: 'heartbeat' }]], ['2e']],
  ['offline-notice', [['wait', 5500]], ['2e']],
  ['ringing-tier1', [['send', CALL]], ['2c']],
  ['ringing-tier2', [['send', CALL2]], ['2c']],
  ['in-call', [['send', CALL], ['click', 'answer'], ['wait', 300]], ['2d']],
  ['in-call-audio-failed', [['audio', 'fail'], ['send', CALL], ['click', 'answer'], ['wait', 300]], ['2d']],
  [
    'last-replay',
    [['send', CALL], ['click', 'answer'], ['wait', 300], ['click', 'key-9'], ['click', 'key-9'], ['click', 'key-9'], ['wait', 200]],
    ['2e'],
  ],
  ['acked', [['ack', 'acked'], ['send', CALL], ['click', 'answer'], ['wait', 300], ['click', 'key-1'], ['wait', 300]], ['2e']],
  ['too-late', [['ack', 'not_waiting'], ['send', CALL], ['click', 'answer'], ['wait', 300], ['click', 'key-1'], ['wait', 300]], ['2e']],
  ['ack-error', [['ack', 'error'], ['send', CALL], ['click', 'answer'], ['wait', 300], ['click', 'key-1'], ['wait', 300]], ['2e']],
  ['missed-declined', [['send', CALL], ['click', 'decline'], ['wait', 200]], ['2e']],
  ['missed-escalated', [['send', CALL], ['send', ev('escalated')], ['wait', 200]], ['2e']],
  ['closed', [['send', CALL], ['send', ev('closed')], ['wait', 200]], ['2e']],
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page: a second channel object plays the Phone_Relay. It answers audio-request with
// a silent 60 s WAV (or a failure) and ack-request with the chosen result.
function installFakeRelay() {
  const ch = new BroadcastChannel('sirenus-phone');
  window.__relay = { ch, ack: 'acked', audio: 'ok' };
  const wav = () => {
    const rate = 8000;
    const n = rate * 60;
    const buf = new ArrayBuffer(44 + n);
    const v = new DataView(buf);
    const t = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    t(0, 'RIFF');
    v.setUint32(4, 36 + n, true);
    t(8, 'WAVEfmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, rate, true);
    v.setUint32(28, rate, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 8, true);
    t(36, 'data');
    v.setUint32(40, n, true);
    new Uint8Array(buf, 44).fill(128);
    return buf;
  };
  ch.onmessage = (e) => {
    const m = e.data;
    if (m?.kind === 'audio-request') {
      ch.postMessage(
        window.__relay.audio === 'ok'
          ? { kind: 'audio-reply', requestId: m.requestId, ok: true, bytes: wav(), mime: 'audio/wav' }
          : { kind: 'audio-reply', requestId: m.requestId, ok: false },
      );
    } else if (m?.kind === 'ack-request') {
      ch.postMessage({ kind: 'ack-result', requestId: m.requestId, result: window.__relay.ack });
    }
  };
}

const chrome = findChrome();
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
try {
  await mkdir(outDir, { recursive: true });
  if (!filter) for (const f of await readdir(outDir)) if (f.endsWith('.png')) await rm(join(outDir, f));
  for (const [state, steps] of SHOTS) {
    const name = `phone-${state}-${SIZE[0]}`;
    if (filter && !name.includes(filter)) continue;
    const page = await browser.newPage();
    await page.setViewport({ width: SIZE[0], height: SIZE[1], deviceScaleFactor: 1 });
    await page.goto(`${base}${PATH}`, { waitUntil: 'networkidle0' });
    await page.evaluate(installFakeRelay);
    await sleep(300);
    for (const [op, arg] of steps) {
      if (op === 'send') await page.evaluate((m) => window.__relay.ch.postMessage(m), arg);
      else if (op === 'click') await page.click(`[data-testid="${arg}"]`);
      else if (op === 'wait') await sleep(arg);
      else if (op === 'ack') await page.evaluate((r) => (window.__relay.ack = r), arg);
      else if (op === 'audio') await page.evaluate((r) => (window.__relay.audio = r), arg);
      await sleep(80);
    }
    await page.screenshot({ path: join(outDir, `${name}.png`) });
    await page.close();
  }
} finally {
  await browser.close();
  stopServer();
}

// The README lists every shot whose PNG is on disk, so a filtered run keeps the others.
const present = new Set(await readdir(outDir));
const wf = (ids) =>
  ids.map((id) => `[${id}](../../../../docs/images/light-phone-wireframes/${id}.png)`).join(' + ');
const rows = SHOTS.map(([state, , ids]) => [`phone-${state}-${SIZE[0]}`, ids]).filter(([name]) =>
  present.has(`${name}.png`),
);
const md = [
  '# Virtual phone screenshots',
  '',
  'Generated by `web/virtual/phone/scripts/shots.mjs`. Do not edit; regenerate.',
  '',
  `Each row pairs a screenshot with its wireframe (\`docs/images/light-phone-wireframes/<id>.png\`, text in \`<id>.md\`). The page \`${PATH}\` at ${SIZE[0]}×${SIZE[1]} is driven by fake relay messages on the \`sirenus-phone\` channel (no backend). Wireframe \`2e\` shows several states in one image; Missed and the offline notice have no wireframe of their own and are paired with \`2e\` for the shared look.`,
  '',
  '| Screenshot | Wireframe |',
  '| --- | --- |',
  ...rows.map(([name, ids]) => `| [${name}](${name}.png) | ${wf(ids)} |`),
  '',
].join('\n');
await writeFile(join(outDir, 'README.md'), md);
console.log(`${rows.length} screenshots → ${outDir}`);
