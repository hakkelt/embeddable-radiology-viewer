import type { Representation } from "../model/types";
import { project } from "./SignalTransform";

/**
 * The worker body, inlined as a string rather than referenced with
 * `new URL('./worker.ts', import.meta.url)`. The `anywidget-bundle` spike
 * found that inside a notebook host `import.meta.url` is a `blob:` URL and
 * anything resolved relative to it — including a module worker — throws.
 * A worker built from `Blob`/data URLs has no such dependency, so this is
 * the one shape that works in every host (page, Angular, notebook).
 *
 * Keep this in lockstep with `project()` in ./SignalTransform.ts — it is a
 * deliberate duplication, not a shared import, because the worker cannot
 * resolve a sibling module either.
 */
const WORKER_SOURCE = `
self.onmessage = (event) => {
  const { id, repr, samples } = event.data;
  const t0 = performance.now();
  const src = new Float32Array(samples);
  const n = src.length >> 1;
  const dst = new Float32Array(n);
  switch (repr) {
    case 'real':
      for (let i = 0; i < n; i++) dst[i] = src[2 * i];
      break;
    case 'imaginary':
      for (let i = 0; i < n; i++) dst[i] = src[2 * i + 1];
      break;
    case 'magnitude':
      for (let i = 0; i < n; i++) {
        const re = src[2 * i], im = src[2 * i + 1];
        dst[i] = Math.sqrt(re * re + im * im);
      }
      break;
    case 'logMagnitude':
      for (let i = 0; i < n; i++) {
        const re = src[2 * i], im = src[2 * i + 1];
        dst[i] = Math.log1p(Math.sqrt(re * re + im * im));
      }
      break;
    case 'phase':
      for (let i = 0; i < n; i++) dst[i] = Math.atan2(src[2 * i + 1], src[2 * i]);
      break;
    default:
      throw new Error('Unknown representation: ' + repr);
  }
  const workerMs = performance.now() - t0;
  self.postMessage({ id, repr, result: dst.buffer, workerMs }, [dst.buffer]);
};
`;

interface ProjectResponse {
	id: number;
	repr: Representation;
	result: ArrayBuffer;
	workerMs: number;
}

/**
 * Below this many complex samples, project() on the main thread is cheaper
 * than the worker round trip (the projection-cost spike measured ~10ms
 * transfer overhead at 128^3, dominated by the copy the caller must make
 * when it cannot give up ownership of the samples).
 */
const SYNC_THRESHOLD_SAMPLES = 64 * 64 * 64;

/** Projects on a worker for large volumes, synchronously for small ones. Caches nothing itself. */
export class ProjectionWorkerPool {
	private worker: Worker | null = null;
	private workerUrl: string | null = null;
	private nextId = 0;
	private readonly pending = new Map<number, (result: Float32Array) => void>();

	private ensureWorker(): Worker {
		if (!this.worker) {
			const blob = new Blob([WORKER_SOURCE], {
				type: "application/javascript",
			});
			this.workerUrl = URL.createObjectURL(blob);
			this.worker = new Worker(this.workerUrl);
			this.worker.onmessage = (event: MessageEvent<ProjectResponse>) => {
				const resolve = this.pending.get(event.data.id);
				if (resolve) {
					this.pending.delete(event.data.id);
					resolve(new Float32Array(event.data.result));
				}
			};
		}
		return this.worker;
	}

	/**
	 * `samples` may be a *view* onto a larger backing buffer (e.g. one group's
	 * slice of a multi-group InlineSource buffer) — `.buffer` on a TypedArray
	 * ignores byteOffset/length and names the *entire* backing ArrayBuffer, so
	 * sending it as-is would leak neighbouring groups' data into the worker
	 * and, if transferred, detach a buffer the source still owns. The pool
	 * therefore always hands the worker a right-sized copy of its own — and,
	 * because that copy belongs to nobody else, always transfers it rather than
	 * paying for a second structured clone.
	 */
	async project(
		samples: Float32Array,
		repr: Representation,
	): Promise<Float32Array> {
		const voxelCount = samples.length >> 1;
		if (voxelCount < SYNC_THRESHOLD_SAMPLES) {
			return project(samples, repr);
		}
		const worker = this.ensureWorker();
		const id = this.nextId++;
		const copy = samples.slice();
		return new Promise<Float32Array>((resolve) => {
			this.pending.set(id, resolve);
			worker.postMessage({ id, repr, samples: copy.buffer }, [copy.buffer]);
		});
	}

	destroy(): void {
		this.worker?.terminate();
		this.worker = null;
		// The blob backing the worker is kept alive by its object URL until it is
		// revoked — one leaked blob per controller teardown otherwise.
		if (this.workerUrl) {
			URL.revokeObjectURL(this.workerUrl);
			this.workerUrl = null;
		}
		this.pending.clear();
	}
}
