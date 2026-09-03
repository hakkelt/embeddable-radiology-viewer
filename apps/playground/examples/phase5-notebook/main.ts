import "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import {
	decodeState,
	encodeState,
	inlineSourceFromTyped,
	type KernelComm,
	KernelSource,
	type ViewerState,
	type VolumeMeta,
} from "@volview/core";
import type { VolumeViewerElement } from "@volview/ui";

/**
 * The two data paths `packages/notebook-py` chooses between, side by side in a
 * plain browser:
 *  - left  — `InlineSource`, the `embed`/`nbconvert` path (bytes resident);
 *  - right — `KernelSource` over a fake in-page `KernelComm`, the `embed=False`
 *    path (slabs fetched lazily, "kernel" is just a closure here).
 * Both are two `<volume-viewer>` elements on one page — the regression guard
 * that would have caught the dataClient2 single-viewer architecture failure.
 * `StateCodec` round-trips the left viewer's state on every interaction.
 */

const DIMS: [number, number, number] = [40, 40, 28];
const ECHOES = 4;

const meta: VolumeMeta = {
	dims: DIMS,
	spacing: [1, 1, 1],
	extra: [
		{
			name: "echo",
			size: ECHOES,
			labels: ["10", "20", "30", "40"],
			unit: "ms",
		},
	],
	dtype: "uint16",
	valueRanges: { magnitude: { lower: 0, upper: 1600 } },
};

const [X, Y, Z] = DIMS;

/** One ball per echo, radius shrinking with echo index (T2 decay-ish). F-order buffer. */
function hyperVolume(): Uint16Array {
	const out = new Uint16Array(X * Y * Z * ECHOES);
	for (let e = 0; e < ECHOES; e++) {
		const r = 0.42 - e * 0.07;
		for (let z = 0; z < Z; z++) {
			const cz = (z / (Z - 1)) * 2 - 1;
			for (let y = 0; y < Y; y++) {
				const cy = (y / (Y - 1)) * 2 - 1;
				for (let x = 0; x < X; x++) {
					const cx = (x / (X - 1)) * 2 - 1;
					const d = Math.sqrt(cx * cx + cy * cy + cz * cz);
					out[x + X * (y + Y * (z + Z * e))] = d < r ? 1400 : 120;
				}
			}
		}
	}
	return out;
}

const buffer = hyperVolume();
const log = document.getElementById("log")!;
const write = (m: string) => {
	log.textContent = `${m}\n${log.textContent}`
		.split("\n")
		.slice(0, 40)
		.join("\n");
};

// ─── left: inline ──────────────────────────────────────────────────────────
const a = document.getElementById("a") as VolumeViewerElement;
a.setLayout("single");
a.addEventListener("vv-state-change", (e) => {
	const state = (e as CustomEvent<ViewerState>).detail;
	const round = decodeState(encodeState(state));
	write(
		`state: echo=${state.selection.echo ?? "-"} repr=${state.representation} ` +
			`| StateCodec round-trip ${JSON.stringify(round) === JSON.stringify(state) ? "ok" : "MISMATCH"}`,
	);
});
const readyA = a.setSource(inlineSourceFromTyped(meta, buffer)).then(() => {
	write("left: InlineSource ready (step the echo selector)");
	(window as unknown as Record<string, unknown>).__A_READY__ = true;
});

// ─── right: fake kernel ────────────────────────────────────────────────────
/** Serves slabs out of the same resident buffer, as a Python kernel would. */
const fakeComm: KernelComm = {
	async request(payload) {
		if (payload.op === "getMeta") return { data: { meta }, buffers: [] };
		const sel = payload.sel as Record<string, number>;
		const e = sel.echo ?? 0;
		const groupStart = X * Y * Z * e;
		// Honour z the way the Python slab server does — one slice, or a range.
		const z = payload.z as number | [number, number] | undefined;
		const [z0, z1] =
			z === undefined ? [0, Z - 1] : Array.isArray(z) ? z : [z, z];
		const start = groupStart + z0 * X * Y;
		const end = groupStart + (z1 + 1) * X * Y;
		// The kernel projects (deliversComplex=false), so hand back Float32.
		const f = Float32Array.from(buffer.subarray(start, end));
		write(`kernel: served echo=${e} z=${z0 === z1 ? z0 : `${z0}-${z1}`}`);
		return { data: {}, buffers: [f.buffer] };
	},
};

const b = document.getElementById("b") as VolumeViewerElement;
b.setLayout("single");
const readyB = b.setSource(new KernelSource(fakeComm, false, meta)).then(() => {
	write("right: KernelSource ready (lazy — watch the slab log)");
	(window as unknown as Record<string, unknown>).__B_READY__ = true;
});

installHarness({ ready: Promise.all([readyA, readyB]).then(() => undefined), viewers: () => [a, b] });
