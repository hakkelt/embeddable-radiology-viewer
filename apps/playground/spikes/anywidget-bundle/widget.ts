import { probeEnvironment } from '../../src/lib/envProbe';

/**
 * The anywidget entry point. Built as a single self-contained ESM file, which is
 * how anywidget wants it: the notebook host hands the module text to the browser
 * and there is no server to serve chunks from.
 *
 * It runs the same probe as the plain-browser page, so the two hosts are compared
 * on identical code.
 */
interface AnyModel {
  set(key: string, value: unknown): void;
  save_changes(): void;
}

async function render({ model, el }: { model: AnyModel; el: HTMLElement }): Promise<void> {
  const root = document.createElement('div');
  root.style.cssText = 'font:12px ui-monospace,monospace;white-space:pre-wrap';
  root.textContent = 'probing…';
  el.appendChild(root);

  let payload: unknown;
  try {
    payload = await probeEnvironment(el);
  } catch (err) {
    payload = { fatal: err instanceof Error ? `${err.message}\n${err.stack}` : String(err) };
  }

  const json = JSON.stringify(payload, null, 2);
  root.textContent = json;
  // Marked so the headless driver can find the result in the rendered output.
  root.setAttribute('data-volview-probe', 'done');
  (globalThis as unknown as Record<string, unknown>).__SPIKE_PROBE__ = payload;

  try {
    model.set('result', json);
    model.save_changes();
  } catch {
    // No kernel round trip available; the DOM copy is enough for the driver.
  }
}

export default { render };
