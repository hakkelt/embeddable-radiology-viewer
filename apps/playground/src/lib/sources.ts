import {
	type GetSlabRequest,
	type KernelComm,
	KernelSource,
	type VolumeMeta,
	type VolumeSource,
} from "@volview/core";
import { markRequestAborted, recordRequest } from "./harness";
import { type FixtureName, fixture } from "./volumes";

/**
 * Sources the e2e suite drives that are not plain inline data: a controllable
 * wrapper that logs and delays every request, and a fake kernel that answers
 * from the same fixture arrays. Dev/example code only.
 */

/**
 * Prefetcher tier from a request's priority. The convention `Prefetcher` uses
 * is "lower is sooner", with 0 for the slab actually on screen.
 */
function tierOf(req: GetSlabRequest): number {
	const priority = req.priority ?? 0;
	return priority <= 0 ? 1 : priority === 1 ? 2 : 3;
}

function describe(req: GetSlabRequest): string {
	const sel = Object.entries(req.sel)
		.map(([k, v]) => `${k}=${v}`)
		.sort()
		.join(",");
	const z = req.z === undefined ? "all" : String(req.z);
	return `${sel || "-"}|z=${z}|${req.repr ?? "magnitude"}|level=${req.level ?? 0}`;
}

export interface ControllableOptions {
	/** Milliseconds every slab request waits before it resolves. */
	delayMs?: number;
	/**
	 * Max slab requests in flight at once. `1` makes the source strictly
	 * serial, so even cornerstone's eager whole-volume streaming cannot outrun
	 * playback — the case the stall-don't-skip assertion needs.
	 */
	concurrency?: number;
	/**
	 * Hold every slab whose `sel.time` exceeds this index until `releaseGate()`
	 * is called. Deterministically makes far frames unavailable — the
	 * stall-don't-skip assertion arms playback into the gate, checks it waits,
	 * then releases.
	 */
	gateAboveFrame?: number;
}

/**
 * Wraps any source so the suite can see and slow down its traffic: every
 * request lands in `window.__volview.probes.requestLog()` with its tier, and
 * an aborted request is marked rather than dropped, which is what §12's
 * "tier 1 is never aborted" assertions read.
 */
export class ControllableSource implements VolumeSource {
	readonly kind: VolumeSource["kind"];
	readonly deliversComplex: boolean;
	readonly pyramidLevels?: number;

	private seq = 0;
	private active = 0;
	private readonly waiters: (() => void)[] = [];
	private gateOpen = false;
	private readonly gateWaiters: (() => void)[] = [];

	/** Release every slab held by `gateAboveFrame` and stop gating. */
	releaseGate(): void {
		this.gateOpen = true;
		for (const w of this.gateWaiters.splice(0)) w();
	}

	private async passGate(req: GetSlabRequest): Promise<void> {
		const limit = this.opts.gateAboveFrame;
		if (limit === undefined || this.gateOpen) return;
		const time = req.sel.time;
		if (typeof time !== "number" || time <= limit) return;
		// A generous timeout backstops the manual release so a page that never
		// calls `releaseGate()` (or cornerstone's own eager whole-volume load)
		// does not hang forever.
		await new Promise<void>((resolve) => {
			this.gateWaiters.push(resolve);
			setTimeout(resolve, 20_000);
		});
	}

	constructor(
		private readonly inner: VolumeSource,
		private readonly opts: ControllableOptions = {},
	) {
		this.kind = inner.kind;
		this.deliversComplex = inner.deliversComplex;
		this.pyramidLevels = inner.pyramidLevels;
	}

	private async acquire(): Promise<void> {
		const limit = this.opts.concurrency ?? Number.POSITIVE_INFINITY;
		if (this.active < limit) {
			this.active++;
			return;
		}
		await new Promise<void>((resolve) => this.waiters.push(resolve));
		this.active++;
	}

	private release(): void {
		this.active--;
		this.waiters.shift()?.();
	}

	getMeta(): Promise<VolumeMeta> {
		return this.inner.getMeta();
	}

