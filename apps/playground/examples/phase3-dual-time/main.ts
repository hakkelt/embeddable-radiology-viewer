import "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import { inlineSourceFromTyped, type VolumeMeta } from "@volview/core";
import type { VolumeViewerElement } from "@volview/ui";

const DIMS = { x: 32, y: 32, z: 24 };
const TIME = 12;

/** A ball orbiting the centre; `phase` shifts where in the orbit t=0 sits. */
function series(phase: number): Uint16Array {
	const voxels = DIMS.x * DIMS.y * DIMS.z;
	const out = new Uint16Array(voxels * TIME);
	for (let t = 0; t < TIME; t++) {
		const ang = ((t + phase) / TIME) * Math.PI * 2;
		const bx = Math.cos(ang) * 0.4;
		const by = Math.sin(ang) * 0.4;
		for (let z = 0; z < DIMS.z; z++) {
			const cz = (z / (DIMS.z - 1)) * 2 - 1;
			for (let y = 0; y < DIMS.y; y++) {
				const cy = (y / (DIMS.y - 1)) * 2 - 1;
				for (let x = 0; x < DIMS.x; x++) {
					const cx = (x / (DIMS.x - 1)) * 2 - 1;
					const d = Math.sqrt((cx - bx) ** 2 + (cy - by) ** 2 + cz ** 2);
					out[t * voxels + z * DIMS.x * DIMS.y + y * DIMS.x + x] =
						d < 0.26 ? 1400 : 120;
				}
			}
		}
	}
	return out;
}

const meta: VolumeMeta = {
	dims: [DIMS.x, DIMS.y, DIMS.z],
	spacing: [1, 1, 1],
	extra: [{ name: "time", size: TIME }],
	dtype: "uint16",
	valueRanges: { magnitude: { lower: 0, upper: 1600 } },
};

const status = document.getElementById("status")!;
const viewer = document.getElementById("viewer") as VolumeViewerElement;

const ready = viewer
	.setSource(inlineSourceFromTyped(meta, series(0)))
	.then(() => viewer.setComparisonSource(inlineSourceFromTyped(meta, series(3))))
	.then(() => {
		status.textContent =
			"two time series in a split — the t₂ slider drives the comparison series; the ↔ time button locks the frame gap.";
		(window as unknown as Record<string, unknown>).__PHASE3_READY__ = true;
	})
	.catch((err: unknown) => {
		status.textContent = `error: ${String(err)}`;
		console.error(err);
	});

(window as unknown as Record<string, unknown>).__viewer = viewer;

installHarness({ ready, viewers: () => [viewer], legacyFlag: "__PHASE3_READY__" });
