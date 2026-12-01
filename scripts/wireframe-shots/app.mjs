// Screenshots the control room in fixture mode, one PNG per screen, scenario and
// width, plus web/screenshots/README.md that pairs each PNG with its wireframe
// (docs/images/wireframes/<id>.png). The pairs follow the "Map" of
// docs/briefs/m7-control-room-ux.md and, for drill rows, the design of
// .kiro/specs/control-room-drill. Lets Kiro do the visual check of
// .kiro/steering/ui.md without the chrome-devtools MCP.
//
// Also shoots the virtual light window (web/virtual/beacon/, spec virtual-light) when that page
// exists: each state is driven by a State_Message posted on the `sirenus-light` BroadcastChannel,
// no backend, and paired with docs/images/light-phone-wireframes/<id>.png.
//
// Usage: node app.mjs <chrome-executable> <base-url> <output-dir> [filter]
// Normally run through scripts/ui-shots.sh. `filter` keeps only shots whose
// name contains it (e.g. "incident" or "level3").
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const [chrome, base, outDir, filter = ''] = process.argv.slice(2);
if (!chrome || !base || !outDir) {
  console.error('usage: node app.mjs <chrome> <base-url> <output-dir> [filter]');
  process.exit(2);
}

// [screen, path, scenario, wireframe ids at 1440, wireframe ids at 390]
const MAP = [
  ['overview', '/', 'quiet', '2a', '3n'],
  ['overview', '/', 'level2-waiting', '2b', '2r'],
  ['overview', '/', 'level2-acked', '2g', '2r'],
  ['overview', '/', 'tier2-zero', '2g', '2r'],
  ['overview', '/', 'level3', '2c', '2r'],
  ['overview', '/', 'offline', '2i', '2r'],
  ['overview', '/', 'load-error', '2j', '2r'],
  ['overview', '/', 'refresh-error', '2b + 2j', '2r'],
  ['overview', '/', 'demo-user', '2p', '2p'],
  ['incident', '/incidents', 'level2-waiting', '2d, 2n', '2f'],
  ['incident', '/incidents', 'level2-acked', '2n', '2f'],
  ['incident', '/incidents', 'tier2-zero', '2n', '2f'],
  ['incident', '/incidents', 'level3', '2k', '2f'],
  ['incident', '/incidents', 'context-partial', '2m', '2f'],
  ['incident', '/incidents', 'context-no-logs', '2m', '2f'],
  ['incident', '/incidents', 'context-other-account', '2m', '2f'],
  ['incident', '/incidents', 'incident-empty', '2l', '2f'],
  ['incident', '/incidents/unknown-id', 'incident-not-found', '2l', '2f'],
  ['review', '/review', 'review-many', '2e', '2s'],
  ['review', '/review', 'review-empty', '2o', '2s'],
  // M8 drill controls (.kiro/specs/control-room-drill, design "Fixture mode"). Each
  // drill Scenario opens its dialog or popover on load, so no click is needed.
  // Not shot: `live-drill` (timed script, no fixed state), 3c (control variants)
  // and 3d (level 3 + running drill): no single Scenario shows them; compare by hand.
  ['drill', '/', 'drill-off', '2a', '3n'],
  ['drill', '/', 'drill-idle', '3a', '3n'],
  ['drill', '/', 'drill-dialog-real', '3e', '3o'],
  ['drill', '/', 'drill-dialog-demo-user', '3e', '3o'],
  ['drill', '/', 'drill-dialog-stub', '3f', '3o'],
  ['drill', '/', 'drill-dialog-unknown-call', '3f', '3o'],
  ['drill', '/', 'drill-dialog-loading', '3g', '3o'],
  ['drill', '/', 'drill-dialog-error', '3h', '3o'],
  ['drill', '/', 'drill-start-busy', '3i', '3o'],
  ['drill', '/', 'drill-start-alarm-active', '3i', '3o'],
  ['drill', '/', 'drill-daily-limit', '3i', '3o'],
  ['drill', '/', 'drill-warming', '3j', '3p'],
  ['drill', '/', 'drill-injecting', '3b, 3k', '3p'],
  ['drill', '/', 'drill-recovering', '3l', '3p'],
  ['drill', '/', 'drill-ending', '3m', '3p'],
  ['drill', '/', 'drill-end-error', '3m', '3p'],
  ['drill', '/', 'drill-status-stale', '3m', '3p'],
  // Fix brief docs/briefs/m8-drill-fix.md part 3: no wireframe PNG, compare with the brief's sketch.
  ['drill', '/', 'starting', 'fix 3.1', 'fix 3.1'],
  ['drill', '/', 'fault-waiting', 'fix 3.1', 'fix 3.1'],
  ['drill', '/', 'fault-unacked', 'fix 3.3', 'fix 3.3'],
  ['drill', '/', 'fault-acked', 'fix 3.3', 'fix 3.3'],
  ['drill', '/', 'ended-failed-denied', 'fix 3.2', 'fix 3.2'],
  ['drill', '/', 'ended-ok', 'fix 3.2', 'fix 3.2'],
  ['drill', '/', 'ended-old', '3a', '3n'],
  ['incident', '/incidents', 'ended-failed-denied', '2n', '2f'],
  ['incident', '/incidents', 'incident-long-context', 'fix 3.4', 'fix 3.4'],
];
// Virtual light window (spec virtual-light, wireframes light-phone 2a/2b). [name, message or null,
// action, wireframe ids]. `message` is a State_Message without `sentAt`; null = no message (no-data).
// `locked` runs in a browser that keeps audio locked; the others run with audio allowed.
const LIGHT_PATH = '/virtual/beacon/index.html';
const LIGHT_PAGE = resolve(dirname(fileURLToPath(import.meta.url)), '../../web/virtual/beacon/index.html');
const LIGHT_SIZE = [420, 600]; // A small popup, as the window port opens it.
const LIGHT = [
  ['level0', { kind: 'light-state', state: 'level', level: 0 }, null, '2b'],
  ['level1', { kind: 'light-state', state: 'level', level: 1 }, null, '2b'],
  ['level2', { kind: 'light-state', state: 'level', level: 2 }, null, '2b'],
  ['level3', { kind: 'light-state', state: 'level', level: 3 }, null, '2a, 2b'],
  ['offline', { kind: 'light-state', state: 'offline' }, null, '2b'],
  ['no-data', null, null, '2b'],
  ['muted', { kind: 'light-state', state: 'level', level: 3 }, 'mute', '2b'],
  ['audio-locked', { kind: 'light-state', state: 'level', level: 2 }, 'locked', '2b'],
];

