import type { Representation, Selection, VolumeMeta } from "../model/types.js";

export interface GetSlabRequest {
	/** One entry per extra dim; `extra: []` volumes pass `{}`. */
	sel: Selection;
	/** A single z or an inclusive [start, end] range. Omit for the whole volume. */
	z?: number | [number, number];
	/** Ignored when the source's `deliversComplex` is true. */
	repr?: Representation;
	/** Resolution pyramid level: 0 is full resolution. */
	level?: number;
	/** Lower is sooner. See Prefetcher for the tier convention. */
	priority?: number;
	/** Cancel a prefetch the user has scrolled away from. */
	signal?: AbortSignal;
}

/**
 * Where volume data comes from. A source never enumerates a closed set of
 * extra-dim names — it reads them from its own VolumeMeta and answers
 * `getSlab` requests keyed by `Selection`.
 */
export interface VolumeSource {
	readonly kind: "inline" | "kernel" | "http";
	/**
	 * true: the source ships raw complex samples (2x payload, free
	 * representation switching, survives export). false: the source accepts
	 * `repr` and returns the projection already applied.
	 */
	readonly deliversComplex: boolean;
	/**
	 * Number of resolution pyramid levels the source can serve (level 0 is full
	 * resolution, level L is decimated by `2**L`). Absent or `<= 1` means no
	 * pyramid: the viewer always asks for full resolution. When set, the static
	 * path paints a coarse level first, then refines.
	 */
	readonly pyramidLevels?: number;

	getMeta(): Promise<VolumeMeta>;

	/** One 3D volume, or one slab of it, at a point in the extra-dimension space. */
	getSlab(req: GetSlabRequest): Promise<ArrayBufferView>;
}
