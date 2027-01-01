import type { LinkPair } from "../link/LinkManager.js";
import type {
	CameraState,
	CustomLayout,
	LayoutConfig,
	LayoutPreset,
	Point3,
	ShownVolume,
	ViewportType,
	VOIRange,
} from "../model/types.js";
import {
	type OpacityNode,
	Renderer,
	type ViewportSpec,
} from "../render/Renderer.js";
import { ComparisonCell, clampDivider } from "./ComparisonCell.js";
import { type Edge, edgeLabels } from "./orientation.js";

/** Hard ceiling of four cells per block: a volume has four distinct views. */
export const MAX_CELLS = 4;

/** Size of the orientation labels, in CSS pixels. */
export const LABEL_PX = 13;

/** Beside the image (`--gap` from the edge of the cell), but never out of view. */
const LABEL_PLACEMENT: Record<Edge, string> = {
	top: "top:max(var(--kvader-label-top,6px),var(--gap,0px));left:50%;transform:translateX(-50%)",
	right: "right:max(6px,var(--gap,0px));top:50%;transform:translateY(-50%)",
	bottom:
		"bottom:max(var(--kvader-label-bottom,6px),var(--gap,0px));left:50%;transform:translateX(-50%)",
	left: "left:max(6px,var(--gap,0px));top:50%;transform:translateY(-50%)",
};

/** The room a label takes between the image and the edge of the cell, with some air. */
function labelExtent(edge: Edge, text: string): number {
	const upright = edge === "top" || edge === "bottom";
	return upright ? LABEL_PX + 7 : LABEL_PX * 0.8 * text.length + 6;
}

/** `[min, max]` of the node x positions — the domain the graph normalises over. */
function nodeXRange(nodes: OpacityNode[]): [number, number] {
	let lo = Number.POSITIVE_INFINITY;
	let hi = Number.NEGATIVE_INFINITY;
	for (const n of nodes) {
		if (n[0] < lo) lo = n[0];
		if (n[0] > hi) hi = n[0];
	}
	return [lo, hi];
}

export type Side = "primary" | "comparison";

/** Where one slice view stands in its stack. */
export interface SlicePosition {
	cellId: string;
	/** `"axial"`, `"coronal"` or `"sagittal"`. */
	view: ViewportType;
	/** Counts from 0. */
	index: number;
	count: number;
}

export interface Cell {
	cellId: string;
	element: HTMLDivElement;
	viewportType: ViewportType;
	/** Viewport id for the primary (always-created) viewport. */
	primaryViewportId: string;
	/**
	 * Id reserved for the comparison viewport up front, so enabling comparison
	 * is not a re-layout — but the viewport itself is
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

function setEdgeLabel(
	host: HTMLElement,
	edge: Edge,
	text: string,
	inset = 0,
): void {
	let el = host.querySelector<HTMLElement>(`[data-edge="${edge}"]`);
	if (!el && text) {
		el = document.createElement("span");
		el.dataset.edge = edge;
		el.style.cssText = `position:absolute;z-index:4;pointer-events:none;color:#fff;font:600 ${LABEL_PX}px/${LABEL_PX + 3}px system-ui,sans-serif;text-shadow:0 0 3px #000,0 0 3px #000;${LABEL_PLACEMENT[edge]}`;
		host.appendChild(el);
	}
	// The camera moves on every frame of a drag; the text rarely changes.
	if (el && el.textContent !== text) el.textContent = text;
	const gap = `${Math.max(0, Math.round(inset - labelExtent(edge, text)))}px`;
	if (el && el.style.getPropertyValue("--gap") !== gap)
		el.style.setProperty("--gap", gap);
}

/**
 * One block per viewer: a DOM layout of up to four cells sharing one
 * {@link Renderer} and one toolbar. The renderer belongs to the block, so two
 * blocks on one page never collide.
 */
export class Block {
	readonly blockId = `block-${++blockSeq}`;
	private renderer: Renderer | null = null;
	private cells: Cell[] = [];
	private gridElement: HTMLDivElement | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private container: HTMLElement | null = null;
	/** Bumped by attach and destroy, so an attach that was overtaken does nothing. */
	private attachGen = 0;
	private background: Point3 = [0, 0, 0];
	private unsubscribe: (() => void)[] = [];
	private suppressVoiSync = false;
	/** Notified when a slice view moves to another slice, whatever moved it. */
	onSliceChange: ((slices: SlicePosition[]) => void) | null = null;
	/** Notified when the window/level of the primary side changes. */
	onVoiChange: ((range: VOIRange) => void) | null = null;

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
		const gen = ++this.attachGen;
		const renderer = await Renderer.create(this.blockId);
		// Destroyed, or attached again, in the meantime.
		if (gen !== this.attachGen) {
			renderer.destroy();
			return [];
		}
		this.container = container;
		this.background = background;
		this.renderer = renderer;
		return this.setLayout(layout, background);
	}

