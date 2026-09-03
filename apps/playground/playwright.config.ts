import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end checks for behaviour the unit suites cannot reach — anything that
 * needs a real WebGL context, `requestAnimationFrame`, and a live cornerstone
 * render loop. Phase 3's motion work (frame advancement, APNG/WebM export) is
 * the first such surface.
 *
 * Runs the playground's own Vite dev server on a dedicated port so it never
 * collides with a hand-started `pnpm dev` on 5180.
 */
const PORT = 5199;

export default defineConfig({
	testDir: "./tests/e2e",
	fullyParallel: false,
	workers: 1,
	timeout: 60_000,
	expect: { timeout: 15_000 },
	reporter: "list",
	use: {
		baseURL: `http://localhost:${PORT}`,
		trace: "retain-on-failure",
	},
	projects: [
		{ name: "chromium", use: { ...devices["Desktop Chrome"] } },
	],
	webServer: {
		command: `npx vite --port ${PORT} --strictPort`,
		url: `http://localhost:${PORT}/`,
		reuseExistingServer: true,
		timeout: 120_000,
	},
});
