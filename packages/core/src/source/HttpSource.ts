import type { VolumeMeta } from "../model/types";
import type { GetSlabRequest, VolumeSource } from "./VolumeSource";

/**
 * Phase 6 stub. Maps `getSlab` onto
 * `GET /v1/volumes/{id}/slab?sel.<axis>=<index>&z=...&repr=...&level=...`
 * (see docs/IMPLEMENTATION_PLAN.md phase 6). Written now, alongside
 * InlineSource and KernelSource, so `VolumeSource` is exercised by more than
 * one implementation from the start.
 */
export class HttpSource implements VolumeSource {
	readonly kind = "http";
	readonly deliversComplex: boolean;

	constructor(
		private readonly baseUrl: string,
		private readonly volumeId: string,
		deliversComplex: boolean,
	) {
		this.deliversComplex = deliversComplex;
		void this.baseUrl;
		void this.volumeId;
	}

	getMeta(): Promise<VolumeMeta> {
		throw new Error(
			"HttpSource is not implemented until phase 6 (server backing).",
		);
	}

	getSlab(_req: GetSlabRequest): Promise<ArrayBufferView> {
		throw new Error(
			"HttpSource is not implemented until phase 6 (server backing).",
		);
	}
}
