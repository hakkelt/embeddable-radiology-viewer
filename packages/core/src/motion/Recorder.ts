import { type ApngFrame, encodeApng } from "./apng.js";
import type { LoopMode, MotionTrack } from "./tracks.js";

/**
 * Frame capture, per the spec: compose the cornerstone canvases (plus any
 * overlay) directly onto one offscreen canvas per frame. Never `html2canvas`
 * — it rasterizes the DOM and drops WebGL content (the `dataClient2` bug this
 * phase exists to escape). Short sequences encode to animated PNG; long or
 * large ones go to WebM via `MediaRecorder`, which streams rather than
 * buffering every frame.
 *
 * The recorder walks the {@link MotionTrack} by index — it does not touch the
 * {@link AnimationDriver}'s clock — so an export is deterministic regardless
 * of render load.
 */

export interface CanvasLayer {
	canvas: CanvasImageSource & { width: number; height: number };
	/** Source crop (defaults to the whole canvas). */
	sx?: number;
	sy?: number;
	sw?: number;
	sh?: number;
	/** Destination rect in the composed frame. */
	dx: number;
	dy: number;
	dw: number;
	dh: number;
	/** Optional clip rect in the composed frame (the comparison side of a divider). */
	clip?: { x: number; y: number; w: number; h: number };
	/** Text drawn over every layer, centred on a point of the composed frame. */
	labels?: { text: string; x: number; y: number; px: number }[];
}

export class FrameComposer {
	readonly canvas: HTMLCanvasElement;
	private readonly ctx: CanvasRenderingContext2D;

	constructor(
		readonly width: number,
		readonly height: number,
		private readonly background = "#000",
	) {
		this.canvas = document.createElement("canvas");
		this.canvas.width = Math.max(1, Math.round(width));
		this.canvas.height = Math.max(1, Math.round(height));
		const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
		if (!ctx) throw new Error("FrameComposer: no 2d context");
		this.ctx = ctx;
	}

	/**
	 * Compose `layers`, then — if `overlay` is a non-empty string — burn it into
	 * the bottom-left corner. The text sits on a translucent plate so
	 * it stays legible over any slice, and it is drawn last so nothing covers it.
	 */
	compose(layers: CanvasLayer[], overlay?: string): void {
		const { ctx } = this;
		ctx.save();
		ctx.globalCompositeOperation = "source-over";
		ctx.fillStyle = this.background;
		ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
		for (const l of layers) {
			ctx.save();
			if (l.clip) {
				ctx.beginPath();
				ctx.rect(l.clip.x, l.clip.y, l.clip.w, l.clip.h);
				ctx.clip();
			}
			const sw = l.sw ?? l.canvas.width;
			const sh = l.sh ?? l.canvas.height;
			try {
				ctx.drawImage(
					l.canvas,
					l.sx ?? 0,
					l.sy ?? 0,
					sw,
					sh,
					l.dx,
					l.dy,
					l.dw,
					l.dh,
				);
			} catch {
				// a zero-size or not-yet-painted source canvas — skip it
			}
			ctx.restore();
		}
		for (const l of layers) for (const t of l.labels ?? []) this.drawLabel(t);
		if (overlay?.trim()) this.drawOverlay(overlay.trim());
		ctx.restore();
	}

	private drawLabel(t: NonNullable<CanvasLayer["labels"]>[number]): void {
		const { ctx } = this;
		ctx.save();
		ctx.font = `600 ${t.px}px system-ui, sans-serif`;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.lineJoin = "round";
		ctx.lineWidth = t.px / 4;
		ctx.strokeStyle = "#000";
		ctx.strokeText(t.text, t.x, t.y);
		ctx.fillStyle = "#fff";
		ctx.fillText(t.text, t.x, t.y);
		ctx.restore();
	}

	/** The burn-in plate + text, bottom-left, sized to the frame. */
	private drawOverlay(text: string): void {
		const { ctx } = this;
		const h = this.canvas.height;
		const fontPx = Math.max(11, Math.round(h * 0.028));
		const pad = Math.round(fontPx * 0.5);
		const margin = Math.round(fontPx * 0.8);
		ctx.save();
		ctx.font = `${fontPx}px system-ui, -apple-system, Segoe UI, sans-serif`;
		ctx.textBaseline = "alphabetic";
		const metrics = ctx.measureText(text);
		const boxW = Math.ceil(metrics.width) + pad * 2;
		const boxH = fontPx + pad * 2;
		const x = margin;
		const y = h - margin - boxH;
		ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
		ctx.fillRect(x, y, boxW, boxH);
		ctx.fillStyle = "#fff";
		ctx.fillText(text, x + pad, y + pad + fontPx * 0.82);
		ctx.restore();
	}