const WIDTHS = [
  [1440, 900],
  [390, 844],
];

// Audio allowed, so the light window shows "Mute" rather than its unlock banner.
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
let lockedBrowser; // Started only for the audio-locked shot.
const rows = [];
try {
  await mkdir(outDir, { recursive: true });
  if (!filter) {
    for (const f of await readdir(outDir)) if (/\.png$/.test(f)) await rm(join(outDir, f));
  }
  for (const [screen, path, scenario, wideIds, phoneIds] of MAP) {
    for (const [width, height] of WIDTHS) {
      const name = `${screen}-${scenario}-${width}`;
      if (filter && !name.includes(filter)) continue;
      // A fresh page per shot: once-per-session state (the shared-demo dialog) starts clean.
      const page = await browser.newPage();
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await page.goto(`${base}${path}?scenario=${scenario}`, { waitUntil: 'networkidle0' });
      // Fixture replies resolve after the first paint; let the screen settle on its data state.
      await new Promise((r) => setTimeout(r, 1200));
      // First screen only (what the judge sees without scrolling) and the full page.
      await page.screenshot({ path: join(outDir, `${name}.png`) });
      await page.screenshot({ path: join(outDir, `${name}-full.png`), fullPage: true });
      await page.close();
      rows.push([name, width === 1440 ? wideIds : phoneIds]);
    }
  }

  if (existsSync(LIGHT_PAGE)) {
    for (const [state, message, action, ids] of LIGHT) {
      const name = `light-${state}-${LIGHT_SIZE[0]}`;
      if (filter && !name.includes(filter)) continue;
      if (action === 'locked' && !lockedBrowser) {
        lockedBrowser = await puppeteer.launch({
          executablePath: chrome,
          headless: true,
          args: ['--no-sandbox', '--autoplay-policy=document-user-activation-required'],
        });
      }
      const page = await (action === 'locked' ? lockedBrowser : browser).newPage();
      await page.setViewport({ width: LIGHT_SIZE[0], height: LIGHT_SIZE[1], deviceScaleFactor: 1 });
      await page.goto(`${base}${LIGHT_PATH}`, { waitUntil: 'networkidle0' });
      await new Promise((r) => setTimeout(r, 500));
      if (message) {
        // A second channel object in the same page receives it, like a Control_Room tab would send it.
        await page.evaluate((m) => {
          new BroadcastChannel('sirenus-light').postMessage({ ...m, sentAt: Date.now() });
        }, message);
      }
      if (action === 'mute') await page.click('[data-testid="mute-button"]');
      // Fixed delay after the state starts, so each blink is shot at the same phase every run: early
      // enough that level 2 and 3 are in their red "on" phase (level 3 is on for under 167 ms).
      await new Promise((r) => setTimeout(r, 40));
      await page.screenshot({ path: join(outDir, `${name}.png`) });
      await page.close();
      rows.push([name, ids]);
    }
  } else {
    console.log(`virtual light page not found (${LIGHT_PAGE}); light shots skipped`);
  }
} finally {
  await browser.close();
  if (lockedBrowser) await lockedBrowser.close();
}

