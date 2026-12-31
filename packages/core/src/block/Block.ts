import {
	CONSTANTS,
	Enums,
	type RenderingEngine,
	type Types,
} from "@cornerstonejs/core";
import { createRenderingEngine, ensureCornerstoneInitialized } from "../init";
import type { LinkPair } from "../link/LinkManager";
import { readVoiRange, writeVoiRange } from "../link/viewportIo";
import type {
	CustomLayout,
	LayoutConfig,
	LayoutPreset,
	Point3,
	ViewportType,
	VOIRange,
} from "../model/types";
import { ComparisonCell, clampDivider } from "./ComparisonCell";

const { ViewportType: CSViewportType, OrientationAxis } = Enums;

/** Hard ceiling of four cells per block: a volume has four distinct views. */
export const MAX_CELLS = 4;

/**
 * The vtk scalar-opacity transfer function, as much of it as the 3D controls
 * touch. Nodes are `[x, y, midpoint, sharpness]`.
 */
interface ScalarOpacityFunction {
	getSize(): number;
	getNodeValue(i: number, out: number[]): number;
	setNodeValue(i: number, value: number[]): void;
	removeAllPoints(): void;
	addPoint(x: number, y: number): void;
}

/** `[min, max]` of the node x positions — the domain the graph normalises over. */
function nodeXRange(nodes: number[][]): [number, number] {
	let lo = Number.POSITIVE_INFINITY;
	let hi = Number.NEGATIVE_INFINITY;
	for (const n of nodes) {
		if (n[0] < lo) lo = n[0];
		if (n[0] > hi) hi = n[0];
	}
	return [lo, hi];
}

export interface Cell {
	cellId: string;
	element: HTMLDivElement;
	viewportType: ViewportType;
	/** Cornerstone viewport id for the primary (always-created) viewport. */
	primaryViewportId: string;
	/**
	 * Id reserved for the comparison viewport up front, so enabling comparison
	 * is not a re-layout — but the cornerstone viewport itself is
	 * only created lazily, by `Block.enableComparison(cellId)`.
	 */
	comparisonViewportId: string;
	comparisonElement: HTMLDivElement | null;
}

function resolvePreset(preset: LayoutPreset): CustomLayout {
	switch (preset) {
		case "single":
			return { rows: [{ viewports: ["axial"] }] };
		case "mpr":
			return { rows: [{ viewports: ["axial", "coronal", "sagittal"] }] };
		case "mpr+3d":
			return { rows: [{ viewports: ["axial", "coronal", "sagittal", "3d"] }] };
		default:
			return { rows: [{ viewports: ["axial"] }] };
	}
}

function isPreset(layout: LayoutConfig): layout is LayoutPreset {
	return typeof layout === "string";
}

export function mapViewportType(vt: ViewportType): Enums.ViewportType {
	return vt === "3d" ? CSViewportType.VOLUME_3D : CSViewportType.ORTHOGRAPHIC;
}

export function mapOrientation(vt: ViewportType): Enums.OrientationAxis {
	switch (vt) {
		case "axial":
			return OrientationAxis.AXIAL;
		case "coronal":
			return OrientationAxis.CORONAL;
		case "sagittal":
			return OrientationAxis.SAGITTAL;
		default:
			return OrientationAxis.AXIAL;
	}
}

/** Rotate vector `v` about unit-ish `axis` by `rad` (Rodrigues' formula). */
function rotateAboutAxis(v: Point3, axis: Point3, rad: number): Point3 {
	const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
	const k: Point3 = [axis[0] / len, axis[1] / len, axis[2] / len];
	const cos = Math.cos(rad);
	const sin = Math.sin(rad);
	const dot = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
	const cross: Point3 = [
		k[1] * v[2] - k[2] * v[1],
		k[2] * v[0] - k[0] * v[2],
		k[0] * v[1] - k[1] * v[0],
	];
	return [
		v[0] * cos + cross[0] * sin + k[0] * dot * (1 - cos),
		v[1] * cos + cross[1] * sin + k[1] * dot * (1 - cos),
		v[2] * cos + cross[2] * sin + k[2] * dot * (1 - cos),
	];
}

let blockSeq = 0;

/**
 * One block per viewer: a DOM layout of up to four cells sharing one
 * cornerstone `RenderingEngine` (a per-instance engine — see init.ts,
 * so two blocks on one page never collide) and one
 * toolbar.
 */
