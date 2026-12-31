import { defineConfig } from "vitest/config";

/**
 * Pure logic, in Node. Whatever needs a page, WebGL or the shadow DOM is tested
 * in a real browser by Playwright; see `apps/playground/tests`.
 */
export default defineConfig({
	test: {
		environment: "node",
		include: ["src/**/*.test.ts"],
		coverage: {
			// Codecov adds this up with the browser tests' report. Without `include`,
			// files no unit test loads are left out: their lines would stay "missed".
			reporter: ["text-summary", ["lcovonly", { projectRoot: "../.." }]],
		},
	},
});
