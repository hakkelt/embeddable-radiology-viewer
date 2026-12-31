// The notebook half of the anywidget-bundle spike.
//
// Starts a real JupyterLab from the spike's own uv venv, drives it with a real
// browser, runs the notebook, and reads the probe result out of the rendered
// widget output. Nothing here is simulated: if this passes, the bundle loads
// under anywidget in JupyterLab.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const playground = resolve(here, '..');
const repoRoot = resolve(playground, '../..');
const notebookDir = resolve(playground, 'spikes/anywidget-bundle/notebook');
const jupyter = resolve(notebookDir, '.venv/Scripts/jupyter-lab.exe');
const jupyterPosix = resolve(notebookDir, '.venv/bin/jupyter-lab');
const exe = existsSync(jupyter) ? jupyter : jupyterPosix;

const PORT = 8899;
const TOKEN = 'volviewspike';

if (!existsSync(resolve(notebookDir, 'static/probe.js'))) {
  throw new Error('build the widget bundle first: npx vite build -c vite.widget.config.ts');
}

const server = spawn(
  exe,
  [
    '--no-browser',
    `--port=${PORT}`,
    `--ServerApp.token=${TOKEN}`,
    '--ServerApp.disable_check_xsrf=True',
    '--ServerApp.open_browser=False',
    `--ServerApp.root_dir=${notebookDir}`,
  ],
  { cwd: notebookDir, stdio: ['ignore', 'pipe', 'pipe'] }
);
const serverLog = [];
server.stdout.on('data', (d) => serverLog.push(String(d)));
server.stderr.on('data', (d) => serverLog.push(String(d)));

const ready = await (async () => {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`http://localhost:${PORT}/api/status?token=${TOKEN}`);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
})();

if (!ready) {
  server.kill();
  throw new Error(`JupyterLab did not start:\n${serverLog.join('').slice(-2000)}`);
}

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 400));
});
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`.slice(0, 400)));

let probe = null;
let error = null;
try {
  await page.goto(`http://localhost:${PORT}/lab/tree/probe.ipynb?token=${TOKEN}`, {
    waitUntil: 'domcontentloaded',
    timeout: 120_000,
  });
  // Wait for the notebook to be attached to a running kernel.
  await page.waitForSelector('.jp-Notebook', { timeout: 120_000 });
  await page.waitForTimeout(8000);

  await page.keyboard.press('Escape');
  // Run every cell from the top.
  await page.click('.jp-Notebook .jp-Cell', { timeout: 30_000 });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+Enter').catch(() => undefined);
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Shift+Enter');
    await page.waitForTimeout(1500);
  }

  const output = await page
    .waitForSelector('[data-volview-probe="done"]', { timeout: 180_000 })
    .catch(() => null);
  if (output) {
    probe = JSON.parse(await output.textContent());
  } else {
    error = 'the widget never rendered a probe result';
  }
} catch (err) {
  error = String(err).slice(0, 1000);
}

const screenshot = resolve(repoRoot, 'apps/playground/.artifacts/spike-anywidget-jupyterlab.png');
await mkdir(dirname(screenshot), { recursive: true });
await page.screenshot({ path: screenshot, fullPage: false });

// Did the viewport inside the widget actually paint? Screenshot compositing is the
// only reliable readback for a WebGL canvas.
let painted = null;
const canvas = await page.$('[data-volview-canvas]');
if (canvas) {
  const shot = await canvas.screenshot();
  const seen = new Set();
  for (let i = 0; i < shot.length; i += 7) seen.add(shot[i]);
  painted = seen.size > 4;
}

await browser.close();
server.kill();

const out = resolve(repoRoot, 'apps/playground/.artifacts/spike-anywidget-notebook.json');
const payload = {
  ranAt: new Date().toISOString(),
  host: 'JupyterLab (uv venv, anywidget)',
  jupyterLabVersion: (serverLog.join('').match(/Jupyter Server [\d.]+|JupyterLab [\d.]+/g) ?? [])[0],
  probe,
  viewportPainted: painted,
  error,
  consoleErrors: consoleErrors.slice(0, 20),
  screenshot,
};
await writeFile(out, `${JSON.stringify(payload, null, 2)}\n`);
console.log(JSON.stringify({ ...payload, probe: probe ? 'see file' : null }, null, 2));
console.log(`wrote ${out}`);

// Fold the notebook answer into the main results file if it is already there.
const mainPath = resolve(repoRoot, 'apps/playground/.artifacts/spike-results.json');
if (existsSync(mainPath)) {
  const main = JSON.parse(await readFile(mainPath, 'utf8'));
  const entry = main.results.find((r) => r.spike === 'anywidget-bundle');
  if (entry) {
    entry.facts.jupyterLab = { probe, error, consoleErrors: payload.consoleErrors };
    await writeFile(mainPath, `${JSON.stringify(main, null, 2)}\n`);
  }
}

process.exit(error ? 1 : 0);
