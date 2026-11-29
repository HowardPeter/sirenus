// Screenshots the control room in fixture mode, one PNG per screen, scenario and
// width, plus web/screenshots/README.md that pairs each PNG with its wireframe
// (docs/images/wireframes/<id>.png). The pairs follow the "Map" of
// docs/briefs/m7-control-room-ux.md and, for drill rows, the design of
// .kiro/specs/control-room-drill. Lets Kiro do the visual check of
// .kiro/steering/ui.md without the chrome-devtools MCP.
//
// Usage: node app.mjs <chrome-executable> <base-url> <output-dir> [filter]
// Normally run through scripts/ui-shots.sh. `filter` keeps only shots whose
// name contains it (e.g. "incident" or "level3").
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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
const WIDTHS = [
  [1440, 900],
  [390, 844],
];

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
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
} finally {
  await browser.close();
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
  ].join('\n');
  await writeFile(join(outDir, 'README.md'), md);
}
console.log(`${rows.length} screenshots → ${outDir}`);
