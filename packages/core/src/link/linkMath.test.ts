import { describe, expect, it } from "vitest";
import type { CameraState } from "../model/types.js";
import {
	applyCameraDiff,
	cameraDiff,
	camerasClose,
	identityCameraDiff,
	resolveAxisIndex,
	resolveCamera,
	resolveVoi,
	voiClose,
	voiDiff,
} from "./linkMath.js";

describe("linkMath — VOI", () => {
	it("voiDiff / applyVoiDiff round-trip", () => {
		const primary = { lower: 0, upper: 100 };
		const comparison = { lower: 20, upper: 140 };
		const diff = voiDiff(comparison, primary);
		expect(diff).toEqual({ lower: 20, upper: 40 });
		expect(resolveVoi("offset", primary, diff)).toEqual(comparison);
	});

	it("linked ignores the stored diff; free yields nothing", () => {
		const primary = { lower: 5, upper: 50 };
		const diff = { lower: 99, upper: 99 };
		expect(resolveVoi("linked", primary, diff)).toEqual(primary);
		expect(resolveVoi("free", primary, diff)).toBeUndefined();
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

	it("the identity diff leaves the camera untouched under offset", () => {
		expect(resolveCamera("offset", primary, identityCameraDiff())).toEqual({
			...primary,
		});
	});

	it("free yields nothing", () => {
		expect(
			resolveCamera("free", primary, identityCameraDiff()),
		).toBeUndefined();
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
