import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

const spike = (name: string) =>
	resolve(__dirname, "spikes", name, "index.html");
const example = (name: string) =>
	resolve(__dirname, "examples", name, "index.html");

export default defineConfig({
	server: { port: 5180, strictPort: true },
	preview: { port: 4173, strictPort: true },
	worker: { format: "es" },
	// The framework example apps (spec §11 / §15). React and Vue transform only
	// their own files.
	plugins: [
		react({ include: "**/examples/framework-react/**/*.{ts,tsx}" }),
		vue(),
	],
	resolve: {
		alias: {
			// Runtime template compilation for the Vue example's raw
			// `<volume-viewer>` (exercises `compilerOptions.isCustomElement`).
			vue: "vue/dist/vue.esm-bundler.js",
		},
	},
	define: {
		"process.env.NODE_ENV": JSON.stringify("development"),
		ngDevMode: "false",
	},
	build: {
		target: "es2022",
		rollupOptions: {
			input: {
				hub: resolve(__dirname, "index.html"),
				shadowDom: spike("shadow-dom"),
				dual3d: spike("dual-3d"),
				fourD: spike("4d-timepoint"),
				projection: spike("projection-cost"),
				lazy: spike("lazy-priority"),
				anywidget: spike("anywidget-bundle"),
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
