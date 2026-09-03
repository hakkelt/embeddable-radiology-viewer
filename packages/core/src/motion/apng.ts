/**
 * A dependency-free animated-PNG encoder. The implementation plan names
 * `upng-js`; it is not used, because an APNG is a short, well-specified chunk
 * stream and the one hard part — DEFLATE — is a browser primitive
 * (`CompressionStream('deflate')`, the same family the InlineSource already
 * relies on for gzip). Zero external assets keeps phase 5's single-file
 * notebook bundle honest.
 *
 * Every frame is written full-frame, 8-bit RGBA, no inter-frame diffing
 * (`dispose_op` / `blend_op` both 0). Frame data is expected already composed
 * — see the recorder.
 */

export interface ApngFrame {
	/** RGBA, row-major, length = width * height * 4. */
	data: Uint8Array;
	width: number;
	height: number;
}

export interface ApngOptions {
	fps: number;
	/** 0 = loop forever (default); 1 = play once. */
	plays?: number;
}

const SIGNATURE = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++)
		c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
	let total = 0;
	for (const p of parts) total += p.length;
	const out = new Uint8Array(total);
	let off = 0;
	for (const p of parts) {
		out.set(p, off);
		off += p.length;
	}
	return out;
}

function u32(n: number): Uint8Array {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setUint32(0, n >>> 0);
	return b;
}

function u16(n: number): Uint8Array {
	const b = new Uint8Array(2);
	new DataView(b.buffer).setUint16(0, n & 0xffff);
	return b;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
	const typeBytes = new Uint8Array(4);
	for (let i = 0; i < 4; i++) typeBytes[i] = type.charCodeAt(i);
	const body = concat([typeBytes, data]);
	return concat([u32(data.length), body, u32(crc32(body))]);
}

async function zlibDeflate(data: Uint8Array): Promise<Uint8Array> {
	if (typeof CompressionStream === "undefined")
		throw new Error(
			"encodeApng needs CompressionStream (browser or Node >= 18)",
		);
	const cs = new CompressionStream("deflate");
	const writer = cs.writable.getWriter();
	void writer.write(data as unknown as BufferSource);
	void writer.close();
	const reader = cs.readable.getReader();
	const chunks: Uint8Array[] = [];
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value) chunks.push(value as Uint8Array);
	}
	return concat(chunks);
}

/** Prepend the mandatory per-scanline filter byte (0 = none) to each row. */
function filterRows(
	rgba: Uint8Array,
	width: number,
	height: number,
): Uint8Array {
	const stride = width * 4;
	const out = new Uint8Array(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		out[y * (stride + 1)] = 0;
		out.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}
	return out;
}

export async function encodeApng(
	frames: ApngFrame[],
	opts: ApngOptions,
): Promise<Uint8Array> {
	if (frames.length === 0) throw new Error("encodeApng: no frames");
	const { width, height } = frames[0];
	if (width <= 0 || height <= 0) throw new Error("encodeApng: zero-size frame");
	const delayNum = Math.max(1, Math.round(1000 / Math.max(1, opts.fps)));

	const pieces: Uint8Array[] = [SIGNATURE];
	pieces.push(
		chunk(
			"IHDR",
			concat([u32(width), u32(height), new Uint8Array([8, 6, 0, 0, 0])]),
		),
	);
	pieces.push(
		chunk("acTL", concat([u32(frames.length), u32(opts.plays ?? 0)])),
	);

	let seq = 0;
	for (let i = 0; i < frames.length; i++) {
		const f = frames[i];
		if (f.width !== width || f.height !== height)
			throw new Error("encodeApng: frame size mismatch");
		if (f.data.length !== width * height * 4)
			throw new Error("encodeApng: frame data length mismatch");

		pieces.push(
			chunk(
				"fcTL",
				concat([
					u32(seq++),
					u32(width),
					u32(height),
					u32(0),
					u32(0),
					u16(delayNum),
					u16(1000),
					new Uint8Array([0, 0]),
				]),
			),
		);

		const compressed = await zlibDeflate(filterRows(f.data, width, height));
		if (i === 0) {
			pieces.push(chunk("IDAT", compressed));
		} else {
			pieces.push(chunk("fdAT", concat([u32(seq++), compressed])));
		}
	}

	pieces.push(chunk("IEND", new Uint8Array(0)));
	return concat(pieces);
}
