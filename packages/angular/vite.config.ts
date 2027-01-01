import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
	// Angular decorators need the legacy form.
	oxc: { decorator: { legacy: true } },
	build: {
		lib: {
			entry: resolve(import.meta.dirname, "src/index.ts"),
			formats: ["es"],
			fileName: () => "index.js",
		},
		rolldownOptions: {
			external: [
				/^@angular\//,
				"rxjs",
				/^rxjs\//,
				/^@kvaderjs\//,
				/^@cornerstonejs\//,
				"lit",
				/^lit\//,
			],
		},
		outDir: "dist",
		emptyOutDir: false,
		sourcemap: true,
	},
});
