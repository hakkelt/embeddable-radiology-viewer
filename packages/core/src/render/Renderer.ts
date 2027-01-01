import {
	CONSTANTS,
	cache,
	Enums,
	type RenderingEngine,
	type Types,
	utilities,
} from "@cornerstonejs/core";
import type { Edge } from "../block/orientation.js";
import { camerasClose, sameFraming, voiClose } from "../link/linkMath.js";
import type {
	CameraState,
	Colormap,
	Point3,
	ViewportType,
	VOIRange,
} from "../model/types.js";
import { colormapPoints } from "./colormaps.js";
import { createRenderingEngine, ensureCornerstoneInitialized } from "./init.js";
import { refreshVolume } from "./volumes.js";

const { Events, OrientationAxis } = Enums;

export interface ViewportSpec {
	id: string;
	element: HTMLDivElement;
	type: ViewportType;
	background: Point3;
}

/** One node of a 3D viewport's opacity function: `[value, opacity, midpoint, sharpness]`. */
export type OpacityNode = [number, number, number, number];

/** What a viewport reports, and the event detail that comes with it. */
interface ViewportEvents {
	camera: undefined;
	voi: { range?: VOIRange };
	rendered: undefined;
}

const EVENT_NAMES: Record<keyof ViewportEvents, string> = {
	camera: Events.CAMERA_MODIFIED,
	voi: Events.VOI_MODIFIED,
	rendered: Events.IMAGE_RENDERED,
};

const ORIENTATION: Record<ViewportType, Enums.OrientationAxis> = {
	axial: OrientationAxis.AXIAL,
	coronal: OrientationAxis.CORONAL,
	sagittal: OrientationAxis.SAGITTAL,
	"3d": OrientationAxis.AXIAL,
};

/** The vtk scalar-opacity transfer function, as much of it as is used here. */
interface ScalarOpacityFunction {
	getSize(): number;
	getNodeValue(i: number, out: number[]): number;
	removeAllPoints(): void;
	addPointLong(x: number, y: number, midpoint: number, sharpness: number): void;
}

/** The volume viewport methods used here, some of which cornerstone's types omit. */
type VolumeViewport = Types.IVolumeViewport & {
	getNumberOfSlices?: () => number;
	getCurrentImageIdIndex?: () => number;
	scroll?: (delta: number) => void;
};

function toState(c: Types.ICamera): CameraState {
	return {
		position: c.position as Point3 | undefined,
		focalPoint: c.focalPoint as Point3 | undefined,
		viewUp: c.viewUp as Point3 | undefined,
		viewPlaneNormal: c.viewPlaneNormal as Point3 | undefined,
		parallelScale: c.parallelScale,
	};
}

function toInput(spec: ViewportSpec): Types.PublicViewportInput {
	return {
		viewportId: spec.id,
		element: spec.element,
		type:
			spec.type === "3d"
				? Enums.ViewportType.VOLUME_3D
				: Enums.ViewportType.ORTHOGRAPHIC,
		defaultOptions: {
			orientation: ORIENTATION[spec.type],
			background: spec.background,
		},
	};
}

/**
 * cornerstone labels an image that is less exact than its data. It styles that
 * label in the page, which a shadow root does not see: bring the style in, or
 * the warning is black on black.
 */
function shareWarningStyle({ element }: ViewportSpec): void {
	const root = element.getRootNode();
	const selector = "style[data-fidelity-indicator]";
	const style = document.head.querySelector(selector);
	if (style && root instanceof ShadowRoot && !root.querySelector(selector))
		root.append(style.cloneNode(true));
}

/**
 * The viewports of one viewer. Every method takes a viewport id; an unknown or
 * not-yet-filled viewport is skipped, or read back as `undefined`.
 */
export class Renderer {
	/** The cornerstone engine itself. For tests; nothing outside this folder uses it. */
	readonly engine: RenderingEngine;

	private constructor(
		engine: RenderingEngine,
		/** Measurements belong to a frame: this keeps them out of other viewers. */
		private readonly frame: string,
	) {
		this.engine = engine;
	}

	/** Viewports that were ever given a colormap; cornerstone then stops making its own. */
	private readonly mapped = new Set<string>();

	/** How each viewport was first turned. */
	private readonly home = new Map<string, CameraState>();

	/** The camera that fits the volume into each viewport, at its last size. */
	private readonly fitted = new Map<string, CameraState>();

	/** Each viewer owns its renderer and must call {@link destroy} on teardown. */
	static async create(name: string): Promise<Renderer> {
		await ensureCornerstoneInitialized();
		return new Renderer(createRenderingEngine(name), name);
	}

	get id(): string {
		return this.engine.id;
	}

	private viewport(id: string): VolumeViewport | undefined {
		return this.engine.getViewport(id) as VolumeViewport | undefined;
	}

	// ─── Viewports ────────────────────────────────────────────────────────────

	/** Replace every viewport. */
	setViewports(specs: ViewportSpec[]): void {
		this.mapped.clear();
		this.home.clear();
		this.fitted.clear();
		this.engine.setViewports(specs.map(toInput));
		for (const spec of specs) this.prepare(spec);
	}

