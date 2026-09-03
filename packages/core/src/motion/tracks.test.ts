import { describe, expect, it, vi } from "vitest";
import {
	axisTrack,
	orbitTrack,
	sliceTrack,
	splitTrack,
	wrapFrame,
} from "./tracks";

describe("wrapFrame", () => {
	it("wraps in both directions", () => {
		expect(wrapFrame(0, 8)).toBe(0);
		expect(wrapFrame(8, 8)).toBe(0);
		expect(wrapFrame(9, 8)).toBe(1);
		expect(wrapFrame(-1, 8)).toBe(7);
		expect(wrapFrame(5, 0)).toBe(0);
	});
});

describe("axisTrack", () => {
	it("length is the axis size and seek clamps out-of-range indices", () => {
		const apply = vi.fn();
		const t = axisTrack("time", { size: 5, apply });
		expect(t.length).toBe(5);
		t.seek(2);
		t.seek(99);
		t.seek(-3);
		expect(apply.mock.calls.map((c) => c[0])).toEqual([2, 4, 0]);
	});

	it("upcoming reports the next wrapped indices for prefetch", () => {
		const prefetch = vi.fn();
		const t = axisTrack("echo", { size: 4, apply: vi.fn(), prefetch });
		t.upcoming?.(3, 3);
		expect(prefetch).toHaveBeenCalledWith([0, 1, 2]);
	});

	it("has no upcoming when no prefetch hook is given", () => {
		expect(
			axisTrack("t", { size: 3, apply: vi.fn() }).upcoming,
		).toBeUndefined();
	});
});

describe("splitTrack", () => {
	it("sweeps from limit to 100-limit in step increments", () => {
		const apply = vi.fn();
		const t = splitTrack({ stepPercent: 10, limitPercent: 5, apply });
		expect(t.length).toBe(10); // 5,15,25,...,95 -> floor(90/10)+1
		t.seek(0);
		t.seek(9);
		expect(apply.mock.calls[0][0]).toBe(5);
		expect(apply.mock.calls[1][0]).toBe(95);
	});

	it("defaults step to 2 and never overshoots the far limit", () => {
		const apply = vi.fn();
		const t = splitTrack({ limitPercent: 5, apply });
		t.seek(t.length - 1);
		expect(apply.mock.calls.at(-1)?.[0]).toBeLessThanOrEqual(95);
	});
});

describe("orbitTrack", () => {
	it("covers a full turn in stepPercent increments", () => {
		const apply = vi.fn();
		const t = orbitTrack({ stepPercent: 25, apply });
		expect(t.length).toBe(4);
		t.seek(0);
		t.seek(1);
		t.seek(3);
		expect(apply.mock.calls.map((c) => c[0])).toEqual([0, 90, 270]);
	});
});

describe("sliceTrack", () => {
	it("length is the slice count", () => {
		const apply = vi.fn();
		const t = sliceTrack({ count: 12, apply });
		expect(t.length).toBe(12);
		t.seek(11);
		expect(apply).toHaveBeenCalledWith(11);
	});
});
