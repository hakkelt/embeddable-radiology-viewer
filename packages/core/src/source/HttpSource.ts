import {
	type Dtype,
	isComplexDtype,
	isValidSelection,
	type Representation,
	type Selection,
	type VolumeMeta,
} from "../model/types";
import type { GetSlabRequest, VolumeSource } from "./VolumeSource";

/** One flat typed-array view over `buf`, matching the volume's on-wire dtype. */
function realViewFor(dtype: Dtype, buf: ArrayBuffer): ArrayBufferView {
	switch (dtype) {
		case "uint8":
			return new Uint8Array(buf);
		case "int16":
			return new Int16Array(buf);
		case "uint16":
			return new Uint16Array(buf);
		default:
			// float32, and any complex dtype the server projected server-side
			return new Float32Array(buf);
	}
}

/**
 * Namespaced query string for one slab: `sel.<axis>=<index>` per extra dim,
 * plus `z`, `repr` and `level` when set. Axis names are taken from the
 * `Selection` as-is — the server rejects an unknown name with a 400 rather
 * than silently returning index 0.
 */
function slabQuery(
	sel: Selection,
	z: GetSlabRequest["z"],
	repr: Representation | undefined,
	level: number | undefined,
): string {
	const q = new URLSearchParams();
	for (const axis of Object.keys(sel).sort())
		q.set(`sel.${axis}`, String(sel[axis]));
	if (z !== undefined)
		q.set("z", Array.isArray(z) ? `${z[0]}-${z[1]}` : String(z));
	if (repr !== undefined) q.set("repr", repr);
	if (level !== undefined) q.set("level", String(level));
	return q.toString();
}

export interface HttpSourceOptions {
	/**
	 * true: the server ships raw complex samples (`repr` is not sent, the
	 * client projects and export keeps every representation). false: the
	 * server applies `repr` and returns a Float32 projection. Must match how
	 * the volume is actually stored server-side.
	 */
	deliversComplex: boolean;
	/** Passed through to every `fetch` (auth headers, credentials mode, …). */
	fetchInit?: RequestInit;
	/** Test seam; defaults to the global `fetch`. */
	fetchImpl?: typeof fetch;
}

/**
 * A volume served by an HTTP backend (`packages/server` is the reference
 * implementation). Lazy: nothing is resident, each `getSlab` is one request,
 * so an arbitrarily large hypervolume is viewable while the server is up.
 *
 *   GET  /v1/volumes/{id}                 -> VolumeMeta (JSON)
 *   GET  /v1/volumes/{id}/slab?sel.<axis>=<i>&z=<n>|<a>-<b>&repr=<r>&level=<l>
 *                                         -> application/octet-stream, little-endian
 *   HEAD /v1/volumes/{id}/slab?...        -> Content-Length, for client-side budgeting
 *
 * The `Prefetcher`'s tiers map onto request priority: `req.priority` is sent
 * as a `Priority` header and, for browsers that honour it, `fetch`'s own
 * `priority` hint, so tier-1 slabs are not stuck behind a tail of tier-3
 * prefetches on the same connection.
 */
export class HttpSource implements VolumeSource {
	readonly kind = "http";
	readonly deliversComplex: boolean;

	private readonly base: string;
	private readonly volumeId: string;
	private readonly fetchImpl: typeof fetch;
	private readonly fetchInit: RequestInit;

	private meta: VolumeMeta | null = null;
	private metaPromise: Promise<VolumeMeta> | null = null;

	constructor(baseUrl: string, volumeId: string, opts: HttpSourceOptions) {
		this.base = baseUrl.replace(/\/$/, "");
		this.volumeId = encodeURIComponent(volumeId);
		this.deliversComplex = opts.deliversComplex;
		this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
		this.fetchInit = opts.fetchInit ?? {};
	}

	private get metaUrl(): string {
		return `${this.base}/v1/volumes/${this.volumeId}`;
	}

	private slabUrl(query: string): string {
		return `${this.metaUrl}/slab?${query}`;
	}

	getMeta(): Promise<VolumeMeta> {
		if (this.meta) return Promise.resolve(this.meta);
		if (!this.metaPromise) {
			this.metaPromise = this.fetchImpl(this.metaUrl, this.fetchInit)
				.then(async (res) => {
					if (!res.ok)
						throw new Error(
							`GET ${this.metaUrl} -> ${res.status} ${res.statusText}`,
						);
					const meta = (await res.json()) as VolumeMeta;
					this.meta = meta;
					return meta;
				})
				.catch((err) => {
					// A transient failure must not be replayed forever — the next
					// call retries (same contract as KernelSource.getMeta).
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

		// Only ask the server to project when it is the one holding real data.
		const repr = this.deliversComplex ? undefined : (req.repr ?? "magnitude");
		const url = this.slabUrl(slabQuery(req.sel, req.z, repr, req.level));

		const init: RequestInit & { priority?: "high" | "low" | "auto" } = {
			...this.fetchInit,
			signal: req.signal,
		};
		if (req.priority !== undefined) {
			init.headers = {
				...this.fetchInit.headers,
				Priority: String(req.priority),
			};
			init.priority = req.priority <= 1 ? "high" : "low";
		}

		const res = await this.fetchImpl(url, init);
		if (!res.ok)
			throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
		const buf = await res.arrayBuffer();

		if (!this.deliversComplex) return new Float32Array(buf); // server-side projection
		if (isComplexDtype(meta.dtype)) return new Float32Array(buf); // interleaved [re, im, ...]
		return realViewFor(meta.dtype, buf);
	}

	/** `Content-Length` of a slab without downloading it — for client-side budgeting. */
	async slabByteLength(req: GetSlabRequest): Promise<number | null> {
		const meta = await this.getMeta();
		const repr = this.deliversComplex ? undefined : (req.repr ?? "magnitude");
		const url = this.slabUrl(slabQuery(req.sel, req.z, repr, req.level));
		void meta;
		const res = await this.fetchImpl(url, {
			...this.fetchInit,
			method: "HEAD",
			signal: req.signal,
		});
		if (!res.ok) return null;
		const len = res.headers.get("Content-Length");
		return len === null ? null : Number(len);
	}
}