export class Block {
	readonly blockId = `block-${++blockSeq}`;
	private renderingEngine: RenderingEngine | null = null;
	private cells: Cell[] = [];
	private gridElement: HTMLDivElement | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private container: HTMLElement | null = null;
	private background: Point3 = [0, 0, 0];
	private voiSyncListeners: Array<{
		el: HTMLElement;
		type: string;
		handler: EventListener;
	}> = [];
	private suppressVoiSync = false;
	private sliceListener: {
		el: HTMLElement;
		type: string;
		handler: EventListener;
	} | null = null;
	private lastSliceIndex = -1;
	/** Notified when the first orthographic viewport's slice index changes (scroll, tool, or programmatic). */
	onSliceIndexChange: ((index: number) => void) | null = null;

	// ─── Comparison ──────────────────────────────────────────────
	private comparisonCells: ComparisonCell[] = [];
	/** Per-cell divider position (percent from the left) — independent per viewport. */
	private dividerPositions = new Map<string, number>();
	/** Notified when a cell's divider position changes from user dragging (not the programmatic export sweep). */
	onDividerChange: ((cellId: string, pct: number) => void) | null = null;

	async attach(
		container: HTMLElement,
		layout: LayoutConfig,
		background: Point3 = [0, 0, 0],
	): Promise<Cell[]> {
		await ensureCornerstoneInitialized();
		this.container = container;
		this.background = background;
		this.renderingEngine = createRenderingEngine(this.blockId);
		return this.setLayout(layout, background);
	}

	setLayout(
		layout: LayoutConfig,
		background: Point3 = this.background,
	): Cell[] {
		if (!this.renderingEngine || !this.container) {
			throw new Error("Block.attach() must be called before setLayout()");
		}
		this.background = background;
		// The user's live window survives the rebuild; reading it after the
		// teardown would be too late.
		const liveVoi = this.getPrimaryVoi();
		if (this.attached.primary && liveVoi)
			this.attached.primary = {
				...this.attached.primary,
				voiRange: liveVoi,
			};
		this.destroyLayout();

		const resolved = isPreset(layout) ? resolvePreset(layout) : layout;
		const cellCount = resolved.rows.reduce(
			(n, row) => n + row.viewports.length,
			0,
		);
		if (cellCount > MAX_CELLS) {
			throw new Error(
				`Layout requests ${cellCount} cells; a Block holds at most ${MAX_CELLS}.`,
			);
		}

		const grid = document.createElement("div");
		grid.style.cssText =
			"display:flex;flex-direction:column;width:100%;height:100%;overflow:hidden;";
		this.gridElement = grid;

		let cellIndex = 0;
		const typeCounts = new Map<ViewportType, number>();
		const viewportInputs: Types.PublicViewportInput[] = [];

		for (const row of resolved.rows) {
			const rowEl = document.createElement("div");
			rowEl.style.cssText =
				"display:flex;flex-direction:row;flex:1;min-height:0;overflow:hidden;";

			for (const vpType of row.viewports) {
				const cellEl = document.createElement("div");
				cellEl.style.cssText =
					"flex:1;min-width:0;position:relative;overflow:hidden;";

				// Stable addressing for tests and host applications: `data-cell`
				// names the plane, `data-side` the comparison side. A layout that
				// repeats a plane suffixes the second occurrence (`axial-2`) so the
				// attribute stays unique within a block.
				const seen = typeCounts.get(vpType) ?? 0;
				typeCounts.set(vpType, seen + 1);
				const cellName = seen === 0 ? vpType : `${vpType}-${seen + 1}`;
				cellEl.dataset.cell = cellName;
				// A canvas has no text, so the plane is the cell's accessible name
				//. `axial-2` reads as "axial 2".
				cellEl.setAttribute("role", "img");
				cellEl.setAttribute("aria-label", cellName.replace("-", " "));

				const primaryEl = document.createElement("div");
				primaryEl.style.cssText = "width:100%;height:100%;";
				primaryEl.dataset.side = "a";
				primaryEl.oncontextmenu = (e) => e.preventDefault();
				cellEl.appendChild(primaryEl);
				rowEl.appendChild(cellEl);

				const cellId = `${this.blockId}_cell_${cellIndex}`;
				const primaryViewportId = `${cellId}_primary`;
				const comparisonViewportId = `${cellId}_comparison`;
				cellIndex++;

				this.cells.push({
					cellId,
					element: primaryEl,
					viewportType: vpType,
					primaryViewportId,
					comparisonViewportId,
					comparisonElement: null,
				});

				viewportInputs.push({
					viewportId: primaryViewportId,
					element: primaryEl,
					type: mapViewportType(vpType),
					defaultOptions: { orientation: mapOrientation(vpType), background },
				});
			}

			grid.appendChild(rowEl);
		}

		this.container.appendChild(grid);
		this.renderingEngine.setViewports(viewportInputs);

		this.resizeObserver = new ResizeObserver(() =>
			this.renderingEngine?.resize(),
		);
		this.resizeObserver.observe(this.container);

		this.setupVoiSync();
		this.setupSliceIndexTracking();

		return [...this.cells];
	}

