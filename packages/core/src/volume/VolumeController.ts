import {
	cache as csCache,
	Enums,
	imageLoader,
	StreamingDynamicImageVolume,
	utilities,
	volumeLoader,
} from "@cornerstonejs/core";
import type {
	Point3 as CsPoint3,
	IImage,
	IImageVolume,
	Mat3,
	Metadata,
} from "@cornerstonejs/core/types";
import { cacheKey, Prefetcher, VolumeCache } from "../cache";
import {
	groupCount,
	groupIndexFromSelection,
	selectionFromGroupIndex,
} from "../model/group";
import {
	DEFAULT_DIRECTION,
	type Representation,
	type Selection,
	type VolumeMeta,
} from "../model/types";
import { ProjectionWorkerPool } from "../signal/ProjectionWorkerPool";
import type { VolumeSource } from "../source/VolumeSource";

const DEFAULT_REPR: Representation = "magnitude";

/** Derived per-slice data rarely exceeds a few MB per group; this is a soft ceiling, not a hard budget. */
const SLAB_CACHE_BYTES = 64 * 1024 * 1024;

/**
 * How far from the current group queued tier-2 work stays alive across a
 * selection change. Wide enough to cover the playback look-ahead window, so a
 * sweep does not cancel and re-issue its own prefetches every frame.
 */
const PREFETCH_KEEP_RADIUS = 8;

function buildMetadata(meta: VolumeMeta): Metadata {
	const range = meta.valueRanges.magnitude ??
		meta.valueRanges.real ?? { lower: 0, upper: 1600 };
	return {
		BitsAllocated: 16,
		BitsStored: 16,
		SamplesPerPixel: 1,
		HighBit: 15,
		PhotometricInterpretation: "MONOCHROME2",
		PixelRepresentation: 0,
		Modality: "OT",
		ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
		PixelSpacing: [meta.spacing[1], meta.spacing[0]],
		FrameOfReferenceUID: "volview_FOR",
		Columns: meta.dims[0],
		Rows: meta.dims[1],
		voiLut: [
			{
				windowWidth: range.upper - range.lower,
				windowCenter: (range.upper + range.lower) / 2,
			},
		],
		VOILUTFunction: "LINEAR",
	} as unknown as Metadata;
}

function dataTypeName(samples: ArrayBufferView): string {
	if (samples instanceof Uint8Array) return "Uint8Array";
	if (samples instanceof Int16Array) return "Int16Array";
	if (samples instanceof Uint16Array) return "Uint16Array";
	return "Float32Array";
}

let controllerSeq = 0;

/**
 * Bridges a `VolumeSource` to cornerstone3D. Two paths, chosen by whether the
 * volume has extra dimensions:
 *
 * - `extra: []` (the common, zero-config case): one static local volume via
 *   `volumeLoader.createLocalVolume`. A representation switch creates a
 *   second cached local volume under its own id (cheap: one CPU projection,
 *   no streaming machinery) rather than mutating cornerstone's cache in
 *   place — the caller re-sets it on the viewport.
 * - `extra.length > 0`: a single `StreamingDynamicImageVolume` whose
 *   `dimensionGroupNumber` (1-based) walks every extra-dim combination,
 *   flattened per model/group.ts. There is no
 *   `createLocalVolume` equivalent for 4D — the source must expose itself as
 *   a registered cornerstone image loader over synthetic per-slice imageIds.
 *   A representation switch rebuilds the dynamic volume (its imageId list is
 *   fixed at creation), same "new id, caller re-sets" contract as the static
 *   path — but only one dynamic volume is ever active: the previous
 *   representation's `StreamingDynamicImageVolume` is decached as soon as
 *   the new one lands, and the new one resumes the current axis position
 *   instead of resetting to group 0 (see `buildDynamicVolume`).
 *
 * CPU projection of complex samples goes through a shared `ProjectionWorkerPool`
 * (large volumes move off the main thread) and derived per-slice results are
 * kept in a `VolumeCache` keyed by (group, z, representation), so a group
 * cornerstone's own cache has evicted does not repeat the source read + CPU
 * projection. A `Prefetcher` warms the groups adjacent to the current
 * selection (tier 2) after every `setSelection`, cancelling whatever it
 * queued for the position just left.
 */