	async getSlab(req: GetSlabRequest): Promise<ArrayBufferView> {
		const id = `${++this.seq}:${describe(req)}`;
		recordRequest(id, tierOf(req));

		await this.passGate(req);
		await this.acquire();
		try {
			const delay = this.opts.delayMs ?? 0;
			if (delay > 0) {
				await new Promise<void>((resolve, reject) => {
					const timer = setTimeout(resolve, delay);
					req.signal?.addEventListener("abort", () => {
						clearTimeout(timer);
						markRequestAborted(id);
						reject(new DOMException("Aborted", "AbortError"));
					});
				});
			} else if (req.signal?.aborted) {
				markRequestAborted(id);
				throw new DOMException("Aborted", "AbortError");
			}

			return await this.inner.getSlab(req);
		} finally {
			this.release();
		}
	}
}

/** Kernel-side projection of interleaved [re, im, …] samples. */
function project(interleaved: Float32Array, repr: string): Float32Array {
	const out = new Float32Array(interleaved.length / 2);
	for (let i = 0; i < out.length; i++) {
		const re = interleaved[2 * i];
		const im = interleaved[2 * i + 1];
		switch (repr) {
			case "real":
				out[i] = re;
				break;
			case "imaginary":
				out[i] = im;
				break;
			case "phase":
				out[i] = Math.atan2(im, re);
				break;
			case "logMagnitude":
				out[i] = Math.log(Math.hypot(re, im) + 1e-12);
				break;
			default:
				out[i] = Math.hypot(re, im);
		}
	}
	return out;
}

/**
 * A `KernelComm` answering from a fixture array — the same wire shape the
 * notebook widget speaks, without a kernel. `transport-parity.spec.ts` uses it
 * to prove nothing above the source interface knows the transport.
 */
export function fixtureKernelComm(
	name: FixtureName,
	opts: { delayMs?: number } = {},
): KernelComm {
	const { meta, data } = fixture(name);
	const perVolume = meta.dims[0] * meta.dims[1] * meta.dims[2];
	const components = meta.dtype.startsWith("complex") ? 2 : 1;

	const groupIndex = (sel: Record<string, number>): number => {
		let index = 0;
		let stride = 1;
		for (const dim of meta.extra) {
			index += (sel[dim.name] ?? 0) * stride;
			stride *= dim.size;
		}
		return index;
	};

	return {
		async request(payload) {
			if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
			if (payload.op === "getMeta") return { data: { meta }, buffers: [] };
			if (payload.op !== "getSlab")
				throw new Error(
					`fixtureKernelComm: unsupported op ${String(payload.op)}`,
				);

			const sel = (payload.sel ?? {}) as Record<string, number>;
			const group = groupIndex(sel);
			const start = group * perVolume * components;
			let slab = data.subarray(start, start + perVolume * components);

			const z = payload.z as number | [number, number] | undefined;
			if (z !== undefined) {
				const perSlice = meta.dims[0] * meta.dims[1] * components;
				const [z0, z1] = Array.isArray(z) ? z : [z, z];
				slab = slab.subarray(z0 * perSlice, (z1 + 1) * perSlice);
			}

			// A kernel that does not ship complex samples applies `repr` itself and
			// sends float32 — the same contract `_widget.py` implements. For a real
			// volume that projection is just a widening to float32.
			const projected =
				components === 2
					? project(
							slab as Float32Array,
							(payload.repr as string) ?? "magnitude",
						)
					: Float32Array.from(slab);

			// A real kernel sends bytes, not a view into the page's own array.
			return { data: {}, buffers: [projected.buffer as ArrayBuffer] };
		},
	};
}

/**
 * The fake kernel projects server-side (`deliversComplex: false`) — the same
 * choice `volview`'s Python widget makes for a large complex volume, and the
 * one that exercises the `repr=` round trip over the comm.
 */
export function fixtureKernelSource(
	name: FixtureName,
	opts: { delayMs?: number } = {},
): KernelSource {
	const { meta } = fixture(name);
	return new KernelSource(fixtureKernelComm(name, opts), false, meta);
}
