/**
 * A motion track is a discrete, seekable sweep: `length` frames, `seek(i)`
 * applies frame `i`. Every animated thing in the viewer — time playback, a
 * swept echo axis, the comparison divider, a slice cine, a 3D orbit — is one
 * of these, so the {@link AnimationDriver} (live playback) and the recorder
 * (deterministic frame-by-frame export) share one mechanism.
 *
 * `seek` may be async: the dynamic-volume path returns a promise that settles
 * once the group's slices are resident. The recorder awaits it; the live
 * driver fires and forgets (a dropped frame under playback is acceptable, a
 * torn export frame is not).
 */

export type AnimationTrack =
	| { kind: "split" }
	| { kind: "slice"; range?: [number, number] }
	| { kind: "orbit" }
	| { kind: "axis"; name: string; range?: [number, number] };

export type LoopMode = "wrap" | "pingpong" | "once";

export interface MotionTrack {
	readonly kind: AnimationTrack["kind"];
	/** Number of discrete frames in one forward sweep. Always >= 1. */
	readonly length: number;
	seek(frame: number): void | Promise<void>;
	/**
	 * The positions this track will visit next, so a caller can warm them
	 * before they are needed (phase 3's Prefetcher cooperation). Optional —
	 * only the axis track, whose frames cost a texture upload, implements it.
	 */
	upcoming?(frame: number, count: number): void;
}

/** Wrap `n` into `[0, len)`. */
export function wrapFrame(n: number, len: number): number {
	if (len <= 0) return 0;
	return ((n % len) + len) % len;
}

/** Clamp `n` into `[0, size - 1]` (integer). */
function clampIdx(n: number, size: number): number {
	if (size <= 1) return 0;
	return Math.max(0, Math.min(size - 1, Math.round(n)));
}

// ─── Axis track — any extra dimension, `time` included ──────────────────────

export interface AxisTrackOptions {
	size: number;
	apply: (index: number) => void | Promise<void>;
	/** Given the next indices the sweep will hit, enqueue them for prefetch. */
	prefetch?: (indices: number[]) => void;
	/** Restrict the sweep to `[start, end]` (inclusive), clamped to `[0, size-1]`. */
	range?: [number, number];
}

export function axisTrack(name: string, o: AxisTrackOptions): MotionTrack {
	const maxIdx = Math.max(0, Math.floor(o.size) - 1);
	const start = o.range ? clampIdx(o.range[0], o.size) : 0;
	const end = o.range ? clampIdx(o.range[1], o.size) : maxIdx;
	const lo = Math.min(start, end);
	const hi = Math.max(start, end);
	const length = Math.max(1, hi - lo + 1);
	return {
		kind: "axis",
		length,
		seek: (f) => o.apply(lo + clampIdx(f, length)),
		upcoming: o.prefetch
			? (frame, count) => {
					const idx: number[] = [];
					for (let k = 1; k <= count; k++)
						idx.push(lo + wrapFrame(frame + k, length));
					o.prefetch?.(idx);
				}
			: undefined,
	};
}

// ─── Split track — the comparison divider sweep ─────────────────────────────

export interface SplitTrackOptions {
	/** Percent of the full width advanced per frame. Default 2. */
	stepPercent?: number;
	/** Sweep stops this far in from each edge. Default 5. */
	limitPercent?: number;
	apply: (percent: number) => void;
}

/**
 * A one-shot forward sweep is bounced into forward-then-back: `n` forward
 * frames followed by the `n - 2` interior frames in reverse (endpoints are
 * not repeated), so a recording of the divider reads as continuous back-and-
 * forth motion instead of snapping from the end back to the start on loop.
 */
export function pingpongTrack(inner: MotionTrack): MotionTrack {
	const n = inner.length;
	if (n <= 1) return inner;
	const length = n * 2 - 2;
	return {
		kind: inner.kind,
		length,
		seek: (f) => {
			const i = clampIdx(f, length);
			return inner.seek(i < n ? i : length - i);
		},
	};
}

export function splitTrack(o: SplitTrackOptions): MotionTrack {
	const step = o.stepPercent && o.stepPercent > 0 ? o.stepPercent : 2;
	const limit = Math.min(Math.max(o.limitPercent ?? 5, 0), 49);
	const lo = limit;
	const hi = 100 - limit;
	const span = Math.max(0, hi - lo);
	const length = Math.max(1, Math.floor(span / step) + 1);
	return pingpongTrack({
		kind: "split",
		length,
		seek: (f) => {
			const i = clampIdx(f, length);
			o.apply(Math.min(hi, lo + i * step));
		},
	});
}

// ─── Orbit track — 3D azimuth sweep (zero texture upload per the dual-3d spike) ─

export interface OrbitTrackOptions {
	/** Percent of a full turn per frame. Default 2 (7.2°). */
	stepPercent?: number;
	/** Absolute azimuth from the sweep start, in degrees. */
	apply: (degrees: number) => void;
}

export function orbitTrack(o: OrbitTrackOptions): MotionTrack {
	const pct = o.stepPercent && o.stepPercent > 0 ? o.stepPercent : 2;
	const stepDeg = (pct / 100) * 360;
	const length = Math.max(1, Math.round(360 / stepDeg));
	return {
		kind: "orbit",
		length,
		seek: (f) => o.apply(clampIdx(f, length) * stepDeg),
	};
}

// ─── Slice track — slice cine through one viewport ─────────────────────────

export interface SliceTrackOptions {
	count: number;
	apply: (index: number) => void | Promise<void>;
	/** Restrict the sweep to `[start, end]` (inclusive), clamped to `[0, count-1]`. */
	range?: [number, number];
}

export function sliceTrack(o: SliceTrackOptions): MotionTrack {
	const maxIdx = Math.max(0, Math.floor(o.count) - 1);
	const start = o.range ? clampIdx(o.range[0], o.count) : 0;
	const end = o.range ? clampIdx(o.range[1], o.count) : maxIdx;
	const lo = Math.min(start, end);
	const hi = Math.max(start, end);
	const length = Math.max(1, hi - lo + 1);
	return {
		kind: "slice",
		length,
		seek: (f) => o.apply(lo + clampIdx(f, length)),
	};
}
