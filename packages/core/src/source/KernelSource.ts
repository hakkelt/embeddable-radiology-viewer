import {
	type Dtype,
	isComplexDtype,
	isValidSelection,
	type Representation,
	type VolumeMeta,
} from "../model/types";
import type { KernelComm } from "./KernelComm";
import type { GetSlabRequest, VolumeSource } from "./VolumeSource";

function realViewFor(dtype: Dtype, buf: ArrayBuffer): ArrayBufferView {
	switch (dtype) {
		case "uint8":
			return new Uint8Array(buf);
		case "int16":
			return new Int16Array(buf);
		case "uint16":
			return new Uint16Array(buf);
		default:
			// float32, and the real projection of any complex dtype
			return new Float32Array(buf);
	}
}

/**
 * A volume whose bytes live in a Python/Julia kernel and are fetched lazily,
 * one slab at a time, over a {@link KernelComm}. This is the `embed=False` /
 * `embed="preview"` path from the phase-5 API — nothing is resident in the
 * page, so an arbitrarily large hypervolume is viewable as long as the kernel
 * is alive.
 *
 * Wire protocol (JSON payloads, binary in `buffers`):
 * - `{ op: "getMeta" }` -> `{ meta: VolumeMeta }`
 * - `{ op: "getSlab", sel, z?, repr?, level? }` -> `{}` + one buffer, the
 *   raw little-endian samples for that slab in the meta's dtype (or Float32
 *   when `repr` was applied kernel-side).
 */
export class KernelSource implements VolumeSource {
	readonly kind = "kernel";
	readonly deliversComplex: boolean;

	private readonly comm: KernelComm;
	private meta: VolumeMeta | null;
	private metaPromise: Promise<VolumeMeta> | null = null;

	/**
	 * @param comm             transport to the kernel
	 * @param deliversComplex  true when the kernel ships raw complex samples
	 *                         (representation switching stays client-side and
	 *                         survives export); false when it applies `repr`
	 *                         itself and returns a real projection.
	 * @param meta             optional pre-fetched metadata, to skip the first
	 *                         round trip (the widget already has it).
	 */
	constructor(comm: KernelComm, deliversComplex: boolean, meta?: VolumeMeta) {
		this.comm = comm;
		this.deliversComplex = deliversComplex;
		this.meta = meta ?? null;
	}

	getMeta(): Promise<VolumeMeta> {
		if (this.meta) return Promise.resolve(this.meta);
		if (!this.metaPromise) {
			this.metaPromise = this.comm
				.request({ op: "getMeta" })
				.then((res) => {
					const meta = res.data.meta as VolumeMeta | undefined;
					if (!meta) throw new Error("kernel getMeta returned no meta");
					this.meta = meta;
					return meta;
				})
				.catch((err) => {
					// Do not cache a transient failure — the next call must retry
					// rather than replay this rejection forever.
					this.metaPromise = null;
					throw err;
				});
		}
		return this.metaPromise;
	}

	async getSlab(req: GetSlabRequest): Promise<ArrayBufferView> {
		const meta = await this.getMeta();
		if (meta.extra.length > 0 && !isValidSelection(meta, req.sel)) {
			throw new Error(
				`Unknown or out-of-range selection: ${JSON.stringify(req.sel)}`,
			);
		}

		const payload: Record<string, unknown> = { op: "getSlab", sel: req.sel };
		if (req.z !== undefined) payload.z = req.z;
		if (req.level !== undefined) payload.level = req.level;
		// Only ask the kernel to project when it is the one holding real data.
		const repr: Representation | undefined = req.repr ?? "magnitude";
		if (!this.deliversComplex) payload.repr = repr;

		const res = await this.comm.request(payload, { signal: req.signal });
		const buf = res.buffers[0];
		if (!buf) throw new Error("kernel getSlab returned no buffer");

		if (!this.deliversComplex) return new Float32Array(buf); // kernel-side projection
		if (isComplexDtype(meta.dtype)) return new Float32Array(buf); // interleaved [re, im, ...]
		return realViewFor(meta.dtype, buf);
	}
}
