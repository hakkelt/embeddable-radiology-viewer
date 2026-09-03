import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
	esbuild: {
		// Angular decorators need legacy decorator + metadata emit.
		tsconfigRaw: {
			compilerOptions: {
				experimentalDecorators: true,
				useDefineForClassFields: false,
			},
		},
	},
	build: {
		lib: {
			entry: resolve(__dirname, "src/index.ts"),
			formats: ["es"],
			fileName: () => "index.js",
		},
		rollupOptions: {
			external: [
				/^@angular\//,
				"rxjs",
				/^rxjs\//,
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
