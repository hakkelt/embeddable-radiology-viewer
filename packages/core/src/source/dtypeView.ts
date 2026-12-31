import type { Dtype } from "../model/types.js";

/**
 * One flat typed-array view over `buf` matching a volume's on-wire real dtype.
 * Shared by every source that receives raw slab bytes (`HttpSource`,
 * `KernelSource`): complex samples and server-/kernel-side projections always
 * arrive as Float32, so those callers special-case them before reaching here.
 */
export function realViewFor(dtype: Dtype, buf: ArrayBuffer): ArrayBufferView {
	switch (dtype) {
		case "uint8":
			return new Uint8Array(buf);
		case "int16":
			return new Int16Array(buf);
		case "uint16":
			return new Uint16Array(buf);
		default:
			return new Float32Array(buf);
	}
}
