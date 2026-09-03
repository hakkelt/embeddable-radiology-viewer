import "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import { inlineSourceFromTyped, type VolumeMeta } from "@volview/core";
import type { VolumeViewerElement } from "@volview/ui";

const DIMS = { x: 64, y: 64, z: 48 };

/** A ball of radius `radius` at value `inside`, everything else `outside`. */
function ball(radius: number, inside: number, outside: number): Uint16Array {
	const out = new Uint16Array(DIMS.x * DIMS.y * DIMS.z);
	for (let z = 0; z < DIMS.z; z++) {
		const cz = (z / (DIMS.z - 1)) * 2 - 1;
		for (let y = 0; y < DIMS.y; y++) {
			const cy = (y / (DIMS.y - 1)) * 2 - 1;
			for (let x = 0; x < DIMS.x; x++) {
				const cx = (x / (DIMS.x - 1)) * 2 - 1;
				const r = Math.sqrt(cx * cx + cy * cy + cz * cz);
				out[z * DIMS.x * DIMS.y + y * DIMS.x + x] =
					r < radius ? inside : outside;
			}
		}
	}
	return out;
}

function meta(): VolumeMeta {
	return {
		dims: [DIMS.x, DIMS.y, DIMS.z],
		spacing: [1, 1, 1],
		extra: [],
		dtype: "uint16",
		valueRanges: { magnitude: { lower: 0, upper: 1600 } },
	};
}

// "pre": small dim lesion.  "post": larger, brighter — so a window/level change
// on one side is obviously different from the other until VOI is linked.
const pre = inlineSourceFromTyped(meta(), ball(0.35, 900, 200));
const post = inlineSourceFromTyped(meta(), ball(0.5, 1400, 200));

const status = document.getElementById("status")!;
const viewer = document.getElementById("viewer") as VolumeViewerElement;

const ready = viewer
	.setSource(pre)
	.then(() => viewer.setComparisonSource(post))
	.then(() => {
		status.textContent =
			"compare split active — drag the divider; camera + VOI linked by default. Toggle links in the Compare group.";
		(window as unknown as Record<string, unknown>).__PHASE2_READY__ = true;
	})
	.catch((err: unknown) => {
		status.textContent = `error: ${String(err)}`;
		console.error(err);
	});

installHarness({ ready, viewers: () => [viewer], legacyFlag: "__PHASE2_READY__" });
