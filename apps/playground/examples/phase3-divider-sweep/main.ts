import "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import { inlineSourceFromTyped, type VolumeMeta } from "@volview/core";
import type { VolumeViewerElement } from "@volview/ui";

const DIMS = { x: 64, y: 64, z: 48 };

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

const meta: VolumeMeta = {
	dims: [DIMS.x, DIMS.y, DIMS.z],
	spacing: [1, 1, 1],
	extra: [],
	dtype: "uint16",
	valueRanges: { magnitude: { lower: 0, upper: 1600 } },
};

const pre = inlineSourceFromTyped(meta, ball(0.35, 900, 200));
const post = inlineSourceFromTyped(meta, ball(0.5, 1400, 200));

const status = document.getElementById("status")!;
const viewer = document.getElementById("viewer") as VolumeViewerElement;

viewer.addEventListener("vv-recording-complete", (e) => {
	const { format, blob } = (
		e as CustomEvent<{ format: string; blob: Blob }>
	).detail;
	status.textContent = `divider sweep exported (${format}) — file downloaded`;
	(window as unknown as Record<string, unknown>).__LAST_RECORDING__ = {
		format,
		size: blob.size,
	};
});

(window as unknown as Record<string, unknown>).__viewer = viewer;

const ready = viewer
	.setSource(pre)
	.then(() => viewer.setComparisonSource(post))
	.then(() => {
		status.textContent =
			"compare split — Export ▸ divider ▸ APNG sweeps the divider edge-to-edge and downloads it.";
		(window as unknown as Record<string, unknown>).__PHASE3_READY__ = true;
	})
	.catch((err: unknown) => {
		status.textContent = `error: ${String(err)}`;
		console.error(err);
	});

installHarness({ ready, viewers: () => [viewer], legacyFlag: "__PHASE3_READY__" });