	/** The composed frame as an encoded image — the "save image" path. */
	toBlob(type = "image/png"): Promise<Blob | null> {
		return new Promise((resolve) => this.canvas.toBlob(resolve, type));
	}

	rgba(): Uint8Array {
		const d = this.ctx.getImageData(
			0,
			0,
			this.canvas.width,
			this.canvas.height,
		).data;
		// `getImageData` already hands back a fresh buffer nobody else holds, so
		// wrapping it costs nothing — copying it again would double the
		// per-frame allocation for every exported frame.
		return new Uint8Array(d.buffer);
	}
}

export interface RecordOptions {
	fps: number;
	loop?: LoopMode;
	/** rAF waits between `seek` and capture, when there is no `waitForRender`. Default 2. */
	settleFrames?: number;
	/**
	 * Resolves once the viewports have actually painted the frame just sought.
	 * The caller that owns the viewports can say this exactly (cornerstone's
	 * `IMAGE_RENDERED`); without it the recorder falls back to waiting
	 * `settleFrames` animation frames and hoping the paint landed.
	 */
	waitForRender?: () => Promise<void>;
	onProgress?: (done: number, total: number) => void;
	signal?: AbortSignal;
	/** Burn-in text for frame `i`. Empty / undefined draws nothing. */
	overlayFor?: (frame: number) => string | undefined;
}

/**
 * Wait `n` render frames. rAF is preferred (it lands right after paint), but a
 * throttled or background tab — and some notebook hosts — never fire it, so
 * every wait races a timeout fallback: a slightly early capture beats a hang.
 */
async function settle(n: number): Promise<void> {
	for (let i = 0; i < n; i++) {
		await new Promise<void>((resolve) => {
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				resolve();
			};
			if (typeof requestAnimationFrame !== "undefined")
				requestAnimationFrame(() => finish());
			setTimeout(finish, 50);
		});
	}
}

/** The configured render wait: a real paint signal when the caller has one. */
function settled(opts: RecordOptions): Promise<void> {
	return opts.waitForRender
		? opts.waitForRender()
		: settle(opts.settleFrames ?? 2);
}

function aborted(signal?: AbortSignal): boolean {
	return !!signal?.aborted;
}

/** Walk `track`, compose each frame with `layersFor`, return an animated PNG. */
export async function recordApng(
	track: MotionTrack,
	composer: FrameComposer,
	layersFor: (frame: number) => CanvasLayer[],
	opts: RecordOptions,
): Promise<Uint8Array> {
	const frames: ApngFrame[] = [];
	const total = track.length;
	for (let i = 0; i < total; i++) {
		if (aborted(opts.signal)) throw new DOMException("aborted", "AbortError");
		await track.seek(i);
		await settled(opts);
		composer.compose(layersFor(i), opts.overlayFor?.(i));
		frames.push({
			data: composer.rgba(),
			width: composer.width,
			height: composer.height,
		});
		opts.onProgress?.(i + 1, total);
	}
	return encodeApng(frames, {
		fps: opts.fps,
		plays: opts.loop === "once" ? 1 : 0,
	});
}

function pickWebmMime(): string {
	const candidates = [
		"video/webm;codecs=vp9",
		"video/webm;codecs=vp8",
		"video/webm",
	];
	const supported =
		typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported;
	return (
		(supported && candidates.find((c) => MediaRecorder.isTypeSupported(c))) ||
		"video/webm"
	);
}

/** Walk `track`, streaming each composed frame into a WebM via `MediaRecorder`. */
export async function recordWebm(
	track: MotionTrack,
	composer: FrameComposer,
	layersFor: (frame: number) => CanvasLayer[],
	opts: RecordOptions,
): Promise<Blob> {
	if (typeof MediaRecorder === "undefined")
		throw new Error("recordWebm: MediaRecorder unavailable");
	const stream = composer.canvas.captureStream(0);
	const videoTrack =
		stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
	const mimeType = pickWebmMime();
	const rec = new MediaRecorder(stream, { mimeType });
	const chunks: BlobPart[] = [];
	rec.ondataavailable = (e) => {
		if (e.data.size) chunks.push(e.data);
	};
	const stopped = new Promise<void>((res) => {
		rec.onstop = () => res();
	});
	rec.start();

	const total = track.length;
	const frameMs = 1000 / opts.fps;
	try {
		for (let i = 0; i < total; i++) {
			if (aborted(opts.signal)) break;
			await track.seek(i);
			await settled(opts);
			composer.compose(layersFor(i), opts.overlayFor?.(i));
			videoTrack.requestFrame?.();
			opts.onProgress?.(i + 1, total);
			await new Promise((r) => setTimeout(r, frameMs));
		}
	} finally {
		rec.stop();
		await stopped;
	}
	return new Blob(chunks, { type: mimeType });
}