export class VolumeController {
	readonly meta: VolumeMeta;
	readonly isDynamic: boolean;
	readonly groupCount: number;
	private readonly source: VolumeSource;
	private readonly instanceId = `vv-${++controllerSeq}`;
	private readonly scheme = `vv-scheme-${this.instanceId}`;
	private registered = false;
	private currentRepr: Representation = DEFAULT_REPR;
	private currentGroup = 0;
	/** volumeId cache keyed by representation (and, for the dynamic path, doubling as the only volume). */
	private readonly volumeIds = new Map<Representation, string>();
	private dynamicVolume: IImageVolume | null = null;
	/** Static builds in progress, so asking twice for one representation loads it once. */
	private readonly pendingStatic = new Map<Representation, Promise<string>>();
	private destroyed = false;

	private readonly projectionPool = new ProjectionWorkerPool();
	private readonly slabCache = new VolumeCache<
		ArrayBufferView & { byteLength: number }
	>(SLAB_CACHE_BYTES);
	private readonly prefetcher = new Prefetcher();
	/**
	 * Slabs currently being fetched+projected, keyed the same way as `slabCache`.
	 * cornerstone's image loader (tier 1) and a tier-2 prefetch routinely ask for
	 * the same (group, z, repr) at once; without this both would issue the source
	 * read *and* run the CPU projection.
	 */
	private readonly inFlightSlabs = new Map<
		string,
		Promise<ArrayBufferView & { byteLength: number }>
	>();

	private constructor(source: VolumeSource, meta: VolumeMeta) {
		this.source = source;
		this.meta = meta;
		this.groupCount = groupCount(meta.extra);
		this.isDynamic = meta.extra.length > 0;
	}

	static async create(source: VolumeSource): Promise<VolumeController> {
		const meta = await source.getMeta();
		const controller = new VolumeController(source, meta);
		if (meta.extra.length === 0) {
			await controller.buildStaticVolume(controller.currentRepr);
		} else {
			controller.registerDynamicLoader();
			await controller.buildDynamicVolume(controller.currentRepr);
		}
		return controller;
	}

	/** The volumeId to hand to `viewport.setVolumes([{ volumeId }])` right now. */
	get activeVolumeId(): string {
		const id = this.volumeIds.get(this.currentRepr);
		if (!id) throw new Error("VolumeController used before create() resolved");
		return id;
	}

	get representation(): Representation {
		return this.currentRepr;
	}

	get selection(): Selection {
		return selectionFromGroupIndex(this.meta, this.currentGroup);
	}

	/** Bytes currently held in the slab cache — the budget risk 3 is about. */
	get slabCacheBytes(): number {
		return this.slabCache.byteLength;
	}

	/** Change the slab cache budget (evicting immediately if it is now over). */
	setSlabCacheBudget(maxBytes: number): void {
		this.slabCache.setMaxBytes(maxBytes);
	}

	get deliversComplex(): boolean {
		return this.source.deliversComplex;
	}

	/** The VOI range for whatever representation is active right now — see Block.setVolume for why this must be applied explicitly. */
	get voiRange(): { lower: number; upper: number } {
		return this.meta.valueRanges[this.currentRepr] ?? { lower: 0, upper: 1600 };
	}

	// ─── Shared: project (worker pool) + cache a group's z slab ────────────

	/** Projects `raw` if the source delivers complex samples, off the main thread above the pool's sync threshold. */
	private async projectIfNeeded(
		raw: Float32Array | Uint8Array | Int16Array | Uint16Array,
		repr: Representation,
	) {
		if (!this.source.deliversComplex) return raw;
		// `raw` may be a subarray view onto a source-owned buffer; the pool copies
		// before it transfers, so nothing here ever detaches it.
		return this.projectionPool.project(raw as Float32Array, repr);
	}

