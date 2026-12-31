/**
 * Stands in for `@cornerstonejs/tools`' `utilities/registerComputeWorker.js`
 * in the notebook bundle, wired in by `vite.widget.config.ts`.
 *
 * The worker serves only segmentation statistics and labelmap contours, which
 * the viewer does not offer. Inlined, it would add 3.6 MB to the bundle, and so
 * to every exported notebook; left alone, its `import.meta.url` lookup breaks
 * the single-file build.
 */
export function registerComputeWorker(): never {
	throw new Error(
		"cornerstone's compute worker is not included in the notebook bundle",
	);
}
