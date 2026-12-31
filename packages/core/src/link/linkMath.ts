import type {
	CameraState,
	LinkPolicy,
	Point3,
	VOIRange,
} from "../model/types.js";

/**
 * Pure arithmetic behind {@link LinkManager}. Kept free of cornerstone and the
 * DOM so the three-state policy — `linked`, `offset`, `free` — and the
 * stored-diff maths are covered by a plain unit test.
 *
 * The camera decomposition (position/focalPoint additive, the orientation
 * vectors and parallelScale multiplicative) is ported verbatim from the
 * earlier `SyncManager`, which took it from dataClient2's CameraSyncLogic.
 */

function replaceNaN(n: number): number {
	return Number.isFinite(n) ? n : 0;
}

export function addPoint3(
	a: Point3 | undefined,
	b: Point3 | undefined,
): Point3 | undefined {
	if (!a || !b) return undefined;
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subPoint3(
	a: Point3 | undefined,
	b: Point3 | undefined,
): Point3 | undefined {
	if (!a || !b) return undefined;
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function mulPoint3(
	a: Point3 | undefined,
	b: Point3 | undefined,
): Point3 | undefined {
	if (!a || !b) return undefined;
	return [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
}

export function divPoint3(
	a: Point3 | undefined,
	b: Point3 | undefined,
): Point3 | undefined {
	if (!a || !b) return undefined;
	return [
		replaceNaN(a[0] / b[0]),
		replaceNaN(a[1] / b[1]),
		replaceNaN(a[2] / b[2]),
	];
}

const IDENTITY_VEC: Point3 = [1, 1, 1];
const ZERO_VEC: Point3 = [0, 0, 0];

/** The no-difference camera diff — additive parts zero, multiplicative parts one. */
export function identityCameraDiff(): CameraState {
	return {
		position: ZERO_VEC,
		focalPoint: ZERO_VEC,
		viewUp: IDENTITY_VEC,
		viewPlaneNormal: IDENTITY_VEC,
		parallelScale: 1,
	};
}

/** `comparison` minus `primary`, in the decomposition described above. */
export function cameraDiff(
	comparison: CameraState,
	primary: CameraState,
): CameraState {
	return {
		position: subPoint3(comparison.position, primary.position),
		focalPoint: subPoint3(comparison.focalPoint, primary.focalPoint),
		viewUp: divPoint3(comparison.viewUp, primary.viewUp),
		viewPlaneNormal: divPoint3(
			comparison.viewPlaneNormal,
			primary.viewPlaneNormal,
		),
		parallelScale:
			comparison.parallelScale != null && primary.parallelScale != null
				? replaceNaN(comparison.parallelScale / primary.parallelScale)
				: undefined,
	};
}

/** `primary` plus `diff` — the inverse of {@link cameraDiff}. */
export function applyCameraDiff(
	primary: CameraState,
	diff: CameraState,
): CameraState {
	return {
		position: addPoint3(primary.position, diff.position),
		focalPoint: addPoint3(primary.focalPoint, diff.focalPoint),
		viewUp: mulPoint3(primary.viewUp, diff.viewUp),
		viewPlaneNormal: mulPoint3(primary.viewPlaneNormal, diff.viewPlaneNormal),
		parallelScale:
			primary.parallelScale != null && diff.parallelScale != null
				? primary.parallelScale * diff.parallelScale
				: primary.parallelScale,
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

/**
 * The comparison-side value implied by the primary value and a policy.
 * `free` returns `undefined` — the caller leaves the comparison side alone.
 */
export function resolveVoi(
	policy: LinkPolicy,
	primary: VOIRange,
	diff: VOIRange,
): VOIRange | undefined {
	if (policy === "free") return undefined;
	return policy === "linked" ? { ...primary } : applyVoiDiff(primary, diff);
}

export function resolveCamera(
	policy: LinkPolicy,
	primary: CameraState,
	diff: CameraState,
): CameraState | undefined {
	if (policy === "free") return undefined;
	return policy === "linked" ? { ...primary } : applyCameraDiff(primary, diff);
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
