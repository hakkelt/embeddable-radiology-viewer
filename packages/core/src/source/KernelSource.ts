import type { VolumeMeta } from "../model/types";
import type { GetSlabRequest, VolumeSource } from "./VolumeSource";

/**
 * Phase 5 stub. Talks to a live Python/Julia kernel over the anywidget comm
 * protocol. Written now, alongside InlineSource and HttpSource, so
 * `VolumeSource` is exercised by more than one implementation from the start.
 */
export class KernelSource implements VolumeSource {
	readonly kind = "kernel";
	readonly deliversComplex: boolean;

	constructor(_comm: unknown, deliversComplex: boolean) {
		this.deliversComplex = deliversComplex;
	}

	getMeta(): Promise<VolumeMeta> {
		throw new Error(
			"KernelSource is not implemented until phase 5 (Python notebooks).",
		);
	}

	getSlab(_req: GetSlabRequest): Promise<ArrayBufferView> {
		throw new Error(
			"KernelSource is not implemented until phase 5 (Python notebooks).",
		);
	}
}
