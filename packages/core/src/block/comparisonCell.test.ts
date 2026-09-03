import { describe, expect, it } from "vitest";
import {
	clampDivider,
	clipPaths,
	DIVIDER_MAX,
	DIVIDER_MIN,
} from "./ComparisonCell";

describe("clampDivider", () => {
	it("clamps to the [5, 95] limits (dataClient2 q-splitter parity)", () => {
		expect(clampDivider(0)).toBe(DIVIDER_MIN);
		expect(clampDivider(100)).toBe(DIVIDER_MAX);
		expect(clampDivider(42)).toBe(42);
	});
});

describe("clipPaths", () => {
	it("primary keeps the left band, comparison the right, complementary at the divider", () => {
		expect(clipPaths(30)).toEqual({
			primary: "inset(0 70% 0 0)",
			comparison: "inset(0 0 0 30%)",
		});
	});

	it("applies the clamp", () => {
		expect(clipPaths(200)).toEqual({
			primary: "inset(0 5% 0 0)",
			comparison: "inset(0 0 0 95%)",
		});
	});
});