// The README always lists every MAP shot whose PNG is on disk, so a filtered run
// (e.g. `drill`) adds its pairs without dropping the others.
const present = new Set(await readdir(outDir));
const pairs = [];
for (const [screen, , scenario, wideIds, phoneIds] of MAP) {
  for (const [width] of WIDTHS) {
    const name = `${screen}-${scenario}-${width}`;
    if (present.has(`${name}.png`)) pairs.push([name, width === 1440 ? wideIds : phoneIds]);
  }
}
{
  const wf = (ids) =>
    ids
      .split(/[,+]/)
      .map((s) => s.trim())
      .map((id) =>
        id.startsWith('fix ')
          ? `[m8-drill-fix ${id.slice(4)} sketch](../../docs/briefs/m8-drill-fix.md)`
          : `[${id}](../../docs/images/wireframes/${id}.png)`,
      )
      .join(' + ');
  const lightPairs = [];
  for (const [state, , , ids] of LIGHT) {
    const name = `light-${state}-${LIGHT_SIZE[0]}`;
    if (present.has(`${name}.png`)) lightPairs.push([name, ids]);
  }
  const lightWf = (ids) =>
    ids
      .split(',')
      .map((s) => s.trim())
      .map((id) => `[light-phone ${id}](../../docs/images/light-phone-wireframes/${id}.png)`)
      .join(' + ');
  const md = [
    '# Control room screenshots',
    '',
    'Generated by `scripts/ui-shots.sh` from fixture mode. Do not edit; regenerate.',
    '',
    'Each row pairs a screenshot with its wireframe (`docs/images/wireframes/<id>.png`, text in `<id>.md`). `-full` is the whole page; the plain PNG is the first screen only, which is what the fold rules mean.',
    '',
    '| Screenshot | Wireframe |',
    '| --- | --- |',
    ...pairs.map(([name, ids]) => `| [${name}](${name}.png) · [full](${name}-full.png) | ${wf(ids)} |`),
    '',
    ...(lightPairs.length
      ? [
          '## Virtual light window',
          '',
          `The page \`${LIGHT_PATH}\` at ${LIGHT_SIZE[0]}×${LIGHT_SIZE[1]}, driven by State_Messages on the \`sirenus-light\` channel (no backend), shot about 40 ms after the state starts (red phase for levels 2 and 3). Wireframes: \`docs/images/light-phone-wireframes/\`.`,
          '',
          '| Screenshot | Wireframe |',
          '| --- | --- |',
          ...lightPairs.map(([name, ids]) => `| [${name}](${name}.png) | ${lightWf(ids)} |`),
          '',
        ]
      : []),
  ].join('\n');
  await writeFile(join(outDir, 'README.md'), md);
}
console.log(`${rows.length} screenshots → ${outDir}`);