	/**
	 * Live window/level sync across every primary viewport in the layout (MPR:
	 * a `WindowLevelTool` drag on axial should update coronal/sagittal too).
	 * This is distinct from {@link LinkManager}, which only couples a cell's
	 * primary and comparison side — this couples sibling cells of the *same*
	 * side. A `suppress` flag plus a closeness check keep it from bouncing.
	 */
	private setupVoiSync(): void {
		if (this.cells.length < 2) return;
		const engine = this.renderingEngine;
		if (!engine) return;
		for (const source of this.cells) {
			const handler = ((e: CustomEvent) => {
				if (this.suppressVoiSync) return;
				const range = e.detail?.range as VOIRange | undefined;
				if (!range) return;
				this.suppressVoiSync = true;
				try {
					for (const target of this.cells) {
						if (target.cellId === source.cellId) continue;
						writeVoiRange(
							engine.getViewport(target.primaryViewportId) as
								| Types.IVolumeViewport
								| undefined,
							range,
						);
					}
				} finally {
					this.suppressVoiSync = false;
				}
			}) as EventListener;
			source.element.addEventListener(Enums.Events.VOI_MODIFIED, handler);
			this.voiSyncListeners.push({
				el: source.element,
				type: Enums.Events.VOI_MODIFIED,
				handler,
			});
		}
	}

	/** Fire {@link onSliceIndexChange} whenever the first orthographic viewport's slice changes. */
	private setupSliceIndexTracking(): void {
		const id = this.orthoViewportIds[0];
		const engine = this.renderingEngine;
		if (!id || !engine) return;
		const cell = this.cells.find((c) => c.primaryViewportId === id);
		if (!cell) return;
		this.lastSliceIndex = -1;
		const handler = (() => {
			const index = this.getSliceIndex();
			if (index === this.lastSliceIndex) return;
			this.lastSliceIndex = index;
			this.onSliceIndexChange?.(index);
		}) as EventListener;
		cell.element.addEventListener(Enums.Events.CAMERA_MODIFIED, handler);
		this.sliceListener = {
			el: cell.element,
			type: Enums.Events.CAMERA_MODIFIED,
			handler,
		};
	}

	/** Set nearest-neighbour interpolation on every viewport actor — quantitative images should never have voxel values invented. */
	setNearestInterpolation(): void {
		if (!this.renderingEngine) return;
		const engine = this.renderingEngine;
		const setOne = (viewportId: string) => {
			const viewport = engine.getViewport(viewportId) as
				| Types.IVolumeViewport
				| undefined;
			const actor = viewport?.getDefaultActor?.()?.actor as
				| Types.VolumeActor
				| undefined;
			actor
				?.getProperty()
				.setInterpolationType(Enums.InterpolationType.NEAREST);
		};
		for (const cell of this.cells) {
			setOne(cell.primaryViewportId);
			if (this.comparisonEnabled) setOne(cell.comparisonViewportId);
		}
	}

	/**
	 * `voiRange`, when given, is set explicitly on every viewport after the
	 * volume is attached. cornerstone's own default-VOI inference does not
	 * reliably pick up the per-volume metadata this package writes (observed:
	 * a magnitude volume with values in [0, 1] initializing to the generic
	 * [0, 1024] default and rendering black) — exactly the "reset-window
	 * reads the wrong range" failure the data model's `valueRanges` exists to
	 * prevent (see model/types.ts). Never rely on inference for this.
	 */
	async setVolume(volumeId: string, voiRange?: VOIRange): Promise<void> {
		await this.attachVolume("primary", volumeId, voiRange);
	}

