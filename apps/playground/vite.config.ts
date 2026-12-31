import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

const example = (name: string) =>
	resolve(import.meta.dirname, "examples", name, "index.html");

export default defineConfig({
	// The docs site serves the built playground from a subfolder.
	base: process.env.PLAYGROUND_BASE ?? "/",
	server: { port: 5180, strictPort: true },
	preview: { port: 4173, strictPort: true },
	worker: { format: "es" },
	// The framework example apps. React and Vue transform only
	// their own files.
	plugins: [
		react({ include: "**/examples/framework-react/**/*.{ts,tsx}" }),
		vue(),
	],
	resolve: {
		alias: {
			// Runtime template compilation for the Vue example's raw
			// `<kvader-viewer>` (exercises `compilerOptions.isCustomElement`).
			vue: "vue/dist/vue.esm-bundler.js",
		},
	},
	define: {
		"process.env.NODE_ENV": JSON.stringify("development"),
		ngDevMode: "false",
	},
	build: {
		target: "es2022",
		rolldownOptions: {
			input: {
				hub: resolve(import.meta.dirname, "index.html"),
				fixture: example("fixture"),
				basics: example("basics"),
				signalNdim: example("signal-ndim"),
				layouts: example("layouts"),
				compare: example("compare"),
				motion3d: example("motion-3d"),
				toolsMeasure: example("tools-measure"),
				stateHistory: example("state-history"),
				toolbarConfig: example("toolbar-config"),
				transports: example("transports"),
				frameworkReact: example("framework-react"),
				frameworkVue: example("framework-vue"),
			},
		},
	},
});
