import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
	build: {
		lib: {
			entry: resolve(import.meta.dirname, "src/index.ts"),
			formats: ["es"],
			fileName: () => "index.js",
		},
		rolldownOptions: {
			external: [/^@cornerstonejs\//, /^@kvaderjs\//, "lit", /^lit\//],
			// Third-party licences stay with the code they cover.
			output: { comments: { legal: true } },
		},
		outDir: "dist",
		emptyOutDir: false,
		sourcemap: true,
	},
});