	/**
	 * Attaches `volumeId` to one side of every cell. Nearest-neighbour
	 * interpolation is re-applied here rather than left to the caller: it is an
	 * invariant of this viewer (see {@link setNearestInterpolation}), and a new
	 * actor resets it, so any path that forgot the follow-up call would silently
	 * start inventing voxel values.
	 */
	private async attachVolume(
		side: "primary" | "comparison",
		volumeId: string,
		voiRange?: VOIRange,
	): Promise<void> {
		const engine = this.renderingEngine;
		if (!engine) return;
		// Remembered so a layout change can put the same volumes back on the new
		// viewports itself — see {@link restoreVolumes}.
		this.attached[side] = { volumeId, voiRange };
		// Per-viewport uploads are independent; awaiting them in sequence
		// serializes up to four GPU attachments on every source/representation
		// /layout change.
		await Promise.all(
			this.cells.map(async (cell) => {
				const viewport = engine.getViewport(
					side === "primary" ? cell.primaryViewportId : cell.comparisonViewportId,
				);
				if (!viewport || !("setVolumes" in viewport)) return;
				await (viewport as Types.IVolumeViewport).setVolumes([{ volumeId }]);
				if (voiRange)
					(viewport as Types.IVolumeViewport).setProperties({ voiRange });
				if (cell.viewportType === "3d")
					this.initTransferFunction(viewport as Types.IVolumeViewport, voiRange);
				viewport.render();
			}),
		);
		this.applyOpacityScale();
		this.setNearestInterpolation();
	}

	/** What is attached to each side, for re-attachment after a layout rebuild. */
	private attached: Partial<
		Record<"primary" | "comparison", { volumeId: string; voiRange?: VOIRange }>
	> = {};

	/**
	 * Put the volumes back on the viewports after a layout change rebuilt them.
	 *
	 * A layout change destroys every cell, so the volume, its window and the
	 * comparison side all have to be re-established or the new panes come up
	 * empty. That is this object's own invariant, not something each caller
	 * should have to remember: `setLayout` captures the live window before the
	 * teardown, and this restores it. Callers still own what only they know —
	 * tool groups, and bringing the comparison split back up.
	 */
	async restoreVolumes(): Promise<void> {
		const primary = this.attached.primary;
		if (primary) await this.attachVolume("primary", primary.volumeId, primary.voiRange);
		const comparison = this.attached.comparison;
		if (comparison && this.comparisonEnabled)
			await this.attachVolume(
				"comparison",
				comparison.volumeId,
				comparison.voiRange,
			);
	}

	/** The live VOI (window/level) of the primary viewport — what the user set with the WindowLevel tool, not the metadata default. */
	getPrimaryVoi(): VOIRange | undefined {
		if (!this.renderingEngine) return undefined;
		const cell = this.cells[0];
		if (!cell) return undefined;
		return readVoiRange(
			this.renderingEngine.getViewport(cell.primaryViewportId) as
				| Types.IVolumeViewport
				| undefined,
		);
	}

	/** Apply a VOI to every primary viewport without re-attaching the volume (cheap; no GPU re-upload). */
	setPrimaryVoi(voiRange: VOIRange): void {
		if (!this.renderingEngine) return;
		for (const cell of this.cells) {
			const viewport = this.renderingEngine.getViewport(cell.primaryViewportId);
			if (viewport && "setProperties" in viewport) {
				(viewport as Types.IVolumeViewport).setProperties({ voiRange });
				viewport.render();
			}
		}
	}

	/**
	 * Reset every viewport's camera to its default framing — the Output group's
	 * "Reset view". VOI is *not* touched here: the caller owns the value range
	 * for the representation currently shown and re-applies it with
	 * {@link setPrimaryVoi}, which is the only way to avoid cornerstone's
	 * default-range inference (see {@link setVolume}).
	 */
	resetCameras(): void {
		if (!this.renderingEngine) return;
		const engine = this.renderingEngine;
		const reset = (viewportId: string) => {
			const vp = engine.getViewport(viewportId);
			vp?.resetCamera?.();
			vp?.render();
		};
		for (const cell of this.cells) {
			reset(cell.primaryViewportId);
			if (this.comparisonEnabled) reset(cell.comparisonViewportId);
		}
	}

	// ─── 3D transfer function ──────────────

	/** Every volume-rendering preset cornerstone ships, in menu order. */
	static volume3dPresetNames(): string[] {
		const presets = (CONSTANTS as { VIEWPORT_PRESETS?: { name: string }[] })
			.VIEWPORT_PRESETS;
		return (presets ?? []).map((p) => p.name);
	}

