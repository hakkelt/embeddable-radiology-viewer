// ─── Math ───────────────────────────────────────────────────────────────────

export type Point2 = [number, number];
export type Point3 = [number, number, number];

export interface VOIRange {
	lower: number;
	upper: number;
}

// ─── Extra dimensions ───────────────────────────────────────────────────────

/**
 * One axis beyond the fixed (x, y, z). `name` is free text — 'time', 'channel',
 * 'echo', 'b-value', 'inversion', 'repetition', whatever the acquisition
 * produced. The core never enumerates a closed set of names.
 *
 * `time`, matched case-insensitively, is the one reserved name: an axis so
 * named arms the player instead of getting a plain index selector. If more
 * than one axis is named `time`, the first one (declaration order) wins and
 * the rest fall back to plain selectors — this is documented, not silent.
 */
export interface ExtraDim {
	name: string;
	size: number;
	/** Optional per-index display labels, e.g. TE in ms per echo index. */
	labels?: string[];
	/** Unit for the toolbar readout, e.g. 'ms'. */
	unit?: string;
}

export const TIME_AXIS_NAME = "time";

export function isTimeAxis(name: string): boolean {
	return name.toLowerCase() === TIME_AXIS_NAME;
}

/** The first `time`-named axis, if any — the one that arms the player. */
export function findTimeAxis(extra: ExtraDim[]): ExtraDim | undefined {
	return extra.find((d) => isTimeAxis(d.name));
}

// ─── Volume metadata ────────────────────────────────────────────────────────

export type Dtype =
	"uint8" | "int16" | "uint16" | "float32" | "complex64" | "complex128";

export type Representation =
	"magnitude" | "real" | "imaginary" | "phase" | "logMagnitude";

export const REPRESENTATIONS: Representation[] = [
	"magnitude",
	"real",
	"imaginary",
	"phase",
	"logMagnitude",
];

/** Phase wraps around, so it gets a map whose two ends are the same colour. */
export type Colormap = "gray" | "cyclic";

/** A loaded volume and how it is displayed. */
export interface ShownVolume {
	volumeId: string;
	voiRange?: VOIRange;
	colormap?: Colormap;
	/** The volume says how it lies in the patient, so its slices get L/R, A/P, S/I labels. */
	oriented?: boolean;
}

export function isComplexDtype(dtype: Dtype): boolean {
	return dtype === "complex64" || dtype === "complex128";
}

export interface VolumeMeta {
	/** x, y, z — voxels. Always exactly three; nothing beyond this is spatial. */
	dims: Point3;
	/** millimetres */
	spacing: Point3;
	/** LPS, default [0, 0, 0] */
	origin?: Point3;
	/**
	 * 9-element direction cosine matrix, row-major, default identity. Its columns
	 * are the LPS directions of the x, y and z axes, as in ITK and SimpleITK's
	 * `GetDirection()`. Giving it also turns the orientation labels on.
	 */
	direction?: number[];

	/** [] for a plain 3D volume. Order is index order — see layout order below. */
	extra: ExtraDim[];

	dtype: Dtype;
	/**
	 * Displayed value = stored value * slope + intercept. Real data only. As in
	 * NIfTI, a slope of 0 means "not set".
	 */
	slope?: number;
	intercept?: number;
	/** In displayed units, i.e. after slope and intercept. Keyed by representation: phase is fixed (-pi, pi], magnitude is not. */
	valueRanges: Partial<Record<Representation, VOIRange>>;
}

export const DEFAULT_DIRECTION: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/**
 * One index per extra dimension, keyed by ExtraDim.name. Exactly one 3D
 * volume is displayed at a time — `extra: []` volumes pass `{}`.
 */
export type Selection = Record<string, number>;

/**
 * Canonical, stable serialization of a Selection: axis names sorted, so two
 * selections with the same content produce the same key regardless of key
 * insertion order. Used by VolumeCache and Prefetcher.
 */
export function selectionKey(sel: Selection): string {
	const names = Object.keys(sel).sort();
	return names.map((n) => `${n}=${sel[n]}`).join("&");
}

