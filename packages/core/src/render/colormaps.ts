import type { Colormap } from "../model/types.js";

/**
 * matplotlib's `twilight` (CC0), sampled at 33 even steps: dark at 0, the same
 * light colour at -pi and pi, and even brightness steps in between.
 */
const TWILIGHT =
	"e2d9e2d6d7ddc2ced4aac2cc93b4c680a5c37297c16887be6276ba5f64b55e51ad" +
	"5d3da1592a8f511b7745135c3811453014373a113a4a13425f174a741e4f872750" +
	"983550a64550b25652bb6958c27c63c78f72cca287d1b5a1d8c6bdded3d4e2d9e2";

/** `[position, r, g, b, ...]`, everything in [0, 1]. */
export function colormapPoints(colormap: Colormap): number[] {
	if (colormap === "gray") return [0, 0, 0, 0, 1, 1, 1, 1];
	const count = TWILIGHT.length / 6;
	return Array.from({ length: count }, (_, i) => [
		i / (count - 1),
		...[0, 2, 4].map(
			(k) =>
				Number.parseInt(TWILIGHT.slice(i * 6 + k, i * 6 + k + 2), 16) / 255,
		),
	]).flat();
}
