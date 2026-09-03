import "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import { inlineSourceFromTyped, type VolumeMeta } from "@volview/core";
import type { VolumeViewerElement } from "@volview/ui";

const DIMS = { x: 40, y: 40, z: 28 };
const TIME = 16;

/** A ball orbiting the volume centre — one 3D frame per timepoint. */
function timeSeries(): Uint16Array {
	const voxels = DIMS.x * DIMS.y * DIMS.z;
	const out = new Uint16Array(voxels * TIME);
	for (let t = 0; t < TIME; t++) {
		const ang = (t / TIME) * Math.PI * 2;
		const bx = Math.cos(ang) * 0.45;
		const by = Math.sin(ang) * 0.45;
		for (let z = 0; z < DIMS.z; z++) {
			const cz = (z / (DIMS.z - 1)) * 2 - 1;
			for (let y = 0; y < DIMS.y; y++) {
				const cy = (y / (DIMS.y - 1)) * 2 - 1;
				for (let x = 0; x < DIMS.x; x++) {
					const cx = (x / (DIMS.x - 1)) * 2 - 1;
					const d = Math.sqrt(
						(cx - bx) ** 2 + (cy - by) ** 2 + cz ** 2,
					);
					const g =
						t * voxels + z * DIMS.x * DIMS.y + y * DIMS.x + x;
					out[g] = d < 0.28 ? 1400 : 120;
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

const source = inlineSourceFromTyped(meta, timeSeries());
const status = document.getElementById("status")!;
const viewer = document.getElementById("viewer") as VolumeViewerElement;

viewer.addEventListener("vv-recording-complete", (e) => {
	const { format, blob } = (
		e as CustomEvent<{ format: string; blob: Blob }>
	).detail;
	status.textContent = `export done (${format}) — file downloaded`;
	(window as unknown as Record<string, unknown>).__LAST_RECORDING__ = {
		format,
		size: blob.size,
	};
});

(window as unknown as Record<string, unknown>).__viewer = viewer;

const ready = viewer
	.setSource(source)
	.then(() => {
		status.textContent =
			"time series — hit ▶ to play; set fps/loop; Export ▸ time ▸ APNG to record a turn.";
		(window as unknown as Record<string, unknown>).__PHASE3_READY__ = true;
	})
	.catch((err: unknown) => {
		status.textContent = `error: ${String(err)}`;
		console.error(err);
	});

installHarness({ ready, viewers: () => [viewer], legacyFlag: "__PHASE3_READY__" });