/** True when sel has an entry for every extra dim and no index is out of range. */
export function isValidSelection(meta: VolumeMeta, sel: Selection): boolean {
	for (const dim of meta.extra) {
		const idx = sel[dim.name];
		if (idx === undefined || idx < 0 || idx >= dim.size) return false;
	}
	return true;
}

/** The all-zero selection for a volume's extra dims — the initial/default position. */
export function defaultSelection(meta: VolumeMeta): Selection {
	const sel: Selection = {};
	for (const dim of meta.extra) sel[dim.name] = 0;
	return sel;
}

// ─── Viewport / layout ──────────────────────────────────────────────────────

export type ViewportOrientation = "axial" | "coronal" | "sagittal";
export type ViewportType = ViewportOrientation | "3d";

/** Hard ceiling of four cells; no presets that imply arbitrary grids. */
export type LayoutPreset = "single" | "mpr" | "mpr+3d";

/** Every preset the Layout menu can offer, in menu order. */
export const LAYOUT_PRESETS = [
	"single",
	"mpr",
	"mpr+3d",
] as const satisfies readonly LayoutPreset[];

export const LAYOUT_PRESET_LABELS: Record<LayoutPreset, string> = {
	single: "Single",
	mpr: "MPR",
	"mpr+3d": "MPR + 3D",
};

export function isLayoutPreset(value: unknown): value is LayoutPreset {
	return (LAYOUT_PRESETS as readonly string[]).includes(value as string);
}

export interface LayoutRow {
	viewports: ViewportType[];
}

export interface CustomLayout {
	rows: LayoutRow[];
}

export type LayoutConfig = LayoutPreset | CustomLayout;

// ─── Tools ──────────────────────────────────────────────────────────────────

export type ManipulationToolName =
	"WindowLevel" | "Pan" | "Zoom" | "StackScroll" | "TrackballRotate";

export type AnnotationToolName =
	| "Length"
	| "Height"
	| "Angle"
	| "CobbAngle"
	| "Probe"
	| "DragProbe"
	| "RectangleROI"
	| "EllipticalROI"
	| "CircleROI"
	| "Bidirectional"
	| "ArrowAnnotate"
	| "PlanarFreehandROI"
	| "SplineROI";

export type ToolName = ManipulationToolName | AnnotationToolName;

/**
 * The tool bound to the primary mouse button, as the toolbar names it. One id
 * space covers both toolbar groups because they are one radio set at the
 * binding level: picking a measure tool takes the primary button away from the
 * manipulation tool.
 */
export type PrimaryToolId =
	| "pan"
	| "zoom"
	| "wwwc"
	| "scroll"
	| "length"
	| "angle"
	| "rect-roi"
	| "ellipse-roi"
	| "probe";

/** Manipulation group, in toolbar order. Exclusive radio set. */
export const MANIPULATION_TOOL_IDS = [
	"pan",
	"zoom",
	"wwwc",
	"scroll",
] as const satisfies readonly PrimaryToolId[];

/** Measure group, in toolbar order. Selecting one makes it the primary-button tool. */
export const MEASURE_TOOL_IDS = [
	"length",
	"angle",
	"rect-roi",
	"ellipse-roi",
	"probe",
] as const satisfies readonly PrimaryToolId[];

export function isMeasureTool(id: PrimaryToolId): boolean {
	return (MEASURE_TOOL_IDS as readonly string[]).includes(id);
}

/** Cornerstone tool name behind each toolbar id. */
export const PRIMARY_TOOL_NAMES: Record<PrimaryToolId, ToolName> = {
	pan: "Pan",
	zoom: "Zoom",
	wwwc: "WindowLevel",
	scroll: "StackScroll",
	length: "Length",
	angle: "Angle",
	"rect-roi": "RectangleROI",
	"ellipse-roi": "EllipticalROI",
	probe: "Probe",
};

/** The toolbar id of a manipulation tool. */
export function primaryToolFor(name: ManipulationToolName): PrimaryToolId {
	return (
		MANIPULATION_TOOL_IDS.find((id) => PRIMARY_TOOL_NAMES[id] === name) ??
		"wwwc"
	);
}

