// Headless runner for the phase 0 spikes.
//
// Boots the playground on a Vite dev server, opens each spike page, waits for the
// page to publish window.__SPIKE_RESULT__, and writes the collected verdicts to
// apps/playground/.artifacts/spike-results.json. Console errors are captured per spike: a spike that
// reports "pass" while the console is full of WebGL errors has not passed.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const playground = resolve(here, '..');
const repoRoot = resolve(playground, '../..');

const SPIKES = [
  { name: 'shadow-dom', path: '/spikes/shadow-dom/', timeout: 120_000 },
  { name: 'dual-3d', path: '/spikes/dual-3d/', timeout: 240_000 },
  { name: '4d-timepoint', path: '/spikes/4d-timepoint/', timeout: 240_000 },
  { name: 'projection-cost', path: '/spikes/projection-cost/', timeout: 300_000 },
  { name: 'lazy-priority', path: '/spikes/lazy-priority/', timeout: 300_000 },
  { name: 'anywidget-bundle', path: '/spikes/anywidget-bundle/', timeout: 120_000 },
];

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));

async function realMouseDrag(page) {
  // The in-page checks dispatch synthetic events. This repeats one of them with a
  // trusted mouse, which is the path that actually exercises shadow-root event
  // retargeting: only the composed path reaches the viewport element.
  const rect = await page.evaluate(() => window.__shadow?.rect() ?? null);
  if (!rect) return { attempted: false };
  await page.evaluate(() => window.__shadow.activateWindowLevel());
  const before = await page.evaluate(() => window.__shadow.voi());
  await page.mouse.move(rect.x + 20, rect.y + 20);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(rect.x + 20 + i * 8, rect.y + 20 + i * 5);
  }
  await page.mouse.up();
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => window.__shadow.voi());
  return {
    attempted: true,
    voiChanged: JSON.stringify(before) !== JSON.stringify(after),
    before,
    after,
  };
}

/** Screenshot compositing is the only reliable way to read back a WebGL canvas. */
async function elementPainted(page, selector) {
  const buffer = await page.locator(selector).screenshot();
  const seen = new Set();
  for (let i = 0; i < buffer.length; i += 7) seen.add(buffer[i]);
  return seen.size > 4;
}

const server = await createServer({
  root: playground,
  configFile: resolve(playground, 'vite.config.ts'),
  server: { port: 5180, strictPort: true },
  logLevel: 'warn',
});
await server.listen();
const base = server.resolvedUrls.local[0].replace(/\/$/, '');
console.log(`playground on ${base}`);

const browser = await chromium.launch({
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--enable-webgl',
    '--js-flags=--max-old-space-size=8192',
  ],
});

const results = [];
for (const spike of SPIKES) {
  if (only.length && !only.includes(spike.name)) continue;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 400));
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`.slice(0, 400)));

  const startedAt = Date.now();
  let result;
  try {
    await page.goto(`${base}${spike.path}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__SPIKE_RESULT__, null, { timeout: spike.timeout });
    result = await page.evaluate(() => window.__SPIKE_RESULT__);
    if (spike.name === 'anywidget-bundle') {
      result.facts.painted = await elementPainted(page, '[data-volview-canvas]');
      if (!result.facts.painted) {
        result.verdict = 'partial';
        result.notes.push('The probe viewport screenshot is a single flat colour.');
      }
    }
    if (spike.name === 'shadow-dom') {
      result.facts.painted = await elementPainted(page, '#host');
      if (!result.facts.painted) {
        result.verdict = 'partial';
        result.notes.push('The shadow-root viewport screenshot is a single flat colour.');
      }
      result.facts.trustedMouseDrag = await realMouseDrag(page);
      if (result.facts.trustedMouseDrag.attempted && !result.facts.trustedMouseDrag.voiChanged) {
        result.verdict = 'partial';
        result.notes.push('A trusted (retargeted) mouse drag did not move the VOI.');
      }
    }
  } catch (err) {
    result = {
      spike: spike.name,
      verdict: 'fail',
      question: '',
      facts: {},
      notes: [],
      error: String(err).slice(0, 800),
    };
  }
  result.consoleErrors = consoleErrors.slice(0, 20);
  result.elapsedMs = Date.now() - startedAt;
  results.push(result);
  console.log(
    `${spike.name.padEnd(16)} ${String(result.verdict).padEnd(8)} ${result.elapsedMs} ms` +
      (consoleErrors.length ? `  (${consoleErrors.length} console errors)` : '')
  );
  await context.close();
}

await browser.close();
await server.close();

const out = resolve(repoRoot, 'apps/playground/.artifacts/spike-results.json');
await mkdir(dirname(out), { recursive: true });
await writeFile(
  out,
  `${JSON.stringify({ ranAt: new Date().toISOString(), node: process.version, results }, null, 2)}\n`
);
console.log(`\nwrote ${out}`);

const failed = results.filter((r) => r.verdict === 'fail');
process.exit(failed.length ? 1 : 0);
