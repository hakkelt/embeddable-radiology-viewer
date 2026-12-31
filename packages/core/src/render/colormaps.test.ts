import { expect, it } from "vitest";
import { colormapPoints } from "./colormaps.js";

it("the cyclic map joins up at its ends and is darkest in the middle", () => {
	const points = colormapPoints("cyclic");
	const at = (i: number) => points.slice(i * 4, i * 4 + 4);
	const count = points.length / 4;
	expect(count).toBe(33);
	expect(at(0)[0]).toBe(0);
	expect(at(count - 1)[0]).toBe(1);
	expect(at(0).slice(1)).toEqual(at(count - 1).slice(1));

	const sums = Array.from({ length: count }, (_, i) =>
		at(i)
			.slice(1)
			.reduce((a, b) => a + b),
	);
	expect(sums.indexOf(Math.min(...sums))).toBe(16);
});
