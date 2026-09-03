import {
	decodeState,
	encodeState,
	type InlineEncoding,
	InlineSource,
	inlineSourceFromTyped,
	type KernelComm,
	type KernelResponse,
	KernelSource,
	type LayoutConfig,
	type VolumeMeta,
	type VolumeSource,
} from "@volview/core";
import "./index";
import type { VolumeViewerElement } from "./volume-viewer-element";

/**
 * anywidget entry point for `packages/notebook-py` (and, unchanged, the Julia
 * binding in phase 7). Built to a single self-contained ESM file by
 * `vite.widget.config.ts` — the `anywidget-bundle` spike proved the host serves
 * the module from a `blob:` URL, so nothing may be resolved relative to
 * `import.meta.url`: no code splitting, no sibling assets, workers inlined
 * (the `ProjectionWorkerPool` worker already is).
 *
 * Two data paths, chosen by Python's `embed=` policy:
 * - `embed` present  -> the bytes rode along in the notebook JSON as a
 *   base64 gzip blob; decode into an `InlineSource`. This is what survives
 *   `nbconvert` to a single HTML with the kernel dead.
 * - `embed` null     -> `KernelSource` over the ipywidgets comm; slabs are
 *   fetched lazily and the viewer stops working when the kernel dies.
 */

interface EmbedPayload {
	encoding: InlineEncoding;
	base64: string;
}

interface SideConfig {
	meta: VolumeMeta;
	embed: EmbedPayload | null;
	deliversComplex: boolean;
}

interface WidgetConfig {
	primary: SideConfig;
	comparison: SideConfig | null;
	layout: LayoutConfig;
}

/** The minimal slice of the anywidget model object this entry point uses. */
interface AnyModel {
	get(key: string): unknown;
	set(key: string, value: unknown): void;
	save_changes(): void;
	send(
		content: unknown,
		callbacks?: unknown,
		buffers?: Array<ArrayBuffer | ArrayBufferView>,
	): void;
	on(event: string, cb: (...args: unknown[]) => void): void;
	off(event: string, cb: (...args: unknown[]) => void): void;
}

function sourceFromSide(
	side: SideConfig,
	comm: KernelComm,
	target: string,
): VolumeSource {
	if (!side.embed) {
		return new KernelSourceForTarget(
			comm,
			side.deliversComplex,
			side.meta,
			target,
		);
	}
	return new InlineSource(side.meta, {
		kind: "base64",
		base64: side.embed.base64,
		encoding: side.embed.encoding,
	});
}

/** KernelSource that tags every request with which side of a split it is for. */
class KernelSourceForTarget extends KernelSource {
	constructor(
		comm: KernelComm,
		deliversComplex: boolean,
		meta: VolumeMeta,
		private readonly target: string,
	) {
		super(
			{
				request: (payload, opts) =>
					comm.request({ ...payload, _target: this.target }, opts),
			},
			deliversComplex,
			meta,
		);
	}
}

/** Bridges `KernelComm` onto anywidget's `model.send` + `msg:custom` + buffers. */
function makeComm(model: AnyModel): { comm: KernelComm; dispose: () => void } {
	let nextId = 0;
	const pending = new Map<number, (r: KernelResponse) => void>();

	const onMsg = (...args: unknown[]) => {
		const msg = args[0] as { _id?: number } & Record<string, unknown>;
		const buffers =
			(args[1] as (ArrayBuffer | ArrayBufferView)[] | undefined) ?? [];
		if (typeof msg?._id !== "number") return;
		const resolve = pending.get(msg._id);
		if (!resolve) return;
		pending.delete(msg._id);
		resolve({
			data: msg,
			// anywidget hands binary over as a DataView (or typed array); take
			// exactly its byte range — `.buffer` alone ignores byteOffset/length
			// and would hand KernelSource a wrong-sized or wrong-region buffer.
			buffers: buffers.map((b) => {
				if (b instanceof ArrayBuffer) return b;
				return b.buffer.slice(
					b.byteOffset,
					b.byteOffset + b.byteLength,
				) as ArrayBuffer;
			}),
		});
	};
	model.on("msg:custom", onMsg);

	const comm: KernelComm = {
		request(payload, opts) {
			const _id = nextId++;
			return new Promise<KernelResponse>((resolve, reject) => {
				if (opts?.signal?.aborted) {
					reject(new DOMException("aborted", "AbortError"));
					return;
				}
				pending.set(_id, resolve);
				opts?.signal?.addEventListener("abort", () => {
					if (pending.delete(_id))
						reject(new DOMException("aborted", "AbortError"));
				});
				model.send({ ...payload, _id });
			});
		},
	};
	return { comm, dispose: () => model.off("msg:custom", onMsg) };
}

async function render({
	model,
	el,
}: {
	model: AnyModel;
	el: HTMLElement;
}): Promise<() => void> {
	const config = model.get("_config") as WidgetConfig;

	const viewer = document.createElement("volume-viewer") as VolumeViewerElement;
	viewer.style.cssText = "display:block;width:100%;height:480px";
	el.appendChild(viewer);

	const { comm, dispose: disposeComm } = makeComm(model);

	viewer.setLayout(config.layout as never);
	const primary = sourceFromSide(config.primary, comm, "primary");
	await viewer.setSource(primary);

	if (config.comparison) {
		const cmp = sourceFromSide(config.comparison, comm, "comparison");
		await viewer.setComparisonSource(cmp);
	}

	// ─── State sync: viewer <-> `_state` traitlet ───────────────────────────
	let applyingRemote = false;
	// The exact string this side last wrote — `model.set` fires `change:_state`
	// synchronously on a local write too, and re-applying our own snapshot on
	// every interaction is pure churn.
	let selfWritten: string | null = null;
	let flushHandle: ReturnType<typeof setTimeout> | null = null;

	const flushState = () => {
		flushHandle = null;
		const json = encodeState(viewer.getState());
		if (json === selfWritten) return;
		selfWritten = json;
		model.set("_state", json);
		model.save_changes();
	};
	const onState = () => {
		if (applyingRemote) return;
		// Coalesce a burst of interaction events into one traitlet write.
		if (flushHandle === null) flushHandle = setTimeout(flushState, 80);
	};
	viewer.addEventListener("vv-state-change", onState);

	const onRemoteState = () => {
		const raw = model.get("_state");
		if (typeof raw !== "string" || raw.length === 0) return;
		if (raw === selfWritten) return; // our own echo
		applyingRemote = true;
		void viewer.applyState(decodeState(raw)).finally(() => {
			applyingRemote = false;
		});
	};
	model.on("change:_state", onRemoteState);

	// Apply an author-provided starting state (deep link / `select=` / `repr=`).
	const initial = model.get("_state");
	if (typeof initial === "string" && initial.length > 0) onRemoteState();

	const onRecording = (e: Event) => {
		const { format, blob } = (e as CustomEvent).detail as {
			format: string;
			blob: Blob;
		};
		blob.arrayBuffer().then((buf) => {
			model.send({ _event: "recording", format }, undefined, [buf]);
		});
	};
	viewer.addEventListener("vv-recording-complete", onRecording);

	return () => {
		if (flushHandle !== null) clearTimeout(flushHandle);
		viewer.removeEventListener("vv-state-change", onState);
		viewer.removeEventListener("vv-recording-complete", onRecording);
		model.off("change:_state", onRemoteState);
		disposeComm();
		viewer.remove();
	};
}

export default { render };

/** Re-exported so a host can build sources directly if it bypasses `_config`. */
export { InlineSource, inlineSourceFromTyped, KernelSource };
