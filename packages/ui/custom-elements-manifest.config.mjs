/**
 * Emits `custom-elements.json` describing `<kvader-viewer>` and
 * `<volume-toolbar>`. The React/Vue/Angular wrappers are hand-written (the
 * element's API is imperative methods, not reactive attributes, so the Lit
 * wrapper generators do not fit) — the manifest is the machine-readable API
 * doc consumers and IDEs read.
 */
export default {
	globs: ["src/**/*.ts"],
	exclude: ["src/**/*.test.ts", "src/shims/**"],
	outdir: ".",
	litelement: true,
	plugins: [
		{
			// Files are found in the filesystem's order, which differs per machine.
			name: "sort-modules",
			packageLinkPhase({ customElementsManifest }) {
				customElementsManifest.modules.sort((a, b) =>
					a.path < b.path ? -1 : 1,
				);
			},
		},
	],
};
