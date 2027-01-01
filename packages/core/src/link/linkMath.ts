import type {
	CameraState,
	LinkPolicy,
	Point3,
	VOIRange,
} from "../model/types.js";

/**
 * Pure arithmetic behind {@link LinkManager}. Kept free of cornerstone and the
 * DOM so that it is covered by a plain unit test.
 */

/** Nine numbers, row by row. */
type Mat3 = readonly number[];

/** How the comparison camera stands relative to the primary one. */
export interface CameraDiff {
	/** Added to the focal point, in world coordinates. */
	shift: Point3;
	/** Turns the primary's orientation into the comparison's. */
	rotation: Mat3;
	/** Ratio of the distances between the camera and its focal point. */
	distance: number;
	/** Ratio of the parallel scales. */
	zoom: number;
}

const NO_ROTATION: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

const add = (a: Point3, b: Point3): Point3 => [
	a[0] + b[0],
	a[1] + b[1],
	a[2] + b[2],
];
const sub = (a: Point3, b: Point3): Point3 => [
	a[0] - b[0],
	a[1] - b[1],
	a[2] - b[2],
];
const scale = (a: Point3, by: number): Point3 => [
	a[0] * by,
	a[1] * by,
	a[2] * by,
];
const rotate = (m: Mat3, v: Point3): Point3 => [
	m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
	m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
	m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
const transpose = (m: Mat3): Mat3 => [
	...[m[0], m[3], m[6]],
	...[m[1], m[4], m[7]],
	...[m[2], m[5], m[8]],
];

/** `a / b`, or 1 where that says nothing. */
function ratio(a: number | undefined, b: number | undefined): number {
	return a && b ? a / b : 1;
}

function reach(camera: CameraState): number | undefined {
	return camera.position && camera.focalPoint
		? Math.hypot(...sub(camera.position, camera.focalPoint))
		: undefined;
}

/** The rotation between two cameras. */
function turn(from: CameraState, to: CameraState): Mat3 {
	const { viewUp: u, viewPlaneNormal: n } = from;
	const { viewUp: v, viewPlaneNormal: m } = to;
	if (!u || !n || !v || !m) return NO_ROTATION;
	// Equal but for rounding: slices stay exactly parallel.
	if (pointsClose(u, v) && pointsClose(n, m)) return NO_ROTATION;
	const cross = (a: Point3, b: Point3): Point3 => [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	];
	const [r, s] = [cross(u, n), cross(v, m)];
	return [0, 1, 2].flatMap((i) =>
		[0, 1, 2].map((j) => s[i] * r[j] + v[i] * u[j] + m[i] * n[j]),
	);
}

/** Two cameras that agree. */
export function noCameraDiff(): CameraDiff {
	return { shift: [0, 0, 0], rotation: NO_ROTATION, distance: 1, zoom: 1 };
}

/** What {@link applyCameraDiff} needs to turn `primary` into `comparison`. */
export function cameraDiff(
	comparison: CameraState,
	primary: CameraState,
): CameraDiff {
	return {
		shift:
			comparison.focalPoint && primary.focalPoint
				? sub(comparison.focalPoint, primary.focalPoint)
				: [0, 0, 0],
		rotation: turn(primary, comparison),
		distance: ratio(reach(comparison), reach(primary)),
		zoom: ratio(comparison.parallelScale, primary.parallelScale),
	};
}

/** The comparison camera, from the primary one. */
export function applyCameraDiff(
	camera: CameraState,
	{ shift, rotation, distance, zoom }: CameraDiff,
): CameraState {
	const { position, focalPoint, viewUp, viewPlaneNormal, parallelScale } =
		camera;
	const focus = focalPoint && add(focalPoint, shift);
	return {
		position:
			position && focalPoint && focus
				? add(
						focus,
						scale(rotate(rotation, sub(position, focalPoint)), distance),
					)
				: position,
		focalPoint: focus,
		viewUp: viewUp && rotate(rotation, viewUp),
		viewPlaneNormal: viewPlaneNormal && rotate(rotation, viewPlaneNormal),
		parallelScale: parallelScale && parallelScale * zoom,
	};
}

/** The same difference, seen from the comparison side. */
export function invertCameraDiff(diff: CameraDiff): CameraDiff {
	return {
		shift: scale(diff.shift, -1),
		rotation: transpose(diff.rotation),
		distance: 1 / diff.distance,
		zoom: 1 / diff.zoom,
	};
}

export function voiDiff(comparison: VOIRange, primary: VOIRange): VOIRange {
	return {
		lower: comparison.lower - primary.lower,
		upper: comparison.upper - primary.upper,
	};
}

export function applyVoiDiff(primary: VOIRange, diff: VOIRange): VOIRange {
	return {
		lower: primary.lower + diff.lower,
		upper: primary.upper + diff.upper,
	};
}

/** The same difference, seen from the comparison side. */
export function invertVoiDiff(diff: VOIRange): VOIRange {
	return { lower: -diff.lower, upper: -diff.upper };
}

const EPS = 1e-6;

function pointsClose(a: Point3 | undefined, b: Point3 | undefined): boolean {
	if (!a || !b) return a === b;
	return (
		Math.abs(a[0] - b[0]) < EPS &&
		Math.abs(a[1] - b[1]) < EPS &&
		Math.abs(a[2] - b[2]) < EPS
	);
}

/** True when two cameras agree within a small epsilon on every field we sync. */
export function camerasClose(a: CameraState, b: CameraState): boolean {
	return (
		pointsClose(a.position, b.position) &&
		pointsClose(a.focalPoint, b.focalPoint) &&
		pointsClose(a.viewUp, b.viewUp) &&
		pointsClose(a.viewPlaneNormal, b.viewPlaneNormal) &&
		Math.abs((a.parallelScale ?? 0) - (b.parallelScale ?? 0)) < EPS
	);
}

/** Two cameras that differ in the slice at most. */
export function sameFraming(a: CameraState, b: CameraState): boolean {
	const { viewPlaneNormal: n, focalPoint: f } = a;
	if (!n || !f || !b.focalPoint) return false;
	const [x, y, z] = sub(f, b.focalPoint);
	const depth = x * n[0] + y * n[1] + z * n[2];
	return (
		pointsClose(f, add(b.focalPoint, scale(n, depth))) &&
		pointsClose(n, b.viewPlaneNormal) &&
		pointsClose(a.viewUp, b.viewUp) &&
		Math.abs((a.parallelScale ?? 0) - (b.parallelScale ?? 0)) < EPS
	);
}

export function voiClose(a: VOIRange, b: VOIRange): boolean {
	return Math.abs(a.lower - b.lower) < EPS && Math.abs(a.upper - b.upper) < EPS;
}

/**
 * The comparison-side axis index implied by the primary index. Clamped into
 * `[0, comparisonSize)`. `free` returns `undefined`.
 */
export function resolveAxisIndex(
	policy: LinkPolicy,
	primaryIndex: number,
	offset: number,
	comparisonSize: number,
): number | undefined {
	if (policy === "free") return undefined;
	const raw = policy === "linked" ? primaryIndex : primaryIndex + offset;
	return Math.max(0, Math.min(comparisonSize - 1, Math.round(raw)));
}
