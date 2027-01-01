import {
	type ExtraDim,
	findTimeAxis,
	isTimeAxis,
	type VolumeMeta,
} from "@kvaderjs/core";

export interface AxisSelectorSpec {
	name: string;
	size: number;
	labels?: string[];
	unit?: string;
}

export interface DimensionsPlan {
	/** One control per non-time axis, in declared order. Empty for `extra: []`. */
	selectors: AxisSelectorSpec[];
	/** The one axis that arms the player, if any. */
	player: AxisSelectorSpec | undefined;
}

/**
 * Pure decision logic behind the toolbar's generated Dimensions group — kept
 * separate from rendering so the zero-config regression (no dims -> no
 * controls) is a plain unit test, not a DOM test.
 *
 * `time`, matched case-insensitively, is the one reserved name: the first
 * such axis (declaration order) arms the Playback group instead of getting a
 * plain selector. Every other axis — including a second `time`-named one,
 * which is documented behaviour, not a silent choice — gets a compact
 * number-input selector.
 */
export function planDimensions(
	meta: Pick<VolumeMeta, "extra">,
): DimensionsPlan {
	const timeAxis = findTimeAxis(meta.extra as ExtraDim[]);
	const selectors = meta.extra
		.filter((d) => d !== timeAxis)
		.map((d) => ({
			name: d.name,
			size: d.size,
			labels: d.labels,
			unit: d.unit,
		}));
	return {
		selectors,
		player: timeAxis
			? {
					name: timeAxis.name,
					size: timeAxis.size,
					labels: timeAxis.labels,
					unit: timeAxis.unit,
				}
			: undefined,
	};
}

export function isZeroConfig(meta: Pick<VolumeMeta, "extra">): boolean {
	return meta.extra.length === 0;
}

export { isTimeAxis };