	/**
	 * Fetches + (if needed) projects one z slab of one group, through
	 * `slabCache` first. `opts.priority` and `opts.signal` are threaded to the
	 * source so an `HttpSource`/`KernelSource` can order the request by
	 * Prefetcher tier and abandon it when the selection moves on (tier 1 = the
	 * displayed slab, tier 2 = a prefetch).
	 */
	private async loadSlab(
		sel: Selection,
		z: number,
		repr: Representation,
		opts: { priority?: number; signal?: AbortSignal } = {},
	): Promise<ArrayBufferView & { byteLength: number }> {
		const key = cacheKey({ volumeId: this.scheme, sel, repr, level: z });
		const cached = this.slabCache.get(key);
		if (cached) return cached;
		const pending = this.inFlightSlabs.get(key);
		if (pending) return pending;
		const load = (async () => {
			const raw = (await this.source.getSlab({
				sel,
				z,
				// A source that projects server-side needs to be told which
				// representation; one that delivers complex ignores this and the
				// projection happens below.
				repr,
				priority: opts.priority,
				signal: opts.signal,
			})) as Float32Array | Uint8Array | Int16Array | Uint16Array;
			const scalarData = await this.projectIfNeeded(raw, repr);
			this.slabCache.set(key, scalarData);
			return scalarData;
		})();
		this.inFlightSlabs.set(key, load);
		try {
			return await load;
		} finally {
			this.inFlightSlabs.delete(key);
		}
	}

	// ─── Static (extra: []) path ────────────────────────────────────────────

	/**
	 * Fired when a coarse-first static volume has been replaced by its
	 * full-resolution build. The host re-points its viewport at the new id.
	 */
	onVolumeRefined: ((volumeId: string) => void) | null = null;

	/** The coarse pyramid level to paint first, or 0 for "go straight to full res". */
	private coarseLevel(): number {
		const n = this.source.pyramidLevels;
		return typeof n === "number" && n > 1 ? 1 : 0;
	}

	private makeStaticVolume(
		volumeId: string,
		scalarData: ArrayBufferView,
		level: number,
	): void {
		const step = 2 ** level;
		const dims = this.meta.dims.map((d) => Math.ceil(d / step));
		const spacing = this.meta.spacing.map((s) => s * step);
		const volume = volumeLoader.createLocalVolume(volumeId, {
			scalarData: scalarData as never,
			metadata: buildMetadata(this.meta),
			dimensions: dims as unknown as CsPoint3,
			spacing: spacing as unknown as CsPoint3,
			origin: (this.meta.origin ?? [0, 0, 0]) as unknown as CsPoint3,
			direction: (this.meta.direction ?? DEFAULT_DIRECTION) as unknown as Mat3,
		});
		// The pixels are already here, so no image ever "loads" and nothing marks
		// the streaming texture's frames dirty — the volume renders black until
		// something does. `invalidate()` marks every frame updated, which is what
		// the streaming path gets for free as slices arrive. Without this the
		// whole zero-config case (`extra: []`) shows an empty viewport.
		volume.invalidate();
	}

	private async buildStaticVolume(repr: Representation): Promise<string> {
		const cached = this.volumeIds.get(repr);
		if (cached) return cached;
		const pending = this.pendingStatic.get(repr);
		if (pending) return pending;
		const build = this.loadStaticVolume(repr).finally(() =>
			this.pendingStatic.delete(repr),
		);
		this.pendingStatic.set(repr, build);
		return build;
	}

	private async loadStaticVolume(repr: Representation): Promise<string> {
		const coarse = this.coarseLevel();
		const level0Id = `${this.instanceId}__static__${repr}`;

		if (coarse > 0) {
			// Progressive (spec §13): paint a decimated level immediately, then
			// fetch full resolution and swap the viewport onto it.
			const coarseId = `${level0Id}__L${coarse}`;
			const coarseRaw = (await this.source.getSlab({
				sel: {},
				repr,
				priority: 0,
				level: coarse,
			})) as Float32Array | Uint8Array | Int16Array | Uint16Array;
			const coarseSamples = await this.projectIfNeeded(coarseRaw, repr);
			// Nothing would ever free a volume created after teardown.
			if (this.destroyed) return coarseId;
			this.makeStaticVolume(coarseId, coarseSamples, coarse);
			this.volumeIds.set(repr, coarseId);
			void this.refineStaticVolume(repr, level0Id);
			return coarseId;
		}

		// The one volume the viewer is about to display: tier 1.
		const raw = (await this.source.getSlab({ sel: {}, repr, priority: 0 })) as
			| Float32Array
			| Uint8Array
			| Int16Array
			| Uint16Array;
		const samples = await this.projectIfNeeded(raw, repr);
		if (this.destroyed) return level0Id;
		this.makeStaticVolume(level0Id, samples, 0);
		this.volumeIds.set(repr, level0Id);
		return level0Id;
	}