	private prepare(spec: ViewportSpec): void {
		shareWarningStyle(spec);
		const viewport = this.viewport(spec.id);
		if (viewport) viewport.getFrameOfReferenceUID = () => this.frame;
	}

	addViewport(spec: ViewportSpec): void {
		this.engine.enableElement(toInput(spec));
		this.prepare(spec);
	}

	removeViewport(id: string): void {
		this.mapped.delete(id);
		this.home.delete(id);
		this.fitted.delete(id);
		try {
			this.engine.disableElement(id);
		} catch {
			// already gone
		}
	}

	/** Fit the viewports to their elements, and volumes that were not zoomed or moved too. */
	resize(): void {
		const untouched = [...this.fitted.keys()].flatMap((id) => {
			const now = this.getCamera(id);
			const fit = this.fitted.get(id);
			return now && fit && sameFraming(now, fit) ? [{ id, now }] : [];
		});
		this.engine.resize();
		for (const { id, now } of untouched) {
			const canvas = this.canvas(id);
			if (!canvas?.clientWidth || !canvas.clientHeight) continue;
			this.fit(id);
			const { parallelScale } = this.getCamera(id) ?? {};
			this.updateCamera(id, { ...now, parallelScale });
		}
	}

	/** Redraw one viewport, or all of them. */
	render(id?: string): void {
		if (id === undefined) this.engine.render();
		else this.viewport(id)?.render();
	}

	canvas(id: string): HTMLCanvasElement | undefined {
		return this.viewport(id)?.getCanvas?.();
	}

	/** Listen to a viewport through its element. Returns the unsubscribe function. */
	on<K extends keyof ViewportEvents>(
		element: HTMLElement,
		event: K,
		handler: (detail: ViewportEvents[K]) => void,
	): () => void {
		const listener = (e: Event) =>
			handler((e as CustomEvent<ViewportEvents[K]>).detail);
		element.addEventListener(EVENT_NAMES[event], listener);
		return () => element.removeEventListener(EVENT_NAMES[event], listener);
	}

	destroy(): void {
		this.engine.destroy();
	}

	// ─── Volume and window ────────────────────────────────────────────────────

	/** Whether a viewport shows a volume that still exists: one being replaced may not. */
	hasVolume(id: string): boolean {
		const shown = this.viewport(id)?.getDefaultActor?.()?.referencedId;
		return !!shown && cache.getVolume(shown) !== undefined;
	}

	/** Show a volume. Resolves to false if the viewport is gone, or goes meanwhile. */
	async setVolume(id: string, volumeId: string): Promise<boolean> {
		this.withPreset.delete(id);
		const viewport = this.viewport(id);
		if (!viewport || !("setVolumes" in viewport)) return false;
		try {
			await viewport.setVolumes([{ volumeId }]);
		} catch (err) {
			if (this.viewport(id) === viewport) throw err;
		}
		if (this.viewport(id) !== viewport) return false;
		const camera = this.getCamera(id);
		if (camera) {
			this.fitted.set(id, camera);
			if (!this.home.has(id)) this.home.set(id, camera);
		}
		refreshVolume(volumeId);
		return true;
	}

	private actor(id: string): Types.VolumeActor | undefined {
		return this.viewport(id)?.getDefaultActor?.()?.actor as
			| Types.VolumeActor
			| undefined;
	}

	/** Draw voxels as they are, with no values invented between them. */
	setNearestInterpolation(id: string): void {
		this.actor(id)
			?.getProperty()
			.setInterpolationType(Enums.InterpolationType.NEAREST);
	}

	/** Call after {@link setVolume}, which starts from grey, and before {@link setVoi}. */
	setColormap(id: string, colormap: Colormap): void {
		if (colormap === "gray" && !this.mapped.has(id)) return;
		const name = `kvader-${colormap}`;
		if (!utilities.colormap.getColormap(name))
			utilities.colormap.registerColormap({
				ColorSpace: "RGB",
				Name: name,
				RGBPoints: colormapPoints(colormap),
			});
		this.mapped.add(id);
		this.viewport(id)?.setProperties?.({ colormap: { name } });
	}

	getVoi(id: string): VOIRange | undefined {
		const range = this.viewport(id)?.getProperties?.()?.voiRange;
		return range &&
			typeof range.lower === "number" &&
			typeof range.upper === "number"
			? { lower: range.lower, upper: range.upper }
			: undefined;
	}

	/** Set the window without redrawing. The colours of a 3D preset stay as they are. */
	setVoi(id: string, range: VOIRange): void {
		if (this.withPreset.has(id) || !this.hasVolume(id)) return;
		this.viewport(id)?.setProperties?.({ voiRange: range });
	}

	/**
	 * Set the window and redraw, unless the viewport already shows it: that guard
	 * is what stops linked viewports from bouncing one value back and forth.
	 */
	updateVoi(id: string, range: VOIRange): void {
		if (this.withPreset.has(id)) return;
		const current = this.getVoi(id);
		if (current && voiClose(current, range)) return;
		this.setVoi(id, range);
		this.render(id);
	}

