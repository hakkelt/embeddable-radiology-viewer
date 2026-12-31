import type { CameraState, Point3 } from "../model/types.js";

/** LPS: +x is patient left, +y posterior, +z superior. */
const LETTERS = ["LR", "PA", "SI"] as const;

/** Components smaller than this (about 14 degrees off axis) are left out. */
const MIN_COMPONENT = 0.25;

/** The patient side a direction points to, strongest first: "L", "PL", "SAR". */
export function patientDirection(v: Point3): string {
	const length = Math.hypot(...v) || 1;
	return v
		.map((c, axis) => ({ c: c / length, axis }))
		.filter(({ c }) => Math.abs(c) >= MIN_COMPONENT)
		.sort((a, b) => Math.abs(b.c) - Math.abs(a.c))
		.map(({ c, axis }) => LETTERS[axis][c > 0 ? 0 : 1])
		.join("");
}

export type Edge = "top" | "right" | "bottom" | "left";

/** The patient side at each edge of a slice seen through `camera`. */
export function edgeLabels(camera: CameraState): Record<Edge, string> | null {
	const { viewUp: up, viewPlaneNormal: n } = camera;
	if (!up || !n) return null;
	const right: Point3 = [
		up[1] * n[2] - up[2] * n[1],
		up[2] * n[0] - up[0] * n[2],
		up[0] * n[1] - up[1] * n[0],
	];
	const opposite = (v: Point3) => v.map((c) => -c) as Point3;
	return {
		top: patientDirection(up),
		right: patientDirection(right),
		bottom: patientDirection(opposite(up)),
		left: patientDirection(opposite(right)),
	};
}