	private preset3d: string | null = null;
	private opacityScale3d = 1;
	/** Per-viewport opacity nodes as the preset defined them, before any scaling. */
	private opacityBaseline = new Map<string, number[][]>();
	/**
	 * Normalised opacity transfer *graph*: control points `[x, y]`
	 * with both axes in [0, 1], sorted by x. `null` means "use the preset's own
	 * opacity curve" (the one-handle scale still applies on top of either).
	 */
	private opacityCurve3d: [number, number][] | null = null;

	getVolume3dPreset(): string | null {
		return this.preset3d;
	}

	/**
	 * Apply a volume-rendering preset to every 3D viewport (primary and
	 * comparison alike, so a split shows one preset rather than two). The
	 * opacity scale is re-applied afterwards, since the preset overwrites the
	 * transfer function it multiplies.
	 */
	setVolume3dPreset(name: string): void {
		if (!this.renderingEngine) return;
		this.preset3d = name;
		for (const id of this.allVolume3dViewportIds()) {
			const vp = this.renderingEngine.getViewport(id) as
				| Types.IVolumeViewport
				| undefined;
			vp?.setProperties?.({ preset: name });
			this.opacityBaseline.delete(id);
		}
		this.applyOpacityScale();
	}

	/**
	 * A new actor starts fully opaque, which shows the background as a solid
	 * box. Put the chosen preset back on it, or without one fade in over the
	 * volume's own value range, which suits any modality.
	 */
	private initTransferFunction(
		viewport: Types.IVolumeViewport,
		range?: VOIRange,
	): void {
		this.opacityBaseline.delete(viewport.id);
		if (this.preset3d) {
			viewport.setProperties({ preset: this.preset3d });
			return;
		}
		const fn = this.scalarOpacity(viewport.id);
		if (!fn || !range || range.upper <= range.lower) return;
		const span = range.upper - range.lower;
		fn.removeAllPoints();
		fn.addPoint(range.lower, 0);
		fn.addPoint(range.lower + 0.1 * span, 0);
		fn.addPoint(range.lower + 0.5 * span, 0.3);
		fn.addPoint(range.upper, 0.8);
	}

	getVolume3dOpacityScale(): number {
		return this.opacityScale3d;
	}

	/**
	 * Scale the preset's opacity transfer function by a constant factor — the
	 * one-handle form of the opacity graph. Node positions are left alone, so
	 * the preset's shape survives and only its overall density changes.
	 */
	setVolume3dOpacityScale(scale: number): void {
		this.opacityScale3d = Math.max(0, Math.min(2, scale));
		this.applyOpacityScale();
	}

	getVolume3dOpacityCurve(): [number, number][] | null {
		return this.opacityCurve3d
			? this.opacityCurve3d.map(([x, y]) => [x, y] as [number, number])
			: null;
	}

