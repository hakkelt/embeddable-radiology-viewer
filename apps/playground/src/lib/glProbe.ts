export interface GlUploadStats {
	texImage3D: number;
	texSubImage3D: number;
	texImage2D: number;
	bytes: number;
}

const zero = (): GlUploadStats => ({
	texImage3D: 0,
	texSubImage3D: 0,
	texImage2D: 0,
	bytes: 0,
});

let stats = zero();
let patched = false;

const sizeOf = (v: unknown): number =>
	ArrayBuffer.isView(v) ? (v as ArrayBufferView).byteLength : 0;

/**
 * Count texture uploads at the WebGL boundary. Device independent: it measures
 * what is *sent to the GPU*, not how fast the GPU is, so the answer holds on a
 * software rasterizer as well as on a real card.
 */
export function installGlProbe(): void {
	if (patched) return;
	patched = true;
	const ctor = (
		globalThis as { WebGL2RenderingContext?: typeof WebGL2RenderingContext }
	).WebGL2RenderingContext;
	if (!ctor) return;
	const proto = ctor.prototype as unknown as Record<
		string,
		(...args: unknown[]) => unknown
	>;
	for (const name of ["texImage3D", "texSubImage3D", "texImage2D"] as const) {
		const original = proto[name];
		if (typeof original !== "function") continue;
		proto[name] = function patched(this: unknown, ...args: unknown[]) {
			stats[name]++;
			stats.bytes += sizeOf(args[args.length - 1]);
			return original.apply(this, args);
		};
	}
}

export function resetGlStats(): void {
	stats = zero();
}

export function readGlStats(): GlUploadStats {
	return { ...stats };
}
