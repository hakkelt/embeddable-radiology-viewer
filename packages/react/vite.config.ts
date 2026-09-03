import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
	build: {
		lib: {
			entry: resolve(__dirname, "src/index.ts"),
			formats: ["es"],
			fileName: () => "index.js",
		},
		rollupOptions: {
			external: [
				"react",
				"react-dom",
				"react/jsx-runtime",
				/^@volview\//,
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