/** Human labels for the toolbar buttons and their `title`/`aria-label`. */
export const PRIMARY_TOOL_LABELS: Record<PrimaryToolId, string> = {
	pan: "Pan",
	zoom: "Zoom",
	wwwc: "Window/level",
	scroll: "Slice scroll",
	length: "Length",
	angle: "Angle",
	"rect-roi": "Rectangle ROI",
	"ellipse-roi": "Ellipse ROI",
	probe: "Probe",
};

export type MouseButton = "left" | "middle" | "right";

/** A mouse button, or the scroll wheel — everything a manipulation tool can bind to. */
export type MouseInput = MouseButton | "wheel";

export interface MouseToolBinding {
	toolName: ManipulationToolName;
	mouseButton: MouseInput;
}

/**
 * Factory default binding, one per manipulation tool (bijective — every input
 * used exactly once). Shared by core (`ToolBinding.ts`) and the toolbar's
 * bindings menu/legend so both agree on what "default" means.
 */
export const DEFAULT_MOUSE_BINDINGS: MouseToolBinding[] = [
	{ toolName: "WindowLevel", mouseButton: "left" },
	{ toolName: "Pan", mouseButton: "middle" },
	{ toolName: "Zoom", mouseButton: "right" },
	{ toolName: "StackScroll", mouseButton: "wheel" },
];

export interface ToolConfig {
	bindings?: MouseToolBinding[];
	activeAnnotations?: AnnotationToolName[];
}

// ─── Comparison links ─────────────────────────────────────────────

/**
 * Per-property policy between the primary and comparison viewport of a cell:
 *
 * - `linked` — the two hold the same value; a change to either drives the other.
 * - `offset` — the difference captured when the policy was set is preserved; a
 *   change to either side keeps that stored diff ("same window, different
 *   level"; "same phase of two series").
 * - `free`  — no coupling.
 */
export type LinkPolicy = "linked" | "offset" | "free";

export interface Links {
	/**
	 * Two operational states from the UI's side: `offset` (locked — the diff
	 * captured when locked is preserved) or `free` (unlocked — independent).
	 * `linked` remains valid only for restoring older saved state.
	 */
	camera: LinkPolicy;
	voi: LinkPolicy;
	/** One entry per extra dim, by name. Axes present on only one side are `free`. */
	axes: Record<string, LinkPolicy>;
}

/** Axis names common to both metas — the only ones whose link policy can be changed. */
export function linkableAxes(
	primary: Pick<VolumeMeta, "extra">,
	comparison: Pick<VolumeMeta, "extra">,
): string[] {
	const b = new Set(comparison.extra.map((d) => d.name));
	return primary.extra.filter((d) => b.has(d.name)).map((d) => d.name);
}

/**
 * The default link policy for a fresh comparison: camera and voi start
 * `offset` (locked, zero offset — see `LinkManager.initPolicy`); a
 * `time`-named axis also defaults to `offset` (the `timeDiff` behaviour — two
 * series held a constant number of frames apart), other axes default
 * `linked`. An axis present on only one side is `free` and cannot be changed.
 * Representation is not a link property — it is always synced while a
 * comparison is active, unconditionally.
 */
export function defaultLinks(
	primary: Pick<VolumeMeta, "extra">,
	comparison: Pick<VolumeMeta, "extra">,
): Links {
	const common = new Set(linkableAxes(primary, comparison));
	const axes: Record<string, LinkPolicy> = {};
	const seen = new Set<string>();
	for (const dim of [...primary.extra, ...comparison.extra]) {
		if (seen.has(dim.name)) continue;
		seen.add(dim.name);
		if (!common.has(dim.name)) axes[dim.name] = "free";
		else axes[dim.name] = isTimeAxis(dim.name) ? "offset" : "linked";
	}
	return { camera: "offset", voi: "offset", axes };
}

// ─── Camera ─────────────────────────────────────────────────────────────────

export interface CameraState {
	position?: Point3;
	focalPoint?: Point3;
	viewUp?: Point3;
	viewPlaneNormal?: Point3;
	parallelScale?: number;
}
