import { defineConfig } from "vitest/config";

/**
 * Two projects:
 * - unit: node environment, pure logic (SignalTransform, Prefetcher, VolumeCache, selectionKey).
 * - browser: real Chromium via Playwright provider, for anything touching cornerstone/WebGL.
 * jsdom is not used anywhere — it has no WebGL and no real canvas.
 */
export default defineConfig({
	test: {
		coverage: {
			// Codecov adds this up with the browser tests' report, which knows fewer
			// lines, because it comes from the bundle. So count statements only, and
			// leave out files no unit test loads: their lines would stay "missed".
			experimentalAstAwareRemapping: true,
			all: false,
			include: ["src/**/*.ts"],
			exclude: ["src/**/*.test.ts"],
			reporter: ["text-summary", ["lcovonly", { projectRoot: "../.." }]],
		},
		projects: [
			{
				test: {
					name: "unit",
					environment: "node",
					include: ["src/**/*.test.ts"],
					exclude: ["src/**/*.browser.test.ts"],
				},
			},
			{
				test: {
					name: "browser",
					include: ["src/**/*.browser.test.ts"],
					browser: {
						enabled: true,
						provider: "playwright",
						headless: true,
						instances: [{ browser: "chromium" }],
					},
				},
			},
		],
	},
});
