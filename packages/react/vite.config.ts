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
			external: [
				"react",
				"react-dom",
				"react/jsx-runtime",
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