	// ─── Camera and slices ────────────────────────────────────────────────────

	getCamera(id: string): CameraState | undefined {
		const viewport = this.viewport(id);
		return viewport ? toState(viewport.getCamera()) : undefined;
	}

	/**
	 * Move the camera and redraw. Fields left out keep their value. Nothing
	 * happens when the camera is already there: linked viewports would otherwise
	 * chase each other's rounding.
	 */
	updateCamera(id: string, state: CameraState): void {
		const viewport = this.viewport(id);
		if (!viewport) return;
		const live = viewport.getCamera();
		const merged: Types.ICamera = {
			...live,
			position: state.position ?? live.position,
			focalPoint: state.focalPoint ?? live.focalPoint,
			viewUp: state.viewUp ?? live.viewUp,
			viewPlaneNormal: state.viewPlaneNormal ?? live.viewPlaneNormal,
			parallelScale: state.parallelScale ?? live.parallelScale,
		};
		if (camerasClose(toState(live), toState(merged))) return;
		viewport.setCamera(merged);
		viewport.render();
	}

	/** Back to the first orientation and the default framing. */
	resetCamera(id: string): void {
		const home = this.home.get(id);
		if (home) this.updateCamera(id, home);
		this.fit(id);
		this.render(id);
	}

	private fit(id: string): void {
		this.viewport(id)?.resetCamera?.();
		const camera = this.getCamera(id);
		if (camera) this.fitted.set(id, camera);
	}

	/**
	 * How far the volume lies inside each edge of its viewport, in CSS pixels.
	 * Negative where it reaches past the edge.
	 */
	imageInsets(id: string): Record<Edge, number> | undefined {
		const viewport = this.viewport(id);
		const image = this.actor(id)?.getMapper()?.getInputData();
		if (!viewport || !image) return undefined;
		const [i, j, k] = image.getDimensions();
		const { clientWidth: width, clientHeight: height } = viewport.getCanvas();
		const insets = { top: height, right: width, bottom: height, left: width };
		for (let corner = 0; corner < 8; corner++) {
			const [x, y] = viewport.worldToCanvas(
				image.indexToWorld([
					corner & 1 ? i - 0.5 : -0.5,
					corner & 2 ? j - 0.5 : -0.5,
					corner & 4 ? k - 0.5 : -0.5,
				]) as Types.Point3,
			);
			insets.left = Math.min(insets.left, x);
			insets.right = Math.min(insets.right, width - x);
			insets.top = Math.min(insets.top, y);
			insets.bottom = Math.min(insets.bottom, height - y);
		}
		return Object.values(insets).every(Number.isFinite) ? insets : undefined;
	}

	sliceCount(id: string): number {
		if (!this.hasVolume(id)) return 1;
		return Math.max(1, this.viewport(id)?.getNumberOfSlices?.() ?? 1);
	}

	sliceIndex(id: string): number {
		if (!this.hasVolume(id)) return 0;
		return Math.max(0, this.viewport(id)?.getCurrentImageIdIndex?.() ?? 0);
	}

	/** Jump to a slice and redraw. Clamped to the slices there are. */
	setSliceIndex(id: string, index: number): void {
		const viewport = this.viewport(id);
		if (!viewport) return;
		const target = Math.max(
			0,
			Math.min(this.sliceCount(id) - 1, Math.round(index)),
		);
		const current = this.sliceIndex(id);
		if (target !== current) viewport.scroll?.(target - current);
		viewport.render();
	}

	// ─── 3D transfer function ─────────────────────────────────────────────────

	/** Every volume-rendering preset, in menu order. */
	static presetNames(): string[] {
		const presets = (CONSTANTS as { VIEWPORT_PRESETS?: { name: string }[] })
			.VIEWPORT_PRESETS;
		return (presets ?? []).map((p) => p.name);
	}

	/** 3D viewports that have the colours of a preset. */
	private readonly withPreset = new Set<string>();

	setPreset(id: string, name: string): void {
		this.viewport(id)?.setProperties?.({ preset: name });
		this.withPreset.add(id);
	}

	/** Let the window decide the colours again, from the next {@link setVoi} on. */
	clearPreset(id: string): void {
		this.withPreset.delete(id);
	}

	private opacityFunction(id: string): ScalarOpacityFunction | undefined {
		return this.actor(id)?.getProperty?.()?.getScalarOpacity?.(0) as
			| ScalarOpacityFunction
			| undefined;
	}

	/** The opacity function's nodes, or none before a volume is shown. */
	opacityNodes(id: string): OpacityNode[] {
		const fn = this.opacityFunction(id);
		if (!fn) return [];
		return Array.from({ length: fn.getSize() }, (_, i) => {
			const node: OpacityNode = [0, 0, 0, 0];
			fn.getNodeValue(i, node);
			return node;
		});
	}

	/** Replace the whole opacity function. */
	setOpacityNodes(id: string, nodes: OpacityNode[]): void {
		const fn = this.opacityFunction(id);
		if (!fn) return;
		fn.removeAllPoints();
		for (const node of nodes) fn.addPointLong(...node);
	}
}
