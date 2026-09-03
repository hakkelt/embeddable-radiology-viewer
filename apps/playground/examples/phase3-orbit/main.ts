import "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import { inlineSourceFromTyped, type VolumeMeta } from "@volview/core";
import type { VolumeViewerElement } from "@volview/ui";

const DIMS = { x: 40, y: 40, z: 32 };

/** An off-centre ellipsoid — asymmetric so an orbit is visible frame to frame. */
function blob(): Uint16Array {
	const out = new Uint16Array(DIMS.x * DIMS.y * DIMS.z);
	for (let z = 0; z < DIMS.z; z++) {
		const cz = (z / (DIMS.z - 1)) * 2 - 1;
		for (let y = 0; y < DIMS.y; y++) {
			const cy = (y / (DIMS.y - 1)) * 2 - 1;
			for (let x = 0; x < DIMS.x; x++) {
				const cx = (x / (DIMS.x - 1)) * 2 - 1;
				const r = Math.sqrt(
					((cx - 0.25) / 0.7) ** 2 + (cy / 0.35) ** 2 + (cz / 0.55) ** 2,
				);
				out[z * DIMS.x * DIMS.y + y * DIMS.x + x] = r < 1 ? 1400 : 120;
			}
		}
	}
	return out;
}

const meta: VolumeMeta = {
	dims: [DIMS.x, DIMS.y, DIMS.z],
	spacing: [1, 1, 1],
	extra: [],
	dtype: "uint16",
	valueRanges: { magnitude: { lower: 0, upper: 1600 } },
};

const status = document.getElementById("status")!;
const viewer = document.getElementById("viewer") as VolumeViewerElement;
viewer.setLayout("mpr+3d");

const ready = viewer
	.setSource(inlineSourceFromTyped(meta, blob()))
	.then(() => {
		status.textContent =
			"mpr + 3D — Export ▸ orbit ▸ APNG spins the 3D camera one full turn and downloads it.";
		(window as unknown as Record<string, unknown>).__PHASE3_READY__ = true;
	})
	.catch((err: unknown) => {
		status.textContent = `error: ${String(err)}`;
		console.error(err);
	});

(window as unknown as Record<string, unknown>).__viewer = viewer;

installHarness({ ready, viewers: () => [viewer], legacyFlag: "__PHASE3_READY__" });
