import "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import { inlineSourceFromTyped, type VolumeMeta } from "@volview/core";
import type { VolumeViewerElement } from "@volview/ui";

const DIMS = { x: 32, y: 32, z: 24 };
const ECHO = 4;

/** A ball whose brightness decays with echo index; `bright` scales the whole series. */
function echoSeries(bright: number): Uint16Array {
	const voxels = DIMS.x * DIMS.y * DIMS.z;
	const out = new Uint16Array(voxels * ECHO);
	for (let e = 0; e < ECHO; e++) {
		const decay = Math.exp(-e / 2);
		for (let z = 0; z < DIMS.z; z++) {
			const cz = (z / (DIMS.z - 1)) * 2 - 1;
			for (let y = 0; y < DIMS.y; y++) {
				const cy = (y / (DIMS.y - 1)) * 2 - 1;
				for (let x = 0; x < DIMS.x; x++) {
					const cx = (x / (DIMS.x - 1)) * 2 - 1;
					const r = Math.sqrt(cx * cx + cy * cy + cz * cz);
					const g = e * voxels + z * DIMS.x * DIMS.y + y * DIMS.x + x;
					out[g] = r < 0.6 ? Math.round(bright * decay) : 150;
				}
			}
		}
	}
	return out;
}

function meta(): VolumeMeta {
	return {
		dims: [DIMS.x, DIMS.y, DIMS.z],
		spacing: [1, 1, 1],
		extra: [
			{
				name: "echo",
				size: ECHO,
				unit: "ms",
				labels: ["10", "20", "30", "40"],
			},
		],
		dtype: "uint16",
		valueRanges: { magnitude: { lower: 0, upper: 1600 } },
	};
}

const left = inlineSourceFromTyped(meta(), echoSeries(1400));
const right = inlineSourceFromTyped(meta(), echoSeries(900));

const status = document.getElementById("status")!;
const viewer = document.getElementById("viewer") as VolumeViewerElement;

const ready = viewer
	.setSource(left)
	.then(() => viewer.setComparisonSource(right))
	.then(() => {
		status.textContent =
			"echo axis linked by default — step the echo selector and both sides move together. Cycle the echo link button to offset/free.";
		(window as unknown as Record<string, unknown>).__PHASE2_READY__ = true;
	})
	.catch((err: unknown) => {
		status.textContent = `error: ${String(err)}`;
		console.error(err);
	});

installHarness({ ready, viewers: () => [viewer], legacyFlag: "__PHASE2_READY__" });
