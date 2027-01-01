import type {
	LayoutConfig,
	Links,
	Representation,
	Selection,
	VOIRange,
} from "../model/types.js";
import type { LoopMode } from "../motion/tracks.js";
import type { SessionAnnotation } from "../render/ToolBinding.js";

/**
 * A complete, portable snapshot of what a viewer is showing: enough to reopen
 * an exported notebook page with the same window, divider position, link state
 * and measurements the author was looking at. It is also what deep links and undo
 * are built from — both are just "encode now, decode later".
 *
 * Deliberately *not* included: cornerstone camera internals (pose is derived
 * from layout + the volume and is not stable across cornerstone versions).
 */
export interface ViewerState {
	/** Bumped only on a breaking shape change; `migrate()` handles older values. */
	version: 1;
	layout: LayoutConfig;
	/** One index per extra dim; `{}` for a plain 3D volume. */
	selection: Selection;
	representation: Representation;
	/** Window/level of the primary viewport. */
	voi?: VOIRange;
	/**
	 * Divider percent [0, 100] per cell (keyed by cell id) when a comparison
	 * split is active — the divider is independent per viewport, not shared.
	 *
	 * A bare number means "every cell at this position". Cell ids are generated
	 * per block at runtime, so a producer that never saw the block — the
	 * notebook's `view(split=…)`, a hand-written state — has no id to key by;
	 * `getState` always emits the per-cell map.
	 */
	divider?: Record<string, number> | number;
	/** Per-property link policy when a comparison split is active. */
	links?: Links;
	/** Comparison-side selection when it is decoupled from the primary. */
	comparisonSelection?: Selection;
	playback?: { fps: number; loop: LoopMode };
	/**
	 * 3D opacity transfer graph: normalised control points `[x, y]`, both in
	 * [0, 1], sorted by x. Absent when the viewer is on the preset's own curve.
	 */
	opacityCurve?: [number, number][];
	/** 3D preset by name. Absent when the opacity follows the volume's own range. */
	preset3d?: string;
	/** Factor on the 3D opacity, when it is not 1. */
	opacity3d?: number;
	/** Window/level of the comparison side. */
	comparisonVoi?: VOIRange;
	/** Every measurement; values are worked out anew. Absent leaves them alone. */
	annotations?: SessionAnnotation[];
}

const CURRENT_VERSION = 1 as const;

export class StateCodecError extends Error {}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isIndexMap(v: unknown): v is Record<string, number> {
	return (
		isPlainObject(v) &&
		Object.values(v).every((n) => typeof n === "number" && Number.isFinite(n))
	);
}

const REPRESENTATIONS = new Set<Representation>([
	"magnitude",
	"real",
	"imaginary",
	"phase",
	"logMagnitude",
]);

const LOOP_MODES = new Set<LoopMode>(["wrap", "pingpong", "once"]);

const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

function parseSelection(raw: unknown): Selection {
	if (raw === undefined) return {};
	if (!isIndexMap(raw))
		throw new StateCodecError("selection must be a name->index map");
	return raw;
}

function parseRepresentation(raw: unknown): Representation {
	if (raw === undefined) return "magnitude";
	if (!REPRESENTATIONS.has(raw as Representation))
		throw new StateCodecError(`unknown representation: ${String(raw)}`);
	return raw as Representation;
}

function parseVoi(raw: unknown): ViewerState["voi"] {
	if (!isPlainObject(raw)) return undefined;
	const { lower, upper } = raw;
	return typeof lower === "number" && typeof upper === "number"
		? { lower, upper }
		: undefined;
}

function parseDivider(raw: unknown): ViewerState["divider"] {
	if (isIndexMap(raw))
		return Object.fromEntries(
			Object.entries(raw).map(([k, v]) => [k, clamp(v, 100)]),
		);
	// A single number is "every cell here" — see the field's doc comment.
	return typeof raw === "number" && Number.isFinite(raw)
		? clamp(raw, 100)
		: undefined;
}

function isPoint(p: unknown): p is [number, number] {
	return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
}

function parseOpacityCurve(raw: unknown): ViewerState["opacityCurve"] {
	if (!Array.isArray(raw) || raw.length < 2 || !raw.every(isPoint))
		return undefined;
	return raw
		.map(([x, y]): [number, number] => [clamp(x, 1), clamp(y, 1)])
		.sort((a, b) => a[0] - b[0]);
}

function parsePlayback(raw: unknown): ViewerState["playback"] {
	if (!isPlainObject(raw) || typeof raw.fps !== "number") return undefined;
	const loop = raw.loop as LoopMode;
	return LOOP_MODES.has(loop) ? { fps: raw.fps, loop } : undefined;
}

/** Best-effort forward migration of an older/looser value to the current shape. */
export function migrate(raw: unknown): ViewerState {
	if (!isPlainObject(raw)) throw new StateCodecError("state is not an object");

	const version = raw.version;
	if (version !== undefined && version !== CURRENT_VERSION) {
		throw new StateCodecError(`unsupported state version: ${String(version)}`);
	}

	const state: ViewerState = {
		version: CURRENT_VERSION,
		layout: (raw.layout ?? "single") as LayoutConfig,
		selection: parseSelection(raw.selection),
		representation: parseRepresentation(raw.representation),
	};
	// Optional fields that are malformed are dropped, and stay absent.
	const optional: Partial<ViewerState> = {
		voi: parseVoi(raw.voi),
		divider: parseDivider(raw.divider),
		links: isPlainObject(raw.links)
			? (raw.links as unknown as Links)
			: undefined,
		comparisonSelection: isIndexMap(raw.comparisonSelection)
			? raw.comparisonSelection
			: undefined,
		opacityCurve: parseOpacityCurve(raw.opacityCurve),
		playback: parsePlayback(raw.playback),
		preset3d: typeof raw.preset3d === "string" ? raw.preset3d : undefined,
		opacity3d: typeof raw.opacity3d === "number" ? raw.opacity3d : undefined,
		comparisonVoi: parseVoi(raw.comparisonVoi),
		annotations: Array.isArray(raw.annotations)
			? raw.annotations.filter(isPlainObject)
			: undefined,
	};
	for (const [key, value] of Object.entries(optional))
		if (value !== undefined) Object.assign(state, { [key]: value });
	return state;
}

/** State -> compact JSON string. */
export function encodeState(state: ViewerState): string {
	return JSON.stringify({ ...state, version: CURRENT_VERSION });
}

/** JSON string (or already-parsed value) -> validated, migrated state. */
export function decodeState(json: string | unknown): ViewerState {
	const raw = typeof json === "string" ? safeParse(json) : json;
	return migrate(raw);
}

function safeParse(json: string): unknown {
	try {
		return JSON.parse(json);
	} catch (err) {
		throw new StateCodecError(
			`state is not valid JSON: ${(err as Error).message}`,
		);
	}
}

/** URL-safe base64 of the JSON, for deep links (`?s=...`). */
export function encodeStateToParam(state: ViewerState): string {
	const bytes = new TextEncoder().encode(encodeState(state));
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeStateFromParam(param: string): ViewerState {
	const b64 = param.replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(b64);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return decodeState(new TextDecoder().decode(bytes));
}