	private async refineStaticVolume(
		repr: Representation,
		level0Id: string,
	): Promise<void> {
		try {
			const raw = (await this.source.getSlab({
				sel: {},
				repr,
				priority: 1,
				level: 0,
			})) as Float32Array | Uint8Array | Int16Array | Uint16Array;
			// A representation switch (or teardown) may have moved on while the
			// full-resolution slab was in flight.
			if (this.destroyed || this.currentRepr !== repr) return;
			const samples = await this.projectIfNeeded(raw, repr);
			if (this.destroyed || this.currentRepr !== repr) return;
			this.makeStaticVolume(level0Id, samples, 0);
			this.volumeIds.set(repr, level0Id);
			this.onVolumeRefined?.(level0Id);
		} catch {
			// The coarse level stays on screen; a failed refine is not fatal.
		}
	}

	// ─── Dynamic (extra.length > 0) path ────────────────────────────────────

	private imageId(group: number, z: number, repr: Representation): string {
		return `${this.scheme}:g${group}/s${z}/r${repr}`;
	}

	private parseImageId(imageId: string): {
		group: number;
		z: number;
		repr: Representation;
	} {
		const m = /^.+:g(\d+)\/s(\d+)\/r(\w+)$/.exec(imageId);
		if (!m) throw new Error(`Unparseable volview imageId: ${imageId}`);
		return {
			group: Number(m[1]),
			z: Number(m[2]),
			repr: m[3] as Representation,
		};
	}

	private registerDynamicLoader(): void {
		if (this.registered) return;
		this.registered = true;

		imageLoader.registerImageLoader(this.scheme, ((imageId: string) => {
			const { group, z, repr } = this.parseImageId(imageId);
			const promise = (async (): Promise<IImage> => {
				const sel = selectionFromGroupIndex(this.meta, group);
				// cornerstone asks its loader for the group it is displaying: tier 1.
				const scalarData = await this.loadSlab(sel, z, repr, { priority: 0 });
				const [x, y] = this.meta.dims;
				const voxelManager = utilities.VoxelManager.createImageVoxelManager({
					width: x,
					height: y,
					numberOfComponents: 1,
					scalarData: scalarData as never,
					id: imageId,
				});
				const range = this.meta.valueRanges[repr] ?? { lower: 0, upper: 1600 };
				return {
					imageId,
					intercept: this.meta.intercept ?? 0,
					slope: this.meta.slope ?? 1,
					windowCenter: (range.upper + range.lower) / 2,
					windowWidth: range.upper - range.lower,
					color: false,
					numberOfComponents: 1,
					dataType: dataTypeName(scalarData),
					minPixelValue: range.lower,
					maxPixelValue: range.upper,
					rows: y,
					columns: x,
					height: y,
					width: x,
					columnPixelSpacing: this.meta.spacing[0],
					rowPixelSpacing: this.meta.spacing[1],
					FrameOfReferenceUID: "volview_FOR",
					invert: false,
					getPixelData: () => voxelManager.getScalarData(),
					voxelManager,
					sizeInBytes: scalarData.byteLength,
					imageQualityStatus: Enums.ImageQualityStatus.FULL_RESOLUTION,
				} as unknown as IImage;
			})();

			return {
				promise,
				cancelFn: () => undefined,
				decache: () => undefined,
			};
		}) as never);

		volumeLoader.registerVolumeLoader(this.scheme, ((
			volumeId: string,
			options: { imageIdGroups: string[][] },
		) => {
			const { imageIdGroups } = options;
			const flat = imageIdGroups.flat();
			// Resume the axis position already in effect (e.g. after a
			// representation switch) rather than always starting a freshly built
			// volume at group 1 — see buildDynamicVolume's doc comment.
			const voxelManager =
				utilities.VoxelManager.createScalarDynamicVolumeVoxelManager({
					dimensions: this.meta.dims as unknown as CsPoint3,
					imageIdGroups,
					dimensionGroupNumber: this.currentGroup + 1,
					numberOfComponents: 1,
				});
			const [x, y, z] = this.meta.dims;
			const volume = new StreamingDynamicImageVolume(
				{
					volumeId,
					metadata: buildMetadata(this.meta),
					dimensions: this.meta.dims as unknown as CsPoint3,
					spacing: this.meta.spacing as unknown as CsPoint3,
					origin: (this.meta.origin ?? [0, 0, 0]) as unknown as CsPoint3,
					direction: (this.meta.direction ??
						DEFAULT_DIRECTION) as unknown as Mat3,
					sizeInBytes: x * y * z * 4,
					imageIds: flat,
					imageIdGroups,
					splittingTag: "VolviewExtraDims",
					voxelManager,
					numberOfComponents: 1,
					dataType: "Float32Array",
				} as never,
				{
					imageIds: flat,
					loadStatus: {
						loaded: false,
						loading: false,
						cancelled: false,
						cachedFrames: [],
						callbacks: [],
					},
				} as never,
			);
			return {
				promise: Promise.resolve(volume),
				decache: () => volume.destroy?.(),
				cancel: () =>
					(
						volume as unknown as { cancelLoading?: () => void }
					).cancelLoading?.(),
			};
		}) as never);
	}

