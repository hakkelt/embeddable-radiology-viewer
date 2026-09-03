import { probeEnvironment } from '../../src/lib/envProbe';
import { runSpike } from '../../src/lib/report';

runSpike(
  'anywidget-bundle',
  'Does the ESM bundle load under anywidget in JupyterLab and VS Code notebooks? import.meta, workers, WASM paths.',
  async () => {
    const out = document.getElementById('out') as HTMLDivElement;
    const probe = await probeEnvironment(out);

    const notes: string[] = [];
    notes.push(
      'This page is the plain-browser baseline for the same probe module the notebook runs. ' +
        'A capability that fails here is broken everywhere; one that passes here and fails in ' +
        'a notebook is a host restriction. The notebook half lives in spikes/anywidget-bundle/notebook.'
    );
    if (probe.moduleWorkerFromUrl !== 'ok') {
      notes.push(`new Worker(new URL(...), {type:'module'}) failed: ${probe.moduleWorkerFromUrl}`);
    }
    if (probe.cornerstoneRenders !== 'ok') {
      notes.push(`cornerstone did not render: ${probe.cornerstoneRenders}`);
    }

    const ok =
      probe.wasmCompiles === 'ok' &&
      probe.workerFromBlob === 'ok' &&
      probe.cornerstoneRenders === 'ok';

    return {
      spike: 'anywidget-bundle',
      question: 'Does the bundle have what it needs from its host?',
      verdict: ok ? ('pass' as const) : ('partial' as const),
      facts: { host: 'plain browser (vite dev server)', probe },
      notes,
    };
  }
);
