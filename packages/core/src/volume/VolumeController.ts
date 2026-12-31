import { cacheKey, Prefetcher, VolumeCache } from "../cache/index.js";
import {
	groupCount,
	groupIndexFromSelection,
	selectionFromGroupIndex,
} from "../model/group.js";
import {
	type Colormap,
	isComplexDtype,
	type Representation,
	type Selection,
	type ShownVolume,
	type VolumeMeta,
} from "../model/types.js";
import {
	createStaticVolume,
	type DynamicVolume,
	DynamicVolumeLoader,
	removeVolume,
	type Samples,
} from "../render/volumes.js";
import { ProjectionWorkerPool } from "../signal/ProjectionWorkerPool.js";
import { rescale } from "../signal/SignalTransform.js";
import type { GetSlabRequest, VolumeSource } from "../source/VolumeSource.js";

const DEFAULT_REPR: Representation = "magnitude";

/** Derived per-slice data rarely exceeds a few MB per group; this is a soft ceiling, not a hard budget. */
const SLAB_CACHE_BYTES = 64 * 1024 * 1024;

/**
 * How far from the current group queued tier-2 work stays alive across a
 * selection change. Wide enough to cover the playback look-ahead window, so a
 * sweep does not cancel and re-issue its own prefetches every frame.
 */
const PREFETCH_KEEP_RADIUS = 8;

let controllerSeq = 0;

