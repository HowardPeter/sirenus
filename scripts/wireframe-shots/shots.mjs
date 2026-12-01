// Renders docs/images/control-room-wireframes.html (a Claude Design bundle that
// needs JavaScript) to one PNG and one Markdown text file per wireframe id, so
// Kiro can read the wireframes without a browser.
//
// Usage: node shots.mjs <chrome-executable> <input.html> <output-dir>
// Normally run through scripts/wireframe-shots.sh.
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

const [chrome, input, outDir, title = 'Control room wireframes'] = process.argv.slice(2);
if (!chrome || !input || !outDir) {
  console.error('usage: node shots.mjs <chrome> <input.html> <output-dir> [readme-title]');
  process.exit(2);
}

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox'],
});

try {
  const page = await browser.newPage();
  // Wide enough that no wireframe card wraps or gets clipped.
  await page.setViewport({ width: 2200, height: 1200, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(resolve(input)).href, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.dv-opt', { timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  // Claude Design adds a floating badge; it is not part of any wireframe.
  await page.evaluate(() => document.getElementById('__claude_design_branding')?.remove());

  const options = await page.$$eval('.dv-opt', (els) =>
    els.map((el) => {
      const text = (sel) => el.querySelector(sel)?.innerText.trim() ?? '';
      const turn = el.closest('.dv-turn');
      // The group heading (e.g. "Overview") is the closest .dv-grp before the option list.
      let grp = el.closest('.dv-opts')?.previousElementSibling;
      while (grp && !grp.classList.contains('dv-grp')) grp = grp.previousElementSibling;
      const label = text('.dv-olabel');
      return {
        id: el.id,
        title: label.replace(new RegExp(`^${el.id}\\s*`), '').trim(),
        section: (turn?.querySelector('.dv-thd')?.innerText ?? '').trim().replace(/\s*\n\s*/g, ' · '),
        sectionSub: turn?.querySelector('.dv-sub')?.innerText.trim() ?? '',
        group: grp?.innerText.trim() ?? '',
        // Older bundles wrap the frame in .dv-card and the rules in .note; newer ones use
        // a plain frame div and <p> captions as direct children of the option.
        screen:
          text('.dv-card') ||
          [...el.children]
            .filter((c) => !c.matches('.dv-olabel, .note, p'))
            .map((c) => c.innerText.trim())
            .join('\n'),
        notes: [...el.querySelectorAll(':scope > .note, :scope > p')].map((n) => n.innerText.trim()),
      };
    }),
  );
  if (options.length === 0) throw new Error('no .dv-opt element found');

  // Replace the previous output so a deleted wireframe leaves no stale file.
  await mkdir(outDir, { recursive: true });
  for (const f of await readdir(outDir)) {
    if (/\.(png|md)$/.test(f)) await rm(join(outDir, f));
  }

  const source = basename(input);
  const index = [];
  for (const o of options) {
    const el = await page.$(`[id="${o.id}"]`);
    await el.screenshot({ path: join(outDir, `${o.id}.png`) });

    const md = [
      `# ${o.id} · ${o.title}`,
      '',
      `Section: ${o.section}${o.group ? ` › ${o.group}` : ''}`,
      '',
      `![${o.id}](${o.id}.png)`,
      '',
      `Generated from \`docs/images/${source}\` by \`scripts/wireframe-shots.sh\`. Do not edit; regenerate.`,
      '',
      '## Notes (rules, not UI)',
      '',
      ...(o.notes.length ? o.notes.map((n) => `- ${n.replace(/\s*\n\s*/g, ' ')}`) : ['- none']),
      '',
      '## Text on screen (top to bottom)',
      '',
      '```text',
      o.screen,
      '```',
      '',
    ].join('\n');
    await writeFile(join(outDir, `${o.id}.md`), md);
    index.push(o);
  }

  // README index, grouped by section in page order.
  const lines = [
    `# ${title}`,
    '',
    `Generated from \`docs/images/${source}\` by \`scripts/wireframe-shots.sh\`. Do not edit; regenerate after the HTML changes.`,
    '',
    'Each id has a PNG (layout, hierarchy, color) and a Markdown file (exact UI text and the NOTE rules). Where they disagree with a brief, the brief wins.',
  ];
  let section = null;
  let group = null;
  // Sections by number ("2 …" before "3 …"); inside a section keep page order (stable sort).
  for (const o of [...index].sort((a, b) => a.section.localeCompare(b.section, 'en', { numeric: true }))) {
    if (o.section !== section) {
      section = o.section;
      group = null;
      lines.push('', `## ${section}`);
      if (o.sectionSub) lines.push('', o.sectionSub.replace(/\s*\n\s*/g, ' '));
    }
    if (o.group !== group) {
      group = o.group;
      if (group) lines.push('', `**${group}**`, '');
    }
    lines.push(`- [${o.id}](${o.id}.md) · ${o.title} · [png](${o.id}.png)`);
  }
  await writeFile(join(outDir, 'README.md'), lines.join('\n') + '\n');

  console.log(`${index.length} wireframes → ${outDir}: ${index.map((o) => o.id).join(' ')}`);
} finally {
  await browser.close();
}