	setLayout(
		layout: LayoutConfig,
		background: Point3 = this.background,
	): Cell[] {
		if (!this.renderer || !this.container) {
			throw new Error("Block.attach() must be called before setLayout()");
		}
		this.background = background;
		// The user's live window survives the rebuild; reading it after the
		// teardown would be too late.
		this.windowToRestore = this.getPrimaryVoi() ?? this.windowToRestore;
		this.rememberSlices("primary");
		delete this.swapping.primary;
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
		const viewports: ViewportSpec[] = [];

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

				viewports.push({
					id: primaryViewportId,
					element: primaryEl,
					type: vpType,
					background,
				});
			}

			grid.appendChild(rowEl);
		}

		this.container.appendChild(grid);
		this.renderer.setViewports(viewports);

		this.resizeObserver = new ResizeObserver(() => {
			this.renderer?.resize();
			this.updateOrientationLabels();
		});
		this.resizeObserver.observe(this.container);

		this.setupVoiSync();
		this.setupViewTracking();
		for (const cell of this.cells)
			this.unsubscribe.push(
				this.renderer.on(cell.element, "camera", () =>
					this.updateOrientationLabels(cell),
				),
			);

		return [...this.cells];
	}

	/**
	 * Live window/level sync across the cells of the layout, per side (MPR:
	 * a `WindowLevelTool` drag on axial should update coronal/sagittal too).
	 * This is distinct from {@link LinkManager}, which only couples a cell's
	 * primary and comparison side — this couples sibling cells of the *same*
	 * side. A `suppress` flag plus a closeness check keep it from bouncing.
	 */
	private setupVoiSync(): void {
		for (const cell of this.cells)
			this.unsubscribe.push(this.shareVoi("primary", cell, cell.element));
	}

	/** Pass a window set on one side of `source` to that side of every other cell. */
	private shareVoi(side: Side, source: Cell, element: HTMLElement): () => void {
		const renderer = this.renderer;
		if (!renderer) return () => {};
		return renderer.on(element, "voi", (detail) => {
			const range = detail?.range;
			if (this.suppressVoiSync || this.swapping[side] || !range) return;
			this.suppressVoiSync = true;
			try {
				for (const target of this.cells)
					if (target !== source)
						renderer.updateVoi(
							side === "primary"
								? target.primaryViewportId
								: target.comparisonViewportId,
							range,
						);
			} finally {
				this.suppressVoiSync = false;
			}
		});
	}

	/** Report the slices and the window as they change. */
	private setupViewTracking(): void {
		const ortho = this.cells.filter((c) => c.viewportType !== "3d");
		if (!ortho[0] || !this.renderer) return;
		for (const cell of ortho) {
			let last = -1;
			this.unsubscribe.push(
				this.renderer.on(cell.element, "camera", () => {
					const index = this.renderer?.sliceIndex(cell.primaryViewportId) ?? 0;
					if (index === last) return;
					last = index;
					this.onSliceChange?.(this.getSlices());
				}),
			);
		}
		this.unsubscribe.push(
			this.renderer.on(ortho[0].element, "voi", () => {
				const range = this.getPrimaryVoi();
				if (range) this.onVoiChange?.(range);
			}),
		);
	}

	/**
	 * Name the patient side (L, A, S, ...) at the edges of every slice whose
	 * volume says how it is oriented: a guessed label is worse than none. With a
	 * comparison split the left edge belongs to the primary and the right edge to
	 * the comparison; the edges they share are named only when both agree.
	 */
	private edgeTexts(cell: Cell): Partial<Record<Edge, string>> {
		const of = (side: Side, viewportId: string) => {
			const camera = this.renderer?.getCamera(viewportId);
			return this.attached[side]?.oriented && camera
				? edgeLabels(camera)
				: null;
		};
		const a = of("primary", cell.primaryViewportId);
		if (!this.comparisonEnabled) return a ?? {};
		const b = of("comparison", cell.comparisonViewportId);
		return {
			left: a?.left,
			right: b?.right,
			top: a?.top === b?.top ? a?.top : undefined,
			bottom: a?.bottom === b?.bottom ? a?.bottom : undefined,
		};
	}

	private updateOrientationLabels(only?: Cell): void {
		for (const cell of only ? [only] : this.cells) {
			if (cell.viewportType === "3d") continue;
			const host = cell.element.parentElement;
			if (!host) continue;
			const texts = this.edgeTexts(cell);
			const insets = this.renderer?.imageInsets(cell.primaryViewportId);
			const right = this.comparisonEnabled
				? this.renderer?.imageInsets(cell.comparisonViewportId)
				: insets;
			for (const edge of Object.keys(LABEL_PLACEMENT) as Edge[])
				setEdgeLabel(
					host,
					edge,
					texts[edge] ?? "",
					(edge === "right" ? right : insets)?.[edge],
				);
		}
	}

	/** The labels of one cell as they are on screen, for drawing into an export. */
	getOrientationLabels(cell: Cell): { text: string; rect: DOMRect }[] {
		const els =
			cell.element.parentElement?.querySelectorAll<HTMLElement>("[data-edge]");
		return Array.from(els ?? [])
			.filter((el) => el.textContent && el.offsetParent) // not hidden
			.map((el) => ({
				text: el.textContent ?? "",
				rect: el.getBoundingClientRect(),
			}));
	}

	/** Every live viewport, or only one side's. Empty before {@link attach}. */
	private viewportIds(side?: Side): string[] {
		const ids: string[] = [];
		for (const cell of this.cells) {
			if (side !== "comparison") ids.push(cell.primaryViewportId);
			if (side !== "primary" && this.comparisonEnabled)
				ids.push(cell.comparisonViewportId);
		}
		return ids;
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
	async setVolume(shown: ShownVolume, side: Side = "primary"): Promise<void> {
		if (side === "primary") {
			this.slices.primary.clear();
			this.windowToRestore = undefined;
		}
		await this.attachVolume(side, shown);
	}

	/**
	 * Swap one side to another copy of the volume it shows, at a higher
	 * resolution or in another representation, leaving the cameras where the user put them.
	 * `window` is the one to show it with, if not its own.
	 */
	async replaceVolume(
		side: Side,
		shown: ShownVolume,
		window?: VOIRange,
	): Promise<void> {
		const cameras = this.viewportIds(side).map(
			(id) => [id, this.renderer?.getCamera(id)] as const,
		);
		this.rememberSlices(side);
		// Interrupted by another swap or layout, which has its own cameras.
		if (!(await this.attachVolume(side, shown, window))) return;
		for (const [id, camera] of cameras)
			if (camera) this.renderer?.updateCamera(id, camera);
	}

	/**
	 * Attaches `volumeId` to one side of every cell. Nearest-neighbour
	 * interpolation is re-applied here rather than left to the caller: it is an
	 * invariant of this viewer (quantitative images must never have values
	 * invented), and a new volume resets it, so any path that forgot the follow-up call would silently
	 * start inventing voxel values.
	 */
	private async attachVolume(
		side: Side,
		shown: ShownVolume,
		window = shown.voiRange,
	): Promise<boolean> {
		const { volumeId, voiRange, colormap = "gray" } = shown;
		const renderer = this.renderer;
		if (!renderer) return false;
		const swap = { window };
		this.swapping[side] = swap;
		// Remembered so a layout change can put the same volumes back on the new
		// viewports itself — see {@link restoreVolumes}.
		this.attached[side] = shown;
		// Per-viewport uploads are independent; awaiting them in sequence
		// serializes up to four GPU attachments on every source/representation
		// /layout change.
		await Promise.all(
			this.cells.map(async (cell) => {
				const id =
					side === "primary"
						? cell.primaryViewportId
						: cell.comparisonViewportId;
				if (!(await renderer.setVolume(id, volumeId))) return;
				if (this.swapping[side] !== swap) return;
				renderer.setColormap(id, colormap);
				if (swap.window) renderer.setVoi(id, swap.window);
				if (cell.viewportType === "3d") this.initTransferFunction(id, voiRange);
				renderer.setNearestInterpolation(id);
				renderer.render(id);
			}),
		);
		if (this.swapping[side] !== swap) return false;
		delete this.swapping[side];
		this.applyOpacityScale();
		this.updateOrientationLabels();
		return true;
	}

	/** The window each side will have once the volume that is being put on it is there. */
	private swapping: Partial<Record<Side, { window?: VOIRange }>> = {};

	/** What is attached to each side, for re-attachment after a layout rebuild. */
	private attached: Partial<Record<Side, ShownVolume>> = {};
	private windowToRestore: VOIRange | undefined;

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
		if (primary) {
			await this.attachVolume("primary", primary, this.windowToRestore);
			this.restoreSlices("primary");
		}
		const comparison = this.attached.comparison;
		if (comparison && this.comparisonEnabled)
			await this.attachVolume("comparison", comparison);
	}

	/** The live VOI (window/level) of the primary viewport — what the user set with the WindowLevel tool, not the metadata default. */
	getPrimaryVoi(): VOIRange | undefined {
		return this.getVoi("primary");
	}

	getVoi(side: Side): VOIRange | undefined {
		const swap = this.swapping[side];
		if (swap?.window) return swap.window;
		const id = this.viewportIds(side)[0];
		return id === undefined ? undefined : this.renderer?.getVoi(id);
	}

	/** Apply a VOI to every primary viewport without re-attaching the volume (cheap; no GPU re-upload). */
	setPrimaryVoi(voiRange: VOIRange): void {
		if (this.swapping.primary) this.swapping.primary.window = voiRange;
		for (const id of this.viewportIds("primary")) {
			this.renderer?.setVoi(id, voiRange);
			this.renderer?.render(id);
		}
	}

	/**
	 * Reset every primary camera to its default framing — the Output group's
	 * "Reset view". VOI is *not* touched here: the caller owns the value range
	 * for the representation currently shown and re-applies it with
	 * {@link setPrimaryVoi}, which is the only way to avoid cornerstone's
	 * default-range inference (see {@link setVolume}).
	 */
	resetCameras(): void {
		for (const id of this.viewportIds("primary"))
			this.renderer?.resetCamera(id);
	}

	// ─── 3D transfer function ──────────────

	private preset3d: string | null = null;
	private opacityScale3d = 1;
	/** Per-viewport opacity nodes as the preset defined them, before any scaling. */
	private opacityBaseline = new Map<string, OpacityNode[]>();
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
	 * comparison alike, so a split shows one preset rather than two). It brings
	 * its own opacity: an earlier graph or scale is dropped. `null` is the
	 * automatic one.
	 */
	setVolume3dPreset(name: string | null): void {
		if (!this.renderer) return;
		this.preset3d = name;
		this.opacityCurve3d = null;
		this.opacityScale3d = 1;
		for (const side of ["primary", "comparison"] as const) {
			const window = this.getVoi(side);
			for (const id of this.viewportIds(side)) {
				if (!this.allVolume3dViewportIds().includes(id)) continue;
				this.initTransferFunction(id, this.attached[side]?.voiRange);
				// Without a preset the colours follow the window again.
				if (name === null && window) this.renderer.setVoi(id, window);
			}
		}
		this.applyOpacityScale();
	}

	/**
	 * A newly shown volume starts fully opaque, which shows the background as a solid
	 * box. Put the chosen preset back on it, or without one fade in over the
	 * volume's own value range, which suits any modality.
	 */
	private initTransferFunction(id: string, range?: VOIRange): void {
		this.opacityBaseline.delete(id);
		if (this.preset3d) {
			this.renderer?.setPreset(id, this.preset3d);
			return;
		}
		this.renderer?.clearPreset(id);
		if (!range || range.upper <= range.lower) return;
		const span = range.upper - range.lower;
		this.renderer?.setOpacityNodes(id, [
			[range.lower, 0, 0.5, 0],
			[range.lower + 0.1 * span, 0, 0.5, 0],
			[range.lower + 0.5 * span, 0.3, 0.5, 0],
			[range.upper, 0.8, 0.5, 0],
		]);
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
			const baseline = this.baselineNodes(id);
			if (baseline.length < 2) continue;
			const [lo, hi] = nodeXRange(baseline);
			if (hi <= lo) continue;
			return baseline.map(
				([x, y]) => [(x - lo) / (hi - lo), y] as [number, number],
			);
		}
		return null;
	}

	/**
	 * The preset's own nodes for one viewport, read once and cached. Everything
	 * the user does — the scale handle, the graph — is applied *onto* these, so
	 * they must be captured before the first write or the shape compounds.
	 */
	private baselineNodes(id: string): OpacityNode[] {
		const cached = this.opacityBaseline.get(id);
		if (cached) return cached;
		const baseline = this.renderer?.opacityNodes(id) ?? [];
		if (baseline.length > 0) this.opacityBaseline.set(id, baseline);
		return baseline;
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
		const curve = this.opacityCurve3d;
		for (const id of this.allVolume3dViewportIds()) {
			const baseline = this.baselineNodes(id);
			if (baseline.length === 0) continue;
			const [lo, hi] = nodeXRange(baseline);
			const shape =
				curve && hi > lo
					? curve.map(([x, y]): OpacityNode => [lo + x * (hi - lo), y, 0.5, 0])
					: baseline;
			this.renderer?.setOpacityNodes(
				id,
				shape.map(([x, y, mid, sharp]) => [
					x,
					Math.max(0, Math.min(1, y * this.opacityScale3d)),
					mid,
					sharp,
				]),
			);
			this.renderer?.render(id);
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
		if (!this.renderer || !this.container)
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

			this.renderer.addViewport({
				id: cell.comparisonViewportId,
				element: compEl,
				type: cell.viewportType,
				background: this.background,
			});
			// Not unsubscribed: the element is discarded with the split.
			this.renderer.on(compEl, "camera", () =>
				this.updateOrientationLabels(cell),
			);
			this.shareVoi("comparison", cell, compEl);
		}
		this.updateOrientationLabels();
		return this.getComparisonPairs();
	}

	disableComparison(): void {
		this.rememberSlices("comparison");
		delete this.swapping.comparison;
		for (const id of this.viewportIds("comparison"))
			this.renderer?.removeViewport(id);
		for (const cc of this.comparisonCells) cc.destroy();
		this.comparisonCells = [];
		this.updateOrientationLabels();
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
	 * Resolves once every live viewport has painted again, as the
	 * renderer reports it, rather than "wait two animation frames and hope".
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
		const renderer = this.renderer;
		if (!renderer || elements.length === 0) return Promise.resolve();

		return new Promise<void>((resolve) => {
			const waiting = new Set(elements);
			const finish = () => {
				clearTimeout(timer);
				for (const off of listeners) off();
				resolve();
			};
			const listeners = elements.map((el) =>
				renderer.on(el, "rendered", () => {
					waiting.delete(el);
					if (waiting.size === 0) finish();
				}),
			);
			const timer = setTimeout(finish, timeoutMs);
		});
	}

	private orbitBaseline: Map<string, CameraState> | null = null;

	/** Capture the current camera of every 3D viewport as the orbit's zero. */
	beginOrbit(): void {
		this.orbitBaseline = new Map();
		for (const id of this.volume3dViewportIds) {
			const camera = this.renderer?.getCamera(id);
			if (camera) this.orbitBaseline.set(id, camera);
		}
	}

	/**
	 * Orbit every 3D viewport `degrees` about its view-up axis, measured from
	 * the pose captured by {@link beginOrbit}. A camera
	 * move issues zero texture uploads, so a full turn is cheap.
	 */
	orbitTo(degrees: number): void {
		if (!this.renderer || !this.orbitBaseline) return;
		const rad = (degrees * Math.PI) / 180;
		for (const [id, base] of this.orbitBaseline) {
			if (!base.position || !base.focalPoint || !base.viewUp) continue;
			const f = base.focalPoint;
			const rel: Point3 = [
				base.position[0] - f[0],
				base.position[1] - f[1],
				base.position[2] - f[2],
			];
			const rotated = rotateAboutAxis(rel, base.viewUp, rad);
			this.renderer.updateCamera(id, {
				...base,
				position: [f[0] + rotated[0], f[1] + rotated[1], f[2] + rotated[2]],
			});
			// Also at 0°, where the camera has not moved: a recording waits for it.
			this.renderer.render(id);
		}
	}

	/** Restore every 3D viewport to the pose {@link beginOrbit} captured, then drop the baseline. */
	endOrbit(): void {
		for (const [id, base] of this.orbitBaseline ?? [])
			this.renderer?.updateCamera(id, base);
		this.orbitBaseline = null;
	}

	/** Number of slices in the first orthographic viewport, or 1. */
	getSliceCount(): number {
		return this.renderer?.sliceCount(this.orthoViewportIds[0]) ?? 1;
	}

	/** Current slice index of the first orthographic viewport, or 0. */
	getSliceIndex(): number {
		return this.renderer?.sliceIndex(this.orthoViewportIds[0]) ?? 0;
	}

	/** Jump to slice `index` in one cell, or in every slice view. */
	setSliceIndex(index: number, cellId?: string): void {
		for (const cell of this.cells)
			if (cell.viewportType !== "3d" && (cellId ?? cell.cellId) === cell.cellId)
				this.renderer?.setSliceIndex(cell.primaryViewportId, index);
	}

	/** The slice each view was at, so that it is there again when the view is. */
	private readonly slices: Record<Side, Map<ViewportType, number>> = {
		primary: new Map(),
		comparison: new Map(),
	};

	private eachSliceView(
		side: Side,
		act: (view: ViewportType, id: string) => void,
	): void {
		const ids = this.viewportIds(side);
		this.cells.forEach(({ viewportType }, i) => {
			if (viewportType !== "3d" && ids[i]) act(viewportType, ids[i]);
		});
	}

	private rememberSlices(side: Side): void {
		const { renderer } = this;
		// A half-swapped side has lost its slices; the last ones are still noted.
		if (!renderer || this.swapping[side]) return;
		this.eachSliceView(side, (view, id) => {
			if (renderer.hasVolume(id))
				this.slices[side].set(view, renderer.sliceIndex(id));
		});
	}

	restoreSlices(side: Side): void {
		this.eachSliceView(side, (view, id) => {
			const index = this.slices[side].get(view);
			if (index !== undefined) this.renderer?.setSliceIndex(id, index);
		});
	}

	getSlices(): SlicePosition[] {
		return this.cells
			.filter((c) => c.viewportType !== "3d")
			.map((c) => ({
				cellId: c.cellId,
				view: c.viewportType,
				index: this.renderer?.sliceIndex(c.primaryViewportId) ?? 0,
				count: this.renderer?.sliceCount(c.primaryViewportId) ?? 1,
			}));
	}

	getCells(): Cell[] {
		return [...this.cells];
	}

	getCell(cellId: string): Cell | undefined {
		return this.cells.find((c) => c.cellId === cellId);
	}

	getRenderer(): Renderer {
		if (!this.renderer) throw new Error("Block is not attached");
		return this.renderer;
	}

	/** Redraw every viewport. */
	render(): void {
		this.renderer?.render();
	}

	private destroyLayout(): void {
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;

		for (const off of this.unsubscribe) off();
		this.unsubscribe = [];

		this.disableComparison();

		for (const id of this.viewportIds("primary"))
			this.renderer?.removeViewport(id);
		this.cells = [];

		if (this.gridElement?.parentElement)
			this.gridElement.parentElement.removeChild(this.gridElement);
		this.gridElement = null;
	}

	destroy(): void {
		this.attachGen++;
		this.destroyLayout();
		this.renderer?.destroy();
		this.renderer = null;
		this.container = null;
	}
}
