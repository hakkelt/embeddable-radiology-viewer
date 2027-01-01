import "@kvaderjs/ui";
import { HttpSource } from "@kvaderjs/core";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel } from "../../src/lib/showcase";
import { ControllableSource, fixtureKernelSource } from "../../src/lib/sources";
import { fixtureSource } from "../../src/lib/volumes";

/**
 * The four transports behind the one `VolumeSource` interface — nothing above
 * the source knows which is which:
 *
 *  - inline  — `InlineSource`, bytes resident (the embed / nbconvert path);
 *  - kernel  — `KernelSource` over an in-page fake comm (embed=False path);
 *  - http    — `HttpSource` against `packages/server` (start it, see below);
 *  - slow    — `ControllableSource`: 300 ms/slab, serial, and frames past t=2
 *              are gated until `window.__releaseGate()` (stall-don't-skip).
 *
 * `?pyramid=1` asks the HTTP source for a coarse level first. The panel polls
 * the harness probes for the live request count and total slab-cache bytes.
 */

const params = new URLSearchParams(location.search);
const httpBase = params.get("base") ?? "http://127.0.0.1:8000";
const pyramid = params.get("pyramid") === "1";

const panel = mountPanel({
	title: "transports",
	intro: "inline · kernel · http · slow — one VolumeSource interface",
});

const el = (id: string) => document.getElementById(id) as KvaderViewerElement;
const viewers = ["inline", "kernel", "http", "slow"].map(el);
for (const v of viewers) v.setLayout("single");

const slowSource = new ControllableSource(fixtureSource("dyn"), {
	delayMs: 300,
	concurrency: 1,
	gateAboveFrame: 2,
});
(window as unknown as Record<string, unknown>).__releaseGate = () => {
	slowSource.releaseGate();
	panel.log("__releaseGate() — gated frames released");
};
panel.addButton("__releaseGate()", () => {
	slowSource.releaseGate();
	panel.log("gated frames released");
});

const readyInline = el("inline").setSource(fixtureSource("dyn"));
const readyKernel = el("kernel").setSource(
	fixtureKernelSource("dyn", { delayMs: 150 }),
);
const readySlow = el("slow").setSource(slowSource);
const readyHttp = el("http")
	.setSource(
		new HttpSource(httpBase, "ct", {
			deliversComplex: false,
			pyramidLevels: pyramid ? 3 : undefined,
		}),
	)
	.then(() =>
		panel.log(`http: ready via ${httpBase}${pyramid ? " (pyramid)" : ""}`),
	)
	.catch((err: unknown) => {
		panel.log(`http: ${String(err)}`);
		panel.log(
			"  start it: cd packages/server && uv run kvader-server --port 8000",
		);
	});

const ready = Promise.all([
	readyInline,
	readyKernel,
	readySlow,
	readyHttp,
]).then(() => {
	panel.setStatus("ready — inline/kernel/slow up; http needs the server");
});

const harness = installHarness({ ready, viewers: () => viewers });

setInterval(() => {
	const reqs = harness.probes.requestLog();
	const aborted = reqs.filter((r) => r.aborted).length;
	const mb = (harness.probes.cacheBytes() / 1e6).toFixed(1);
	panel.setStatus(
		`requests: ${reqs.length} (${aborted} aborted) · slab cache: ${mb} MB · frames: ${harness.probes.frameCount()}`,
	);
}, 1000);
