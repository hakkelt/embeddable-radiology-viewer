// @ts-nocheck
/**
 * Drop-in replacement for
 * `@cornerstonejs/tools/dist/esm/utilities/registerComputeWorker.js`, wired in
 * by `vite.widget.config.ts` for the notebook bundle only.
 *
 * The stock version builds its worker with
 * `new Worker(new URL('../workers/computeWorker.js', import.meta.url))`, which
 * the `anywidget-bundle` spike showed is unreachable when the host serves the
 * module from a `blob:` URL. `?worker&inline` makes Vite base64-inline the
 * worker into this module instead, so it stays functional and single-file.
 *
 * (Nothing on the viewer's own render path touches the compute worker — it is
 * only used by segmentation/contour stats utilities — but inlining it is
 * cheaper than reasoning about whether that stays true.)
 */
// Resolved by vite.widget.config.ts's `inlineComputeWorker` plugin to the real
// computeWorker.js with a `?worker&inline` query (base64 blob, no sibling file).
import ComputeWorker from "virtual:volview-compute-worker";
import { getWebWorkerManager } from "@cornerstonejs/core";
import { getConfig } from "@cornerstonejs/tools/dist/esm/config.js";

let registered = false;

export function registerComputeWorker() {
	if (registered) return;
	registered = true;

	const workerFn = () => new ComputeWorker();
	const workerManager = getWebWorkerManager();
	const computeWorkerConfig = getConfig().computeWorker;
	workerManager.registerWorker("compute", workerFn, {
		maxWorkerInstances: 1,
		autoTerminateOnIdle: computeWorkerConfig?.autoTerminateOnIdle ?? {
			enabled: true,
			idleTimeThreshold: 2000,
		},
	});
}