	/**
	 * Replace the opacity transfer function's *shape* with a normalised graph.
	 * Points are clamped to [0, 1], sorted by x and deduplicated; `null` (or
	 * fewer than two points) restores the preset's own curve. The one-handle
	 * opacity scale still multiplies whatever is active.
	 */
	setVolume3dOpacityCurve(points: [number, number][] | null): void {
		if (!points || points.length < 2) {
			this.opacityCurve3d = null;
		} else {
			const clean = points
				.map(
					([x, y]) =>
						[Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))] as [
							number,
							number,
						],
				)
				.sort((a, b) => a[0] - b[0]);
			this.opacityCurve3d = clean;
		}
		this.applyOpacityScale();
	}

	/**
	 * The active preset's *actual* opacity shape, as a normalised `[x, y]`
	 * curve — sampled from the cached baseline nodes (populated the first time
	 * {@link applyOpacityScale} runs for the current preset). `null` before any
	 * viewport has rendered a 3D volume yet. This is what the toolbar's opacity
	 * graph should show until the user overrides it with a drag — previously
	 * the graph always defaulted to a flat identity line regardless of preset.
	 */
	getVolume3dOpacityBaselineCurve(): [number, number][] | null {
		for (const id of this.allVolume3dViewportIds()) {
			const fn = this.scalarOpacity(id);
			if (!fn) continue;
			const baseline = this.baselineNodes(id, fn);
			if (baseline.length < 2) continue;
			const [lo, hi] = nodeXRange(baseline);
			if (hi <= lo) continue;
			return baseline.map(
				([x, y]) => [(x - lo) / (hi - lo), y] as [number, number],
			);
		}
		return null;
	}

	/** The live scalar-opacity transfer function of one 3D viewport, if it has rendered. */
	private scalarOpacity(viewportId: string): ScalarOpacityFunction | undefined {
		const vp = this.renderingEngine?.getViewport(viewportId) as
			| Types.IVolumeViewport
			| undefined;
		const actor = vp?.getDefaultActor?.()?.actor as
			| Types.VolumeActor
			| undefined;
		return actor?.getProperty?.()?.getScalarOpacity?.(0) as
			| ScalarOpacityFunction
			| undefined;
	}

	/**
	 * The preset's own nodes for one viewport, read once and cached. Everything
	 * the user does — the scale handle, the graph — is applied *onto* these, so
	 * they must be captured before the first write or the shape compounds.
	 */
	private baselineNodes(
		viewportId: string,
		fn: ScalarOpacityFunction,
	): number[][] {
		const cached = this.opacityBaseline.get(viewportId);
		if (cached) return cached;
		const baseline: number[][] = [];
		for (let i = 0; i < fn.getSize(); i++) {
			const node = [0, 0, 0, 0];
			fn.getNodeValue(i, node);
			baseline.push([...node]);
		}
		if (baseline.length > 0) this.opacityBaseline.set(viewportId, baseline);
		return baseline;
	}

	/** Linear interpolation of the graph at normalised x. */
	private sampleOpacityCurve(nx: number): number {
		const pts = this.opacityCurve3d;
		if (!pts || pts.length < 2) return nx;
		if (nx <= pts[0][0]) return pts[0][1];
		if (nx >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
		for (let i = 1; i < pts.length; i++) {
			const [x1, y1] = pts[i];
			if (nx <= x1) {
				const [x0, y0] = pts[i - 1];
				const t = x1 === x0 ? 0 : (nx - x0) / (x1 - x0);
				return y0 + (y1 - y0) * t;
			}
		}
		return pts[pts.length - 1][1];
	}

	private allVolume3dViewportIds(): string[] {
		const ids: string[] = [];
		for (const cell of this.cells) {
			if (cell.viewportType !== "3d") continue;
			ids.push(cell.primaryViewportId);
			if (this.comparisonEnabled) ids.push(cell.comparisonViewportId);
		}
		return ids;
	}

	private applyOpacityScale(): void {
		if (!this.renderingEngine) return;
		for (const id of this.allVolume3dViewportIds()) {
			const fn = this.scalarOpacity(id);
			if (!fn) continue;

			const baseline = this.baselineNodes(id, fn);
			const [lo, hi] = nodeXRange(baseline);
			for (let i = 0; i < baseline.length; i++) {
				const [x, y, mid, sharp] = baseline[i];
				const shaped =
					this.opacityCurve3d && hi > lo
						? this.sampleOpacityCurve((x - lo) / (hi - lo))
						: y;
				fn.setNodeValue(i, [
					x,
					Math.max(0, Math.min(1, shaped * this.opacityScale3d)),
					mid,
					sharp,
				]);
			}
			this.renderingEngine.getViewport(id)?.render();
		}
	}

	// ─── Comparison ────────────────────────────────────────────────

	get comparisonEnabled(): boolean {
		return this.comparisonCells.length > 0;
	}

	/**
	 * Bring up the second viewport in every cell, split by a shared divider.
	 * Ids were reserved at layout time (see `Cell.comparisonViewportId`), so
	 * this is not a re-layout. Returns the primary/comparison pairs for
	 * {@link LinkManager}.
	 */
	enableComparison(): LinkPair[] {
		if (!this.renderingEngine || !this.container)
			throw new Error("Block is not attached");
		if (this.comparisonEnabled) return this.getComparisonPairs();

		for (const cell of this.cells) {
			const comparisonCell = new ComparisonCell(cell, {
				onDragPosition: (pct) => {
					const clamped = clampDivider(pct);
					this.dividerPositions.set(cell.cellId, clamped);
					this.onDividerChange?.(cell.cellId, clamped);
				},
			});
			const compEl = comparisonCell.enable();
			comparisonCell.setPosition(this.dividerPositions.get(cell.cellId) ?? 50);
			this.comparisonCells.push(comparisonCell);

			this.renderingEngine.enableElement({
				viewportId: cell.comparisonViewportId,
				element: compEl,
				type: mapViewportType(cell.viewportType),
				defaultOptions: {
					orientation: mapOrientation(cell.viewportType),
					background: this.background,
				},
			});
		}
		return this.getComparisonPairs();
	}

	disableComparison(): void {
		if (!this.renderingEngine) return;
		for (const cell of this.cells) {
			try {
				this.renderingEngine.disableElement(cell.comparisonViewportId);
			} catch {
				// already gone
			}
		}
		for (const cc of this.comparisonCells) cc.destroy();
		this.comparisonCells = [];
	}

	getComparisonPairs(): LinkPair[] {
		return this.comparisonCells
			.filter((cc) => cc.cell.comparisonElement)
			.map((cc) => ({
				primaryViewportId: cc.cell.primaryViewportId,
				comparisonViewportId: cc.cell.comparisonViewportId,
				primaryElement: cc.cell.element,
				comparisonElement: cc.cell.comparisonElement as HTMLElement,
			}));
	}

	/** Divider position (percent from the left) for one cell — independent per viewport. */
	setDividerPosition(cellId: string, pct: number): void {
		const clamped = clampDivider(pct);
		this.dividerPositions.set(cellId, clamped);
		this.comparisonCells
			.find((cc) => cc.cell.cellId === cellId)
			?.setPosition(clamped);
	}

	getDividerPosition(cellId: string): number {
		return this.dividerPositions.get(cellId) ?? 50;
	}

	/**
	 * Move every visible divider together — reserved for the `"split"`
	 * animation/recording sweep, which deliberately wants one coordinated
	 * motion for a clean export. User dragging never goes through this; it
	 * always targets one cell via {@link setDividerPosition}.
	 */
	setAllDividerPositions(pct: number): void {
		const clamped = clampDivider(pct);
		for (const cc of this.comparisonCells) {
			this.dividerPositions.set(cc.cell.cellId, clamped);
			cc.setPosition(clamped);
		}
	}

	/** Attach a volume to every comparison viewport — the counterpart of {@link setVolume}. */
	async setComparisonVolume(
		volumeId: string,
		voiRange?: VOIRange,
	): Promise<void> {
		await this.attachVolume("comparison", volumeId, voiRange);
	}

	// ─── Motion helpers ───────────────────────────────────────────

	/** Viewport ids of every 3D cell — the ones an orbit track drives. */
	get volume3dViewportIds(): string[] {
		return this.cells
			.filter((c) => c.viewportType === "3d")
			.map((c) => c.primaryViewportId);
	}

	/** Viewport ids of every 2D (orthographic) cell — the ones a slice cine drives. */
	get orthoViewportIds(): string[] {
		return this.cells
			.filter((c) => c.viewportType !== "3d")
			.map((c) => c.primaryViewportId);
	}

	/**
	 * Resolves once every live viewport has painted again — cornerstone's own
	 * `IMAGE_RENDERED`, rather than "wait two animation frames and hope".
	 *
	 * A seek that changes nothing renders nothing, and a throttled or
	 * background tab may not paint at all, so this always resolves by
	 * `timeoutMs` at the latest: a slightly early capture beats a hung export.
	 */
	whenRendered(timeoutMs = 400): Promise<void> {
		const elements: HTMLDivElement[] = [];
		for (const cell of this.cells) {
			elements.push(cell.element);
			if (this.comparisonEnabled && cell.comparisonElement)
				elements.push(cell.comparisonElement);
		}
		if (elements.length === 0) return Promise.resolve();

		return new Promise<void>((resolve) => {
			let pending = elements.length;
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				clearTimeout(timer);
				for (const [el, handler] of handlers)
					el.removeEventListener(Enums.Events.IMAGE_RENDERED, handler);
				resolve();
			};
			const handlers: Array<[HTMLDivElement, EventListener]> = elements.map(
				(el) => {
					const handler = (() => {
						if (--pending <= 0) finish();
					}) as EventListener;
					el.addEventListener(Enums.Events.IMAGE_RENDERED, handler, {
						once: true,
					});
					return [el, handler];
				},
			);
			const timer = setTimeout(finish, timeoutMs);
		});
	}

	private orbitBaseline: Map<string, Types.ICamera> | null = null;

	/** Capture the current camera of every 3D viewport as the orbit's zero. */
	beginOrbit(): void {
		if (!this.renderingEngine) return;
		this.orbitBaseline = new Map();
		for (const id of this.volume3dViewportIds) {
			const vp = this.renderingEngine.getViewport(id) as
				| Types.IVolumeViewport
				| undefined;
			if (vp) this.orbitBaseline.set(id, { ...vp.getCamera() });
		}
	}

	/**
	 * Orbit every 3D viewport `degrees` about its view-up axis, measured from
	 * the pose captured by {@link beginOrbit}. A camera
	 * move issues zero texture uploads, so a full turn is cheap.
	 */
	orbitTo(degrees: number): void {
		if (!this.renderingEngine || !this.orbitBaseline) return;
		const rad = (degrees * Math.PI) / 180;
		for (const [id, base] of this.orbitBaseline) {
			const vp = this.renderingEngine.getViewport(id) as
				| Types.IVolumeViewport
				| undefined;
			if (!vp || !base.position || !base.focalPoint || !base.viewUp) continue;
			const f = base.focalPoint;
			const rel: Point3 = [
				base.position[0] - f[0],
				base.position[1] - f[1],
				base.position[2] - f[2],
			];
			const rotated = rotateAboutAxis(rel, base.viewUp, rad);
			vp.setCamera({
				...base,
				position: [f[0] + rotated[0], f[1] + rotated[1], f[2] + rotated[2]],
			});
			vp.render();
		}
	}

	/** Restore every 3D viewport to the pose {@link beginOrbit} captured, then drop the baseline. */
	endOrbit(): void {
		if (this.renderingEngine && this.orbitBaseline) {
			for (const [id, base] of this.orbitBaseline) {
				const vp = this.renderingEngine.getViewport(id) as
					| Types.IVolumeViewport
					| undefined;
				if (!vp) continue;
				vp.setCamera({ ...base });
				vp.render();
			}
		}
		this.orbitBaseline = null;
	}

	/** Number of slices in the first orthographic viewport, or 1. */
	getSliceCount(): number {
		const id = this.orthoViewportIds[0];
		if (!id || !this.renderingEngine) return 1;
		const vp = this.renderingEngine.getViewport(id) as
			| (Types.IVolumeViewport & { getNumberOfSlices?: () => number })
			| undefined;
		return Math.max(1, vp?.getNumberOfSlices?.() ?? 1);
	}

	/** Current slice index of the first orthographic viewport, or 0. */
	getSliceIndex(): number {
		const id = this.orthoViewportIds[0];
		if (!id || !this.renderingEngine) return 0;
		const vp = this.renderingEngine.getViewport(id) as
			| (Types.IVolumeViewport & { getCurrentImageIdIndex?: () => number })
			| undefined;
		return Math.max(0, vp?.getCurrentImageIdIndex?.() ?? 0);
	}

	/** Jump every orthographic viewport to absolute slice `index`. */
	setSliceIndex(index: number): void {
		if (!this.renderingEngine) return;
		for (const id of this.orthoViewportIds) {
			const vp = this.renderingEngine.getViewport(id) as
				| (Types.IVolumeViewport & {
						getNumberOfSlices?: () => number;
						getCurrentImageIdIndex?: () => number;
						scroll?: (delta: number) => void;
				  })
				| undefined;
			if (!vp) continue;
			const count = vp.getNumberOfSlices?.() ?? 1;
			const target = Math.max(0, Math.min(count - 1, Math.round(index)));
			const current = vp.getCurrentImageIdIndex?.() ?? 0;
			if (vp.scroll && target !== current) vp.scroll(target - current);
			vp.render();
		}
	}

	getCells(): Cell[] {
		return [...this.cells];
	}

	getCell(cellId: string): Cell | undefined {
		return this.cells.find((c) => c.cellId === cellId);
	}

	getRenderingEngine(): RenderingEngine {
		if (!this.renderingEngine) throw new Error("Block is not attached");
		return this.renderingEngine;
	}

	private destroyLayout(): void {
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;

		for (const { el, type, handler } of this.voiSyncListeners)
			el.removeEventListener(type, handler);
		this.voiSyncListeners = [];
		if (this.sliceListener) {
			this.sliceListener.el.removeEventListener(
				this.sliceListener.type,
				this.sliceListener.handler,
			);
			this.sliceListener = null;
		}

		this.disableComparison();

		if (this.renderingEngine) {
			for (const cell of this.cells) {
				try {
					this.renderingEngine.disableElement(cell.primaryViewportId);
				} catch {
					// already destroyed
				}
			}
		}
		this.cells = [];

		if (this.gridElement?.parentElement)
			this.gridElement.parentElement.removeChild(this.gridElement);
		this.gridElement = null;
	}

	destroy(): void {
		this.destroyLayout();
		this.renderingEngine?.destroy();
		this.renderingEngine = null;
		this.container = null;
	}
}
