import { describe, expect, it } from "vitest";
import type { CameraState } from "../model/types.js";
import {
	applyCameraDiff,
	applyVoiDiff,
	cameraDiff,
	camerasClose,
	invertCameraDiff,
	invertVoiDiff,
	noCameraDiff,
	resolveAxisIndex,
	voiClose,
	voiDiff,
} from "./linkMath.js";

describe("linkMath — VOI", () => {
	it("voiDiff / applyVoiDiff round-trip", () => {
		const primary = { lower: 0, upper: 100 };
		const comparison = { lower: 20, upper: 140 };
		const diff = voiDiff(comparison, primary);
		expect(diff).toEqual({ lower: 20, upper: 40 });
		expect(applyVoiDiff(primary, diff)).toEqual(comparison);
		expect(applyVoiDiff(comparison, invertVoiDiff(diff))).toEqual(primary);
	});
});

describe("linkMath — camera", () => {
	const primary: CameraState = {
		position: [0, 0, 10],
		focalPoint: [0, 0, 0],
		viewUp: [0, 1, 0],
		viewPlaneNormal: [0, 0, 1],
		parallelScale: 2,
	};
	const comparison: CameraState = {
		position: [1, 0, 20],
		focalPoint: [1, 0, 0],
		viewUp: [0, 1, 0],
		viewPlaneNormal: [0, 0, 1],
		parallelScale: 4,
	};

	it("cameraDiff then applyCameraDiff reconstructs the comparison camera", () => {
		const diff = cameraDiff(comparison, primary);
		const back = applyCameraDiff(primary, diff);
		expect(back.position).toEqual([1, 0, 20]);
		expect(back.focalPoint).toEqual([1, 0, 0]);
		expect(back.parallelScale).toBeCloseTo(4);
	});

	it("no difference leaves the camera untouched", () => {
		expect(applyCameraDiff(primary, noCameraDiff())).toEqual(primary);
		expect(applyCameraDiff(primary, cameraDiff(primary, primary))).toEqual(
			primary,
		);
	});

	// Turned about z by 30° and then about x by 50°, as two 3D views may be.
	const [c, s, d, t] = [
		Math.cos(Math.PI / 6),
		Math.sin(Math.PI / 6),
		Math.cos((5 * Math.PI) / 18),
		Math.sin((5 * Math.PI) / 18),
	];
	const turned: CameraState = {
		position: [5, 5 - 10 * t, 10 * d],
		focalPoint: [5, 5, 0],
		viewUp: [-s, c * d, c * t],
		viewPlaneNormal: [0, -t, d],
		parallelScale: 3,
	};

	it("keeps the difference in orientation, from either side", () => {
		const diff = cameraDiff(turned, primary);
		expect(camerasClose(applyCameraDiff(primary, diff), turned)).toBe(true);
		expect(
			camerasClose(applyCameraDiff(turned, invertCameraDiff(diff)), primary),
		).toBe(true);
	});

	it("stays a proper camera when the first one turns afterwards", () => {
		const moved: CameraState = {
			...primary,
			position: [10, 0, 0],
			viewPlaneNormal: [1, 0, 0],
		};
		const { viewUp, viewPlaneNormal, position, focalPoint } = applyCameraDiff(
			moved,
			cameraDiff(turned, primary),
		) as Required<CameraState>;
		const dot = (p: number[], q: number[]) =>
			p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
		expect(dot(viewUp, viewUp)).toBeCloseTo(1);
		expect(dot(viewPlaneNormal, viewPlaneNormal)).toBeCloseTo(1);
		expect(dot(viewUp, viewPlaneNormal)).toBeCloseTo(0);
		for (const i of [0, 1, 2])
			expect(position[i] - focalPoint[i]).toBeCloseTo(10 * viewPlaneNormal[i]);
	});
});

describe("linkMath — equality guards", () => {
	const cam: CameraState = {
		position: [0, 0, 10],
		focalPoint: [0, 0, 0],
		viewUp: [0, 1, 0],
		viewPlaneNormal: [0, 0, 1],
		parallelScale: 2,
	};

	it("camerasClose tolerates sub-epsilon drift, rejects real moves", () => {
		expect(camerasClose(cam, { ...cam, position: [0, 0, 10 + 1e-9] })).toBe(
			true,
		);
		expect(camerasClose(cam, { ...cam, position: [0, 0, 10.01] })).toBe(false);
	});

	it("voiClose likewise", () => {
		expect(
			voiClose({ lower: 0, upper: 100 }, { lower: 1e-9, upper: 100 }),
		).toBe(true);
		expect(voiClose({ lower: 0, upper: 100 }, { lower: 0, upper: 101 })).toBe(
			false,
		);
	});
});

describe("linkMath — axis index", () => {
	it("linked mirrors the primary index, clamped to the comparison size", () => {
		expect(resolveAxisIndex("linked", 3, 0, 8)).toBe(3);
		expect(resolveAxisIndex("linked", 12, 0, 8)).toBe(7);
	});

	it("offset preserves the captured gap", () => {
		expect(resolveAxisIndex("offset", 2, 3, 10)).toBe(5);
		expect(resolveAxisIndex("offset", 9, 3, 10)).toBe(9); // clamped
	});

	it("free yields nothing", () => {
		expect(resolveAxisIndex("free", 4, 0, 8)).toBeUndefined();
	});
});
