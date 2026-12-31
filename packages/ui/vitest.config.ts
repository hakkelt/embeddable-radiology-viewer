import { defineConfig } from "vitest/config";

/**
 * Same split as @kvader/core: `unit` for pure logic, `browser` (real
 * Chromium via Playwright) for anything touching the shadow DOM or
 * cornerstone. jsdom is never used: it has no WebGL and no real canvas.
 */
export default defineConfig({
	test: {
		coverage: {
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
