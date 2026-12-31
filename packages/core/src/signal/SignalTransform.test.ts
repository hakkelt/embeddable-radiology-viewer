import { describe, expect, it } from "vitest";
import {
	dequantizeComplex,
	project,
	quantizeComplex,
	rescale,
} from "./SignalTransform.js";

describe("SignalTransform.project", () => {
	const samples = new Float32Array([3, 4, -1, 0, 0, -2]); // 3 complex samples

	it("real / imaginary are the interleaved halves", () => {
		expect(Array.from(project(samples, "real"))).toEqual([3, -1, 0]);
		expect(Array.from(project(samples, "imaginary"))).toEqual([4, 0, -2]);
	});

	it("magnitude is sqrt(re^2 + im^2)", () => {
		const mag = project(samples, "magnitude");
		expect(mag[0]).toBeCloseTo(5); // 3-4-5 triangle
		expect(mag[1]).toBeCloseTo(1);
		expect(mag[2]).toBeCloseTo(2);
	});

	it("logMagnitude is log1p(magnitude)", () => {
		const log = project(samples, "logMagnitude");
		expect(log[0]).toBeCloseTo(Math.log1p(5));
	});

	it("phase is atan2(im, re) and stays within (-pi, pi]", () => {
		const phase = project(samples, "phase");
		expect(phase[0]).toBeCloseTo(Math.atan2(4, 3));
		// dst is Float32Array, so results carry float32 rounding relative to
		// Math.atan2's double precision — tolerance must cover that, not just fp noise.
		for (const p of phase) {
			expect(p).toBeGreaterThan(-Math.PI - 1e-6);
			expect(p).toBeLessThanOrEqual(Math.PI + 1e-6);
		}
	});

	it("output has half the length of interleaved input", () => {
		expect(project(samples, "magnitude").length).toBe(samples.length / 2);
	});
});

describe("quantizeComplex / dequantizeComplex", () => {
	it("shares one scale across re and im so error is isotropic", () => {
		const samples = new Float32Array([100, -50, 25, 75]);
		const { data, scale } = quantizeComplex(samples);
		const back = dequantizeComplex(data, scale);
		for (let i = 0; i < samples.length; i++) {
			expect(back[i]).toBeCloseTo(samples[i], 0); // within one quantization step
		}
	});

	it("an all-zero volume does not divide by zero", () => {
		const { data, scale } = quantizeComplex(new Float32Array(4));
		expect(scale).toBe(1);
		expect(Array.from(data)).toEqual([0, 0, 0, 0]);
	});
});

describe("rescale", () => {
	it("applies slope and intercept", () => {
		const out = rescale(new Int16Array([0, 100, 1024]), 2, -1024);
		expect(Array.from(out)).toEqual([-1024, -824, 1024]);
	});

	it("copies nothing when there is nothing to apply", () => {
		const samples = new Int16Array([1, 2]);
		expect(rescale(samples)).toBe(samples);
		expect(rescale(samples, 0, 0)).toBe(samples); // a slope of 0 is "not set"
	});
});
