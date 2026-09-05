import type { Types } from "@cornerstonejs/core";
import type { VOIRange } from "../model/types";
import { voiClose } from "./linkMath";

/**
 * Guarded window/level access on a cornerstone viewport.
 *
 * There are two viewport-coupling engines in the library and they are
 * deliberately separate — `LinkManager` couples a cell's primary and
 * comparison side under a user-chosen policy, while `Block`'s VOI sync couples
 * sibling cells of the same side, always. What they *did* share, and had
 * copied, is the write itself: read the current range, skip when it is already
 * close enough, otherwise set and render. Sharing that here leaves each owner
 * with only its own suppression flag and its own idea of who to write to.
 */
export function readVoiRange(
	viewport: Types.IVolumeViewport | undefined,
): VOIRange | undefined {
	const range = viewport?.getProperties?.()?.voiRange;
	return range &&
		typeof range.lower === "number" &&
		typeof range.upper === "number"
		? { lower: range.lower, upper: range.upper }
		: undefined;
}

/**
 * Write `range` unless the viewport is already showing it. Returns whether it
 * wrote — the no-op guard is what stops a linked pair from bouncing the same
 * value back and forth for the length of a drag.
 */
export function writeVoiRange(
	viewport: Types.IVolumeViewport | undefined,
	range: VOIRange,
): boolean {
	if (!viewport || !("setProperties" in viewport)) return false;
	const current = readVoiRange(viewport);
	if (current && voiClose(current, range)) return false;
	viewport.setProperties({ voiRange: range });
	viewport.render();
	return true;
}
