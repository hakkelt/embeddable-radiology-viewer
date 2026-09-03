import type { VolumeViewerElement } from "@volview/ui";
import { installGlProbe, readGlStats, resetGlStats } from "./glProbe";

/**
 * The one contract every example page exposes to the e2e suite. Before this
 * existed each page invented its own `__PHASEn_READY__` global and the specs
 * reached into private fields ad hoc, which does not survive a dozen more
 * pages. Tests address `window.__volview` and nothing else.
 *
 * Dev/example code only — nothing here ships in `@volview/ui`.
 */
export interface RequestLogEntry {
	id: string;
	tier: number;
	aborted: boolean;
	/** ms since the harness was installed. */
	t: number;
}

export interface VolViewProbes {
	/** WebGL texture uploads since the last reset — device independent. */
	textureUploads(): number;
	/** Bytes held in the slab caches of every viewer on the page. */
	cacheBytes(): number;
	/** Requests an instrumented source has reported, in issue order. */
	requestLog(): RequestLogEntry[];
	/** rAF ticks since the last reset — "is the main thread still alive?". */
	frameCount(): number;
	reset(): void;
}

export interface VolViewHarness {
	ready: Promise<void>;
	viewers: VolumeViewerElement[];
	probes: VolViewProbes;
	/** Set by a page when `ready` rejects, so a spec can fail with the cause. */
	error?: string;
}

declare global {
	interface Window {
		__volview?: VolViewHarness;
	}
}

const t0 = performance.now();
let requests: RequestLogEntry[] = [];
let frames = 0;
let rafHandle = 0;

function tick(): void {
	frames++;
	rafHandle = requestAnimationFrame(tick);
}

/**
 * Report a transport request. An instrumented `VolumeSource` in a spec fixture
 * calls this; the inline sources used by most example pages issue none, and an
 * empty log is the correct answer for them.
 */
export function recordRequest(id: string, tier: number, aborted = false): void {
	requests.push({ id, tier, aborted, t: performance.now() - t0 });
}

export function markRequestAborted(id: string): void {
	for (const r of requests) if (r.id === id) r.aborted = true;
}

/**
 * Install the harness. Call once per page, as early as possible: the GL probe
 * has to patch `WebGL2RenderingContext` before cornerstone creates its first
 * context, or the upload counts start mid-stream.
 *
 * `legacyFlag` keeps the pre-harness `__PHASEn_READY__` globals alive for the
 * specs that still poll them; drop the argument once those are converted.
 */
export function installHarness(opts: {
	ready: Promise<unknown>;
	viewers: VolumeViewerElement[] | (() => VolumeViewerElement[]);
	legacyFlag?: string;
}): VolViewHarness {
	installGlProbe();
	if (!rafHandle) rafHandle = requestAnimationFrame(tick);

	const viewers = () =>
		typeof opts.viewers === "function" ? opts.viewers() : opts.viewers;

	const harness: VolViewHarness = {
		ready: opts.ready.then(
			() => {
				if (opts.legacyFlag)
					(window as unknown as Record<string, unknown>)[opts.legacyFlag] =
						true;
			},
			(err: unknown) => {
				harness.error = String(err);
				throw err;
			},
		),
		get viewers() {
			return viewers();
		},
		probes: {
			textureUploads() {
				const s = readGlStats();
				return s.texImage3D + s.texSubImage3D + s.texImage2D;
			},
			cacheBytes() {
				let total = 0;
				for (const v of viewers()) {
					total += v.currentController?.slabCacheBytes ?? 0;
					total += v.currentComparisonController?.slabCacheBytes ?? 0;
				}
				return total;
			},
			requestLog: () => [...requests],
			frameCount: () => frames,
			reset() {
				resetGlStats();
				requests = [];
				frames = 0;
			},
		},
	};

	window.__volview = harness;
	// Swallow the rejection on the stored promise: a page that reports its own
	// error must not also produce an unhandled rejection that fails the spec.
	harness.ready.catch(() => undefined);
	return harness;
}