/**
 * Bridges a `VolumeSource` to the renderer. Two paths, chosen by whether the
 * volume has extra dimensions:
 *
 * - `extra: []` (the common, zero-config case): one static volume. A
 *   representation switch creates a second one under its own id (cheap: one CPU
 *   projection, no streaming machinery) and the caller re-sets it on the
 *   viewport.
 * - `extra.length > 0`: a single dynamic volume that walks every extra-dim
 *   combination (see `DynamicVolumeLoader`). A representation switch rebuilds
 *   it, same "new id, caller re-sets" contract as the static path — but only
 *   one is ever alive: the previous one is removed as soon as the new one
 *   lands, and the new one resumes the current axis position.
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
	private readonly instanceId = `kvader-${++controllerSeq}`;
	private readonly scheme = `kvader-scheme-${this.instanceId}`;
	private currentRepr: Representation = DEFAULT_REPR;
	private currentGroup = 0;
	/** volumeId cache keyed by representation (and, for the dynamic path, doubling as the only volume). */
	private readonly volumeIds = new Map<Representation, string>();
	private dynamicLoader: DynamicVolumeLoader | null = null;
	private dynamicVolume: DynamicVolume | null = null;
	/** Static builds in progress, so asking twice for one representation loads it once. */
	private readonly pendingStatic = new Map<Representation, Promise<string>>();
	private destroyed = false;

	private readonly projectionPool = new ProjectionWorkerPool();
	private readonly slabCache = new VolumeCache<Samples>(SLAB_CACHE_BYTES);
	private readonly prefetcher = new Prefetcher();
	/**
	 * Slabs currently being fetched+projected, keyed the same way as `slabCache`.
	 * cornerstone's image loader (tier 1) and a tier-2 prefetch routinely ask for
	 * the same (group, z, repr) at once; without this both would issue the source
	 * read *and* run the CPU projection.
	 */
	private readonly inFlightSlabs = new Map<string, Promise<Samples>>();

	private constructor(source: VolumeSource, meta: VolumeMeta) {
		this.source = source;
		this.meta = meta;
		this.groupCount = groupCount(meta.extra);
		this.isDynamic = meta.extra.length > 0;
	}

	/** `view` starts on another representation or position than the default one. */
	static async create(
		source: VolumeSource,
		view: { representation?: Representation; selection?: Selection } = {},
	): Promise<VolumeController> {
		const meta = await source.getMeta();
		const controller = new VolumeController(source, meta);
		controller.currentRepr = view.representation ?? DEFAULT_REPR;
		if (view.selection)
			controller.currentGroup = groupIndexFromSelection(meta, view.selection);
		if (meta.extra.length === 0) {
			await controller.buildStaticVolume(controller.currentRepr);
		} else {
			controller.dynamicLoader = new DynamicVolumeLoader(
				controller.scheme,
				meta,
				controller.groupCount,
				// Only the group on display is asked for this way: tier 1.
				(group, z, repr) =>
					controller.loadSlab(selectionFromGroupIndex(meta, group), z, repr, {
						priority: 0,
					}),
			);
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

	/** What to hand to `Block.setVolume` for the current representation. */
	get shown(): ShownVolume {
		return {
			volumeId: this.activeVolumeId,
			voiRange: this.voiRange,
			colormap: this.colormap,
			oriented: this.meta.direction !== undefined,
		};
	}

	private get colormap(): Colormap {
		return this.currentRepr === "phase" && isComplexDtype(this.meta.dtype)
			? "cyclic"
			: "gray";
	}

	// ─── Shared: project (worker pool) + cache a group's z slab ────────────

	/**
	 * Ask the source for samples and turn them into what is displayed. Complex
	 * samples are projected (real ones get their slope and intercept), off the main thread above the pool's sync threshold.
	 */
	private async fetchSamples(
		req: GetSlabRequest & { repr: Representation },
	): Promise<Samples> {
		const raw = (await this.source.getSlab(req)) as Samples;
		if (!isComplexDtype(this.meta.dtype))
			return rescale(raw, this.meta.slope, this.meta.intercept);
		if (!this.source.deliversComplex) return raw; // projected by the source
		// `raw` may be a subarray view onto a source-owned buffer; the pool copies
		// before it transfers, so nothing here ever detaches it.
		return this.projectionPool.project(raw as Float32Array, req.repr);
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
	): Promise<Samples> {
		const key = cacheKey({ volumeId: this.scheme, sel, repr, level: z });
		const cached = this.slabCache.get(key);
		if (cached) return cached;
		const pending = this.inFlightSlabs.get(key);
		if (pending) return pending;
		const load = (async () => {
			const scalarData = await this.fetchSamples({
				sel,
				z,
				repr,
				priority: opts.priority,
				signal: opts.signal,
			});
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
	onVolumeRefined: (() => void) | null = null;

	/** The coarse pyramid level to paint first, or 0 for "go straight to full res". */
	private coarseLevel(): number {
		const n = this.source.pyramidLevels;
		return typeof n === "number" && n > 1 ? 1 : 0;
	}

	private async buildStaticVolume(repr: Representation): Promise<string> {
		const cached = this.volumeIds.get(repr);
		if (cached) {
			// Still the coarse one: its refinement is running, or failed.
			const level0Id = this.staticVolumeId(repr);
			if (cached !== level0Id) void this.refineStaticVolume(repr, level0Id);
			return cached;
		}
		const pending = this.pendingStatic.get(repr);
		if (pending) return pending;
		const build = this.loadStaticVolume(repr).finally(() =>
			this.pendingStatic.delete(repr),
		);
		this.pendingStatic.set(repr, build);
		return build;
	}

	private staticVolumeId(repr: Representation): string {
		return `${this.instanceId}__static__${repr}`;
	}

	private async loadStaticVolume(repr: Representation): Promise<string> {
		const coarse = this.coarseLevel();
		const level0Id = this.staticVolumeId(repr);

		if (coarse > 0) {
			// Progressive: paint a decimated level immediately, then
			// fetch full resolution and swap the viewport onto it.
			const coarseId = `${level0Id}__L${coarse}`;
			const samples = await this.fetchSamples({
				sel: {},
				repr,
				priority: 0,
				level: coarse,
			});
			// Nothing would ever free a volume created after teardown.
			if (this.destroyed) return coarseId;
			createStaticVolume(coarseId, this.meta, samples, coarse);
			this.volumeIds.set(repr, coarseId);
			void this.refineStaticVolume(repr, level0Id);
			return coarseId;
		}

		// The one volume the viewer is about to display: tier 1.
		const samples = await this.fetchSamples({ sel: {}, repr, priority: 0 });
		if (this.destroyed) return level0Id;
		createStaticVolume(level0Id, this.meta, samples, 0);
		this.volumeIds.set(repr, level0Id);
		return level0Id;
	}

	/** Coarse volumes that were replaced. Freed on teardown: they may still be on screen. */
	private readonly staleIds: string[] = [];
	private readonly refining = new Set<Representation>();

	private async refineStaticVolume(
		repr: Representation,
		level0Id: string,
	): Promise<void> {
		if (this.refining.has(repr)) return;
		this.refining.add(repr);
		try {
			const samples = await this.fetchSamples({
				sel: {},
				repr,
				priority: 1,
				level: 0,
			});
			if (this.destroyed) return;
			const coarseId = this.volumeIds.get(repr);
			createStaticVolume(level0Id, this.meta, samples, 0);
			this.volumeIds.set(repr, level0Id);
			if (this.currentRepr === repr) this.onVolumeRefined?.();
			if (coarseId) this.staleIds.push(coarseId);
		} catch {
			// The coarse level stays on screen; a failed refine is not fatal.
		} finally {
			this.refining.delete(repr);
		}
	}

	// ─── Dynamic (extra.length > 0) path ────────────────────────────────────

	private async buildDynamicVolume(repr: Representation): Promise<string> {
		if (!this.dynamicLoader) throw new Error("not a dynamic volume");
		const volume = await this.dynamicLoader.build(repr, this.currentGroup);
		// Only one dynamic volume is ever displayed at a time. Free the previous
		// representation's, or toggling Signal would accumulate one full streaming
		// volume per representation ever viewed.
		for (const [oldRepr, oldId] of this.volumeIds) {
			if (oldId === volume.volumeId) continue;
			removeVolume(oldId);
			this.volumeIds.delete(oldRepr);
		}
		this.dynamicVolume = volume;
		this.volumeIds.set(repr, volume.volumeId);
		return volume.volumeId;
	}

	/**
	 * Moves the dynamic volume to another group in place — this
	 * issues zero new requests when the group is already resident. A volume with
	 * no extra dims has exactly one selection (`{}`), so this is a no-op there
	 * rather than an error: callers should not have to branch on `isDynamic`.
	 */
	setSelection(sel: Selection): void {
		if (!this.isDynamic) return;
		const group = groupIndexFromSelection(this.meta, sel);
		this.currentGroup = group;
		this.dynamicVolume?.setGroup(group);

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
		this.currentRepr = repr;
		// Real data has one representation, whatever it is called.
		if (!isComplexDtype(this.meta.dtype)) return this.activeVolumeIdFallback();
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
		for (const id of [...this.volumeIds.values(), ...this.staleIds])
			removeVolume(id);
		this.dynamicVolume = null;
		this.volumeIds.clear();
	}
}
