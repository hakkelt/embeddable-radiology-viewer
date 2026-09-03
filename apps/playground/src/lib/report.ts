export type Verdict = 'pass' | 'fail' | 'partial';

export interface SpikeResult {
  spike: string;
  question: string;
  verdict: Verdict;
  facts: Record<string, unknown>;
  notes: string[];
  error?: string;
}

declare global {
  interface Window {
    __SPIKE_RESULT__?: SpikeResult;
  }
}

/** Publish the verdict for the headless runner and render it on the page. */
export function report(result: SpikeResult): void {
  window.__SPIKE_RESULT__ = result;
  const pre = document.createElement('pre');
  pre.id = 'spike-result';
  pre.style.cssText =
    'position:fixed;right:0;top:0;max-width:38rem;max-height:100vh;overflow:auto;' +
    'background:#111;color:#ddd;font:12px ui-monospace,monospace;padding:.8rem;margin:0;z-index:99';
  pre.textContent = JSON.stringify(result, null, 2);
  document.body.appendChild(pre);
}

export function fail(spike: string, question: string, err: unknown): void {
  report({
    spike,
    question,
    verdict: 'fail',
    facts: {},
    notes: [],
    error: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err),
  });
}

/** Run a spike body, reporting an uncaught throw as a failed verdict rather than a blank page. */
export function runSpike(spike: string, question: string, body: () => Promise<SpikeResult>): void {
  body().then(report, (err) => fail(spike, question, err));
}

export const nextFrame = (): Promise<number> => new Promise(requestAnimationFrame);

export async function settle(frames = 3): Promise<void> {
  for (let i = 0; i < frames; i++) await nextFrame();
}
