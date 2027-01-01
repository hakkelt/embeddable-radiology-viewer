import { copyFileSync, mkdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

/**
 * The single-file notebook bundle. `packages/notebook-py` ships exactly this
 * file (`src/kvader/static/widget.js`); the Julia binding reuses it
 * unchanged.
 *
 * Every knob here is turned to "inline" because the host hands the module text to the browser as a `blob:` URL, so
 *   - `codeSplitting: false` — no code-split chunks to fetch;
 *   - `assetsInlineLimit: Infinity` — no sibling asset files;
 *   - `assertSingleFile` — a build-time guard that fails loudly if Vite still
 *     emitted more than one file, as cornerstone's compute worker would without
 *     `dropUnused`. If this ever fires, the offending import
 *     must be made inlinable, not worked around.
 *
 * The one worker we own — `ProjectionWorkerPool` — is already built from a
 * `Blob`, not `new URL(…, import.meta.url)`, so it survives this untouched.
 */
/** Dependencies of features the viewer does not have; see `src/shims/unused.ts`. */
const UNUSED = [
	// Segmentation statistics and labelmap contours.
	/\/registerComputeWorker(\.js)?$/,
	// Surface meshes from VTK's XML files.
	/^xmlbuilder2$/,
	// vtk.js's second renderer; cornerstone only uses the WebGL one.
	/\/WebGPU\/Profiles\/\w+\.js$/,
];

function dropUnused(): Plugin {
	const shim = resolve(import.meta.dirname, "src/shims/unused.ts");
	return {
		name: "kvader:drop-unused",
		enforce: "pre",
		resolveId: (source) =>
			UNUSED.some((pattern) => pattern.test(source)) ? shim : null,
	};
}

const CORE_NM = resolve(import.meta.dirname, "../core/node_modules");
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
		name: "kvader:assert-single-file",
		generateBundle(_options, bundle) {
			const files = Object.keys(bundle);
			const emitted = files.filter((f) => f !== "widget.js");
			if (emitted.length > 0) {
				throw new Error(
					`notebook bundle is not single-file — Vite also emitted: ${emitted.join(", ")}.\n` +
						"Something is importing a worker or asset via a URL relative to import.meta.url. " +
						"Inline it (Blob worker, data: URL) rather than adding it to the allowlist.",
				);
			}
		},
	};
}

/**
 * Ship the bundle gzipped, behind a loader that unpacks and imports it. The
 * text is stored in notebooks or downloaded for them, so this cuts every saved or
 * exported view to about a third. `DecompressionStream` is already required by
 * the inlined volume data, and the host already imports from a `blob:` URL.
 */
function selfExtract(): Plugin {
	return {
		name: "kvader:self-extract",
		generateBundle: {
			order: "post",
			handler(_options, bundle) {
				const chunk = bundle["widget.js"];
				if (chunk?.type !== "chunk") return;
				const packed = gzipSync(chunk.code, { level: 9 }).toString("base64");
				chunk.code = `const packed = "${packed}";
const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
const code = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
const blob = new Blob([await new Response(code).blob()], { type: "text/javascript" });
const url = URL.createObjectURL(blob);
const widget = await import(/* @vite-ignore */ url);
URL.revokeObjectURL(url);
export default widget.default;
`;
			},
		},
	};
}

/** Notebooks load the bundle from npm, so this package has to hold the same file. */
function copyForNpm(outDir: string): Plugin {
	return {
		name: "kvader:copy-for-npm",
		closeBundle() {
			const dist = resolve(import.meta.dirname, "dist");
			mkdirSync(dist, { recursive: true });
			copyFileSync(resolve(outDir, "widget.js"), resolve(dist, "widget.js"));
		},
	};
}

const OUT = resolve(import.meta.dirname, "../notebook-py/src/kvader/static");

export default defineConfig({
	resolve: { alias: csAlias },
	build: {
		target: "es2022",
		outDir: OUT,
		emptyOutDir: true,
		assetsInlineLimit: Number.MAX_SAFE_INTEGER,
		cssCodeSplit: false,
		sourcemap: false,
		lib: {
			entry: resolve(import.meta.dirname, "src/widget.ts"),
			formats: ["es"],
			fileName: () => "widget.js",
		},
		rolldownOptions: {
			treeshake: {
				// Cornerstone declares itself free of side effects, but a nested
				// `dist/esm/package.json` without the flag hides that from the
				// bundler, which then keeps every tool it ships.
				moduleSideEffects: (id) =>
					!/@cornerstonejs\/(core|tools|metadata)\/dist\//.test(id),
			},
			// Nothing external: the notebook host has no node_modules.
			// Third-party licences stay with the code they cover.
			output: { codeSplitting: false, comments: { legal: true } },
		},
	},
	worker: {
		format: "es",
		rolldownOptions: { output: { codeSplitting: false } },
	},
	plugins: [dropUnused(), assertSingleFile(), selfExtract(), copyForNpm(OUT)],
});