	private async buildDynamicVolume(repr: Representation): Promise<string> {
		// cornerstone's volumeLoader dispatches by the scheme prefix (before the
		// first ':') of the volumeId — without it, createAndCacheVolume silently
		// falls through to the default streaming loader instead of the one
		// registered above, and that loader rejects for want of imageIds.
		const volumeId = `${this.scheme}:${this.instanceId}__dyn__${repr}`;
		const [, , z] = this.meta.dims;
		const imageIdGroups = Array.from({ length: this.groupCount }, (_, g) =>
			Array.from({ length: z }, (_, zi) => this.imageId(g, zi, repr)),
		);
		const volume = await volumeLoader.createAndCacheVolume(volumeId, {
			imageIdGroups,
		} as never);

		// Only one dynamic volume is ever displayed at a time. Decache every
		// previously built representation's StreamingDynamicImageVolume before
		// adopting the new one — otherwise toggling Signal repeatedly
		// accumulates one full streaming volume per representation ever
		// viewed, none of them ever freed until final teardown.
		for (const [oldRepr, oldId] of this.volumeIds) {
			if (oldId === volumeId) continue;
			try {
				csCache.removeVolumeLoadObject(oldId);
			} catch {
				// already gone
			}
			this.volumeIds.delete(oldRepr);
		}

		this.dynamicVolume = volume;
		this.volumeIds.set(repr, volumeId);
		// Belt-and-suspenders: the voxel manager above is already built with
		// the resumed group, but set it on the volume object too in case
		// cornerstone reads dimensionGroupNumber from the volume rather than
		// (or in addition to) the voxel manager.
		(
			volume as unknown as { dimensionGroupNumber: number }
		).dimensionGroupNumber = this.currentGroup + 1;
		(volume as unknown as { load: () => void }).load();
		return volumeId;
	}

	/**
	 * Advances `dimensionGroupNumber` in place — this
	 * issues zero new requests when the group is already resident. A volume with
	 * no extra dims has exactly one selection (`{}`), so this is a no-op there
	 * rather than an error: callers should not have to branch on `isDynamic`.
	 */
	setSelection(sel: Selection): void {
		if (!this.isDynamic) return;
		const group = groupIndexFromSelection(this.meta, sel);
		this.currentGroup = group;
		const volume = this.dynamicVolume as unknown as {
			dimensionGroupNumber: number;
		} | null;
		if (volume) volume.dimensionGroupNumber = group + 1; // 1-based

		// Tier 2: warm the neighbouring groups so the next step is instant.
		// Only work for groups the sweep has left well behind is abandoned:
		// cancelling *every* tier-2 job here would also kill the playback
		// look-ahead `prefetchSelections` queued for groups just ahead, which at
		// playback rates means those fetches are re-issued from scratch on every
		// frame and never complete. (Tier 1, if any existed, would be exempt
		// anyway — this controller never enqueues a tier-1 job itself:
		// cornerstone's own request pool fetches the group that just went active.)
		this.prefetcher.cancelAbandoned((id) => {
			const g = this.groupOfJobId(id);
			return g === null || Math.abs(g - group) > PREFETCH_KEEP_RADIUS;
		});
		for (const g of [group - 1, group + 1]) this.enqueueGroupPrefetch(g);
	}

