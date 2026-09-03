import type { Locator, Page } from "@playwright/test";

/**
 * Pixel access for the viewport canvases.
 *
 * Cornerstone renders into one offscreen WebGL canvas and copies the result
 * into a plain 2D canvas per viewport, so `getImageData` on the on-screen
 * canvas returns real pixels — no `preserveDrawingBuffer` dance needed.
 */
export interface CanvasStats {
	/** FNV-1a over the RGBA bytes — cheap identity for "did the image change?". */
	hash: string;
	/** Mean per-channel variance; zero means a flat (blank) image. */
	variance: number;
	width: number;
	height: number;
}

export async function canvasStats(locator: Locator): Promise<CanvasStats> {
	const stats = await locator.evaluate((el): CanvasStats | null => {
		const canvas = el as HTMLCanvasElement;
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;
		const { width, height } = canvas;
		if (width === 0 || height === 0) return null;
		const data = ctx.getImageData(0, 0, width, height).data;
		let hash = 2166136261;
		let sum = 0;
		let sumSq = 0;
		let n = 0;
		for (let i = 0; i < data.length; i += 4) {
			for (let c = 0; c < 3; c++) {
				const v = data[i + c];
				hash = Math.imul(hash ^ v, 16777619) >>> 0;
				sum += v;
				sumSq += v * v;
				n++;
			}
		}
		const mean = sum / n;
		return {
			hash: (hash >>> 0).toString(16),
			variance: sumSq / n - mean * mean,
			width,
			height,
		};
	});
	if (!stats) throw new Error("canvas has no 2D context or zero size");
	return stats;
}

/** True once the canvas holds something other than a single flat colour. */
export async function isRendered(locator: Locator): Promise<boolean> {
	try {
		const stats = await canvasStats(locator);
		return stats.variance > 1;
	} catch {
		return false;
	}
}

/** RGBA at one canvas-space pixel. */
export async function pixelAt(
	locator: Locator,
	x: number,
	y: number,
): Promise<[number, number, number, number]> {
	return locator.evaluate(
		(el, [px, py]) => {
			const ctx = (el as HTMLCanvasElement).getContext("2d");
			if (!ctx) throw new Error("no 2D context");
			const d = ctx.getImageData(px, py, 1, 1).data;
			return [d[0], d[1], d[2], d[3]] as [number, number, number, number];
		},
		[x, y] as const,
	);
}

/** One horizontal line of RGB triples — the wrap-seam and colormap subject. */
export async function rowPixels(
	locator: Locator,
	y: number,
): Promise<number[][]> {
	return locator.evaluate((el, py) => {
		const canvas = el as HTMLCanvasElement;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("no 2D context");
		const d = ctx.getImageData(0, py, canvas.width, 1).data;
		const out: number[][] = [];
		for (let i = 0; i < d.length; i += 4) out.push([d[i], d[i + 1], d[i + 2]]);
		return out;
	}, y);
}

/** rAF ticks observed over `ms` — "is the main thread still alive?". */
export async function framesDuring(page: Page, ms: number): Promise<number> {
	return page.evaluate(async (duration) => {
		let frames = 0;
		const stop = performance.now() + duration;
		await new Promise<void>((resolve) => {
			const tick = () => {
				frames++;
				if (performance.now() >= stop) resolve();
				else requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
		return frames;
	}, ms);
}
