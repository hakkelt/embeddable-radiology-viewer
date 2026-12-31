import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

/**
 * The single-file notebook bundle. `packages/notebook-py` ships exactly this
 * file (`src/volview/static/widget.js`); the Julia binding (phase 7) reuses it
 * unchanged.
 *
 * Every knob here is turned to "inline" because the host hands the module text to the browser as a `blob:` URL, so
 *   - `inlineDynamicImports` — no code-split chunks to fetch;
 *   - `assetsInlineLimit: Infinity` — no sibling asset files;
 *   - `assertSingleFile` — a build-time guard that fails loudly if rollup still
 *     emitted more than one file, as cornerstone's compute worker would without
 *     `dropComputeWorker`. If this ever fires, the offending import
 *     must be made inlinable, not worked around.
 *
 * The one worker we own — `ProjectionWorkerPool` — is already built from a
 * `Blob`, not `new URL(…, import.meta.url)`, so it survives this untouched.
 */
/** Swap cornerstone's compute worker registration for a stub; see the shim. */
function dropComputeWorker(): Plugin {
	const shim = resolve(__dirname, "src/shims/registerComputeWorker.ts");
	return {
		name: "volview:drop-compute-worker",
		enforce: "pre",
		resolveId(source, importer) {
			if (
				source.includes("registerComputeWorker") &&
				importer?.includes("@cornerstonejs")
			) {
				return shim;
			}
			return null;
		},
	};
}

const CORE_NM = resolve(__dirname, "../core/node_modules");
const csCoreDir = realpathSync(`${CORE_NM}/@cornerstonejs/core`);
const csToolsDir = realpathSync(`${CORE_NM}/@cornerstonejs/tools`);
const csAlias = [
	{
		find: /^@cornerstonejs\/core$/,
		replacement: `${csCoreDir}/dist/esm/index.js`,
	},
	{
		find: /^@cornerstonejs\/tools$/,
		replacement: `${csToolsDir}/dist/esm/index.js`,
	},
	{ find: /^@cornerstonejs\/tools\//, replacement: `${csToolsDir}/` },
];

function assertSingleFile(): Plugin {
	return {
		name: "volview:assert-single-file",
		generateBundle(_options, bundle) {
			const files = Object.keys(bundle);
			const emitted = files.filter((f) => f !== "widget.js");
			if (emitted.length > 0) {
				throw new Error(
					`notebook bundle is not single-file — rollup also emitted: ${emitted.join(", ")}.\n` +
						"Something is importing a worker or asset via a URL relative to import.meta.url. " +
						"Inline it (Blob worker, data: URL) rather than adding it to the allowlist.",
				);
			}
		},
	};
}

export default defineConfig({
	resolve: { alias: csAlias },
	build: {
		target: "es2022",
		outDir: resolve(__dirname, "../notebook-py/src/volview/static"),
		emptyOutDir: true,
		assetsInlineLimit: Number.MAX_SAFE_INTEGER,
		cssCodeSplit: false,
		sourcemap: false,
		lib: {
			entry: resolve(__dirname, "src/widget.ts"),
			formats: ["es"],
			fileName: () => "widget.js",
		},
		rollupOptions: {
			// Nothing external: the notebook host has no node_modules.
			output: { inlineDynamicImports: true },
		},
	},
	worker: {
		format: "es",
		rollupOptions: { output: { inlineDynamicImports: true } },
	},
	plugins: [dropComputeWorker(), assertSingleFile()],
});
