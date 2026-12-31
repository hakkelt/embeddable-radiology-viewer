import { describe, expect, it } from "vitest";
import { type ApngFrame, encodeApng } from "./apng.js";

function solidFrame(
	w: number,
	h: number,
	rgba: [number, number, number, number],
): ApngFrame {
	const data = new Uint8Array(w * h * 4);
	for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
	return { data, width: w, height: h };
}

function readChunks(png: Uint8Array): string[] {
	const types: string[] = [];
	let p = 8; // past signature
	const dv = new DataView(png.buffer, png.byteOffset);
	while (p + 8 <= png.length) {
		const len = dv.getUint32(p);
		const type = String.fromCharCode(...png.subarray(p + 4, p + 8));
		types.push(type);
		p += 12 + len;
	}
	return types;
}

describe("encodeApng", () => {
	it("writes a valid PNG signature, IHDR/acTL/IEND and one fcTL per frame", async () => {
		const frames = [
			solidFrame(4, 3, [255, 0, 0, 255]),
			solidFrame(4, 3, [0, 255, 0, 255]),
			solidFrame(4, 3, [0, 0, 255, 255]),
		];
		const png = await encodeApng(frames, { fps: 12 });

		expect(Array.from(png.subarray(0, 8))).toEqual([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		const types = readChunks(png);
		expect(types[0]).toBe("IHDR");
		expect(types[1]).toBe("acTL");
		expect(types.filter((t) => t === "fcTL")).toHaveLength(3);
		expect(types.filter((t) => t === "IDAT")).toHaveLength(1);
		expect(types.filter((t) => t === "fdAT")).toHaveLength(2);
		expect(types.at(-1)).toBe("IEND");
	});

	it("records the frame count and infinite-loop default in acTL", async () => {
		const png = await encodeApng([solidFrame(2, 2, [1, 2, 3, 255])], {
			fps: 10,
		});
		let p = 8;
		const dv = new DataView(png.buffer, png.byteOffset);
		while (String.fromCharCode(...png.subarray(p + 4, p + 8)) !== "acTL")
			p += 12 + dv.getUint32(p);
		expect(dv.getUint32(p + 8)).toBe(1); // num_frames
		expect(dv.getUint32(p + 12)).toBe(0); // num_plays (0 = forever)
	});

	it("plays once when loop is once", async () => {
		const png = await encodeApng([solidFrame(2, 2, [0, 0, 0, 255])], {
			fps: 10,
			plays: 1,
		});
		let p = 8;
		const dv = new DataView(png.buffer, png.byteOffset);
		while (String.fromCharCode(...png.subarray(p + 4, p + 8)) !== "acTL")
			p += 12 + dv.getUint32(p);
		expect(dv.getUint32(p + 12)).toBe(1);
	});

	it("is deterministic for identical input", async () => {
		const f = [solidFrame(8, 8, [10, 20, 30, 255])];
		const a = await encodeApng(f, { fps: 24 });
		const b = await encodeApng([{ ...f[0], data: f[0].data.slice() }], {
			fps: 24,
		});
		expect(Array.from(a)).toEqual(Array.from(b));
	});

	it("rejects a frame-size mismatch and an empty frame list", async () => {
		await expect(encodeApng([], { fps: 10 })).rejects.toThrow();
		await expect(
			encodeApng(
				[solidFrame(4, 4, [0, 0, 0, 255]), solidFrame(5, 4, [0, 0, 0, 255])],
				{ fps: 10 },
			),
		).rejects.toThrow(/mismatch/);
	});
});