	private groupJobId(group: number): string {
		return `${this.scheme}:g${group}`;
	}

	private groupOfJobId(id: string): number | null {
		if (!id.startsWith(`${this.scheme}:g`)) return null;
		const g = Number(id.slice(this.scheme.length + 2));
		return Number.isFinite(g) ? g : null;
	}

	/** Enqueue a tier-2 fetch of every z slab of `group`, unless it is out of range or already queued. */
	private enqueueGroupPrefetch(group: number): void {
		if (group < 0 || group >= this.groupCount) return;
		const id = this.groupJobId(group);
		if (this.prefetcher.hasPending(id)) return;
		const [, , z] = this.meta.dims;
		this.prefetcher.enqueue({
			id,
			tier: 2,
			run: async (signal) => {
				const sel = selectionFromGroupIndex(this.meta, group);
				for (let zi = 0; zi < z; zi++) {
					if (signal.aborted) return;
					await this.loadSlab(sel, zi, this.currentRepr, {
						priority: 2,
						signal,
					});
				}
			},
		});
	}

	/**
	 * Warm the groups named by `sels` at tier 2 — the playback look-ahead path.
	 * The {@link AnimationDriver} hands the axis track the next N positions in
	 * the sweep direction on every frame; this maps each to its flattened group
	 * and enqueues a slab fetch. Positions already resident cost nothing (the
	 * slab cache short-circuits); a job for a group already queued is deduped by
	 * id inside the {@link Prefetcher}.
	 */
	prefetchSelections(sels: Selection[]): void {
		if (!this.isDynamic) return;
		for (const sel of sels) {
			const g = groupIndexFromSelection(this.meta, sel);
			if (g !== this.currentGroup) this.enqueueGroupPrefetch(g);
		}
	}

	/** True once every z slab of the group `sel` resolves to is in the slab cache. */
	isSelectionResident(sel: Selection): boolean {
		if (!this.isDynamic) return true;
		const [, , z] = this.meta.dims;
		const g = groupIndexFromSelection(this.meta, sel);
		const groupSel = selectionFromGroupIndex(this.meta, g);
		// Built once rather than per z: this runs several times per playback
		// frame, and `cacheKey` sorts the selection's keys on every call. `has`
		// rather than `get` so a residency probe does not reorder the LRU.
		const prefix = cacheKey({
			volumeId: this.scheme,
			sel: groupSel,
			repr: this.currentRepr,
			level: 0,
		}).slice(0, -1);
		for (let zi = 0; zi < z; zi++) {
			if (!this.slabCache.has(prefix + zi)) return false;
		}
		return true;
	}

	/** Rebuilds under a new id; caller must re-set the returned id on every viewport showing this volume. */
	async setRepresentation(repr: Representation): Promise<string> {
		if (!this.source.deliversComplex) {
			this.currentRepr = repr;
			return this.activeVolumeIdFallback();
		}
		this.currentRepr = repr;
		return this.isDynamic
			? this.buildDynamicVolume(repr)
			: this.buildStaticVolume(repr);
	}

	private activeVolumeIdFallback(): string {
		const existing = this.volumeIds.values().next();
		if (!existing.done) return existing.value;
		throw new Error("No volume built yet");
	}

	destroy(): void {
		this.destroyed = true;
		this.prefetcher.destroy();
		this.projectionPool.destroy();
		this.slabCache.clear();
		for (const id of this.volumeIds.values()) {
			try {
				csCache.removeVolumeLoadObject(id);
			} catch {
				// already gone
			}
		}
		this.dynamicVolume = null;
		this.volumeIds.clear();
	}
}
