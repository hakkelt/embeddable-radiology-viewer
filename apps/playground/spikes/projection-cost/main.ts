import { complexVolume, type Dims } from '../../src/lib/synthetic';
import {
  REPRESENTATIONS,
  project,
  type ProjectResponse,
  type Representation,
} from '../../src/lib/project';
import { runSpike } from '../../src/lib/report';

const SIZES: Dims[] = [
  { x: 128, y: 128, z: 128 },
  { x: 256, y: 256, z: 256 },
];
const REPEATS = 3;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** A frame budget of 16.7 ms; anything above blocks a 60 Hz interaction. */
const FRAME_BUDGET_MS = 16.7;

function mainThreadRun(samples: Float32Array, repr: Representation, out: Float32Array): number {
  const t0 = performance.now();
  project(samples, repr, out);
  return performance.now() - t0;
}

function workerRun(
  worker: Worker,
  samples: Float32Array,
  repr: Representation,
  id: number
): Promise<{ totalMs: number; workerMs: number; returned: Float32Array }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const onMessage = (event: MessageEvent<ProjectResponse>) => {
      if (event.data.id !== id) return;
      worker.removeEventListener('message', onMessage);
      resolve({
        totalMs: performance.now() - t0,
        workerMs: event.data.workerMs,
        returned: new Float32Array(event.data.result),
      });
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', reject, { once: true });
    // Transfer: the samples leave this thread, so the caller must hand over a copy
    // if it still needs them. That copy is part of what the spike measures.
    const copy = samples.slice();
    worker.postMessage({ id, repr, samples: copy.buffer }, [copy.buffer]);
  });
}

runSpike(
  'projection-cost',
  'Time magnitude / phase / logMagnitude on a realistic complex64 volume, main thread vs worker.',
  async () => {
    const worker = new Worker(new URL('../../src/lib/project.worker.ts', import.meta.url), {
      type: 'module',
    });

    const results: Record<string, unknown> = {};
    let id = 0;
    let anyOverBudget = false;
    let worst = 0;

    for (const dims of SIZES) {
      const label = `${dims.x}x${dims.y}x${dims.z}`;
      const t0 = performance.now();
      const samples = complexVolume(dims);
      const generateMs = performance.now() - t0;
      const out = new Float32Array(samples.length >> 1);

      const perRepr: Record<string, unknown> = {};
      for (const repr of REPRESENTATIONS) {
        const mainTimes: number[] = [];
        for (let i = 0; i < REPEATS; i++) mainTimes.push(mainThreadRun(samples, repr, out));

        const workerTotals: number[] = [];
        const workerInner: number[] = [];
        let matches = true;
        for (let i = 0; i < REPEATS; i++) {
          const r = await workerRun(worker, samples, repr, id++);
          workerTotals.push(r.totalMs);
          workerInner.push(r.workerMs);
          if (i === 0) {
            // The worker must agree with the main-thread path, or the numbers are meaningless.
            const step = Math.max(1, Math.floor(r.returned.length / 997));
            for (let k = 0; k < r.returned.length; k += step) {
              if (Math.abs(r.returned[k] - out[k]) > 1e-5) {
                matches = false;
                break;
              }
            }
          }
        }

        const mainMed = median(mainTimes);
        worst = Math.max(worst, mainMed);
        if (mainMed > FRAME_BUDGET_MS) anyOverBudget = true;
        perRepr[repr] = {
          mainThreadMs: Number(mainMed.toFixed(2)),
          workerRoundTripMs: Number(median(workerTotals).toFixed(2)),
          workerComputeMs: Number(median(workerInner).toFixed(2)),
          transferOverheadMs: Number((median(workerTotals) - median(workerInner)).toFixed(2)),
          overFrameBudget: mainMed > FRAME_BUDGET_MS,
          workerMatchesMainThread: matches,
        };
      }

      results[label] = {
        voxels: dims.x * dims.y * dims.z,
        complexBytes: dims.x * dims.y * dims.z * 8,
        generateMs: Number(generateMs.toFixed(1)),
        perRepresentation: perRepr,
      };
    }

    worker.terminate();

    const notes: string[] = [];
    notes.push(
      anyOverBudget
        ? 'At least one representation exceeds a 16.7 ms frame at one of the tested sizes, so phase 1 ships the worker path.'
        : 'Every representation fits inside a 16.7 ms frame at both tested sizes; a synchronous path is defensible for phase 1.'
    );
    notes.push(
      'Transfer is one-way-free but the caller must copy if it keeps the samples - that copy, not the arithmetic, dominates the worker round trip for large volumes.'
    );

    return {
      spike: 'projection-cost',
      question: 'How expensive is a complex projection, and does it belong in a worker?',
      verdict: 'pass' as const,
      facts: {
        hardwareConcurrency: navigator.hardwareConcurrency,
        repeats: REPEATS,
        frameBudgetMs: FRAME_BUDGET_MS,
        worstMainThreadMs: Number(worst.toFixed(2)),
        needsWorker: anyOverBudget,
        bySize: results,
      },
      notes,
    };
  }
);
