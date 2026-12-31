import { describe, expect, it, vi } from "vitest";
import type { VolumeMeta } from "../model/types.js";
import type { KernelComm, KernelResponse } from "./KernelComm.js";
import { KernelSource } from "./KernelSource.js";

const realMeta: VolumeMeta = {
	dims: [2, 2, 2],
	spacing: [1, 1, 1],
	extra: [{ name: "time", size: 3 }],
	dtype: "uint16",
	valueRanges: { magnitude: { lower: 0, upper: 100 } },
};

function comm(
	handler: (p: Record<string, unknown>) => KernelResponse,
): KernelComm {
	return { request: vi.fn(async (p) => handler(p)) };
}

describe("KernelSource", () => {
	it("fetches meta once and caches it", async () => {
		const c = comm(() => ({ data: { meta: realMeta }, buffers: [] }));
		const src = new KernelSource(c, false);
		await src.getMeta();
		await src.getMeta();
		expect(c.request).toHaveBeenCalledTimes(1);
	});

	it("retries getMeta after a transient failure instead of caching the rejection", async () => {
		let calls = 0;
		const c: KernelComm = {
			request: vi.fn(async () => {
				calls++;
				if (calls === 1) throw new Error("kernel busy");
				return { data: { meta: realMeta }, buffers: [] };
			}),
		};
		const src = new KernelSource(c, false);
		await expect(src.getMeta()).rejects.toThrow("kernel busy");
		expect(await src.getMeta()).toEqual(realMeta);
	});

	it("skips the meta round trip when meta is supplied", async () => {
		const c = comm(() => {
			throw new Error("should not be called");
		});
		const src = new KernelSource(c, false, realMeta);
		expect(await src.getMeta()).toBe(realMeta);
	});

	it("asks the kernel to project when it does not deliver complex", async () => {
		const seen: Record<string, unknown>[] = [];
		const c = comm((p) => {
			seen.push(p);
			return { data: {}, buffers: [new Float32Array([1, 2, 3, 4]).buffer] };
		});
		const src = new KernelSource(c, false, realMeta);
		const slab = await src.getSlab({ sel: { time: 1 }, z: 0, repr: "phase" });
		expect(slab).toBeInstanceOf(Float32Array);
		expect(seen[0]).toMatchObject({
			op: "getSlab",
			sel: { time: 1 },
			z: 0,
			repr: "phase",
		});
	});

	it("returns interleaved Float32 and omits repr when it delivers complex", async () => {
		const seen: Record<string, unknown>[] = [];
		const c = comm((p) => {
			seen.push(p);
			return { data: {}, buffers: [new Float32Array([1, 0, 0, 1]).buffer] };
		});
		const complexMeta: VolumeMeta = { ...realMeta, dtype: "complex64" };
		const src = new KernelSource(c, true, complexMeta);
		const slab = await src.getSlab({ sel: { time: 0 }, repr: "magnitude" });
		expect(slab).toBeInstanceOf(Float32Array);
		expect(seen[0]).not.toHaveProperty("repr");
	});

	it("rejects an out-of-range selection before hitting the wire", async () => {
		const c = comm(() => ({ data: { meta: realMeta }, buffers: [] }));
		const src = new KernelSource(c, false, realMeta);
		await expect(src.getSlab({ sel: { time: 9 } })).rejects.toThrow(
			/out-of-range/,
		);
	});

	it("throws when the kernel returns no buffer", async () => {
		const c = comm(() => ({ data: {}, buffers: [] }));
		const src = new KernelSource(c, false, realMeta);
		await expect(src.getSlab({ sel: { time: 0 } })).rejects.toThrow(
			/no buffer/,
		);
	});
});
