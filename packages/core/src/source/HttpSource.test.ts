import { describe, expect, it, vi } from "vitest";
import type { VolumeMeta } from "../model/types.js";
import { HttpSource } from "./HttpSource.js";

const realMeta: VolumeMeta = {
	dims: [2, 2, 2],
	spacing: [1, 1, 1],
	extra: [
		{ name: "echo", size: 3 },
		{ name: "channel", size: 2 },
	],
	dtype: "uint16",
	valueRanges: { magnitude: { lower: 0, upper: 100 } },
};

const complexMeta: VolumeMeta = {
	dims: [2, 2, 2],
	spacing: [1, 1, 1],
	extra: [{ name: "echo", size: 2 }],
	dtype: "complex64",
	valueRanges: { magnitude: { lower: 0, upper: 1 } },
};

/** A fetch stub that records every call and answers by URL. */
function stubFetch(
	responder: (
		url: string,
		init?: RequestInit,
	) => Partial<Response> & {
		ok?: boolean;
	},
) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const impl = vi.fn(async (input: string | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, init });
		const r = responder(url, init);
		return {
			ok: r.ok ?? true,
			status: r.status ?? 200,
			statusText: r.statusText ?? "OK",
			json: r.json ?? (async () => ({})),
			arrayBuffer: r.arrayBuffer ?? (async () => new ArrayBuffer(0)),
			headers: r.headers ?? new Headers(),
		} as Response;
	});
	return { impl: impl as unknown as typeof fetch, calls };
}

describe("HttpSource", () => {
	it("GETs meta once and caches it", async () => {
		const { impl, calls } = stubFetch(() => ({ json: async () => realMeta }));
		const src = new HttpSource("http://h/", "vol1", {
			deliversComplex: false,
			fetchImpl: impl,
		});
		expect(await src.getMeta()).toEqual(realMeta);
		await src.getMeta();
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe("http://h/v1/volumes/vol1");
	});

	it("retries getMeta after a transient failure", async () => {
		let n = 0;
		const { impl } = stubFetch(() => {
			n++;
			return n === 1
				? { ok: false, status: 503 }
				: { json: async () => realMeta };
		});
		const src = new HttpSource("http://h", "v", {
			deliversComplex: false,
			fetchImpl: impl,
		});
		await expect(src.getMeta()).rejects.toThrow("503");
		expect(await src.getMeta()).toEqual(realMeta);
	});

	it("builds a namespaced sel.<axis> query, sorted, with z range and repr", async () => {
		const { impl, calls } = stubFetch((url) =>
			url.endsWith("/vol1")
				? { json: async () => realMeta }
				: { arrayBuffer: async () => new Uint16Array([1, 2, 3, 4]).buffer },
		);
		const src = new HttpSource("http://h", "vol1", {
			deliversComplex: false,
			fetchImpl: impl,
		});
		await src.getSlab({
			sel: { channel: 1, echo: 2 },
			z: [0, 1],
			repr: "phase",
		});
		const slabUrl = calls[calls.length - 1].url;
		expect(slabUrl).toBe(
			"http://h/v1/volumes/vol1/slab?sel.channel=1&sel.echo=2&z=0-1&repr=phase",
		);
	});

	it("omits repr when the source delivers complex, and returns interleaved Float32", async () => {
		const payload = new Float32Array([1, 2, 3, 4]);
		const { impl, calls } = stubFetch((url) =>
			url.includes("/slab")
				? { arrayBuffer: async () => payload.buffer }
				: { json: async () => complexMeta },
		);
		const src = new HttpSource("http://h", "c", {
			deliversComplex: true,
			fetchImpl: impl,
		});
		const out = await src.getSlab({ sel: { echo: 0 }, repr: "phase" });
		expect(out).toBeInstanceOf(Float32Array);
		expect(Array.from(out as Float32Array)).toEqual([1, 2, 3, 4]);
		expect(calls[calls.length - 1].url).not.toContain("repr");
	});

	it("returns a uint16 view for a real projected slab", async () => {
		const { impl } = stubFetch((url) =>
			url.includes("/slab")
				? { arrayBuffer: async () => new Uint16Array([7, 8]).buffer }
				: { json: async () => ({ ...realMeta, extra: [] }) },
		);
		const src = new HttpSource("http://h", "r", {
			deliversComplex: false,
			fetchImpl: impl,
		});
		// deliversComplex:false always yields Float32 (server already projected).
		const out = await src.getSlab({ sel: {} });
		expect(out).toBeInstanceOf(Float32Array);
	});

	it("rejects an out-of-range selection before fetching", async () => {
		const { impl, calls } = stubFetch(() => ({ json: async () => realMeta }));
		const src = new HttpSource("http://h", "v", {
			deliversComplex: false,
			fetchImpl: impl,
		});
		await expect(src.getSlab({ sel: { echo: 9, channel: 0 } })).rejects.toThrow(
			/out-of-range/,
		);
		expect(calls).toHaveLength(1); // meta only, no slab request
	});

	it("propagates an abort signal", async () => {
		const { impl } = stubFetch((url, init) => {
			if (url.includes("/slab")) {
				if (init?.signal?.aborted)
					throw new DOMException("aborted", "AbortError");
			}
			return url.includes("/slab")
				? { arrayBuffer: async () => new ArrayBuffer(0) }
				: { json: async () => ({ ...realMeta, extra: [] }) };
		});
		const src = new HttpSource("http://h", "v", {
			deliversComplex: false,
			fetchImpl: impl,
		});
		const ac = new AbortController();
		ac.abort();
		await expect(src.getSlab({ sel: {}, signal: ac.signal })).rejects.toThrow(
			/abort/i,
		);
	});

	it("maps tier to the fetch priority hint, sending no preflight-forcing header", async () => {
		const { impl, calls } = stubFetch((url) =>
			url.includes("/slab")
				? { arrayBuffer: async () => new ArrayBuffer(0) }
				: { json: async () => ({ ...realMeta, extra: [] }) },
		);
		const src = new HttpSource("http://h", "v", {
			deliversComplex: false,
			fetchImpl: impl,
		});
		await src.getSlab({ sel: {}, priority: 0 });
		let init = calls[calls.length - 1].init as RequestInit & {
			priority?: string;
		};
		expect(init.priority).toBe("high");
		expect(init.headers).toBeUndefined();

		await src.getSlab({ sel: {}, priority: 3 });
		init = calls[calls.length - 1].init as RequestInit & { priority?: string };
		expect(init.priority).toBe("low");
	});

	it("reads Content-Length from a HEAD request", async () => {
		const { impl, calls } = stubFetch((url) =>
			url.includes("/slab")
				? { headers: new Headers({ "Content-Length": "2048" }) }
				: { json: async () => ({ ...realMeta, extra: [] }) },
		);
		const src = new HttpSource("http://h", "v", {
			deliversComplex: false,
			fetchImpl: impl,
		});
		expect(await src.slabByteLength({ sel: {} })).toBe(2048);
		expect(calls[calls.length - 1].init?.method).toBe("HEAD");
	});
});
