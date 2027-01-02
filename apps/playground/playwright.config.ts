import process from "node:process";
import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end checks for behaviour the unit suites cannot reach — anything that
 * needs a real WebGL context, `requestAnimationFrame`, and a live cornerstone
 * render loop.
 *
 * Runs the playground's own Vite dev server on a dedicated port so it never
 * collides with a hand-started `pnpm dev` on 5180.
 */
const PORT = 5199;
/** The FastAPI reference backend (`packages/server`) and its own virtualenv. */
const BACKEND_PORT = 8199;
const BACKEND_PYTHON =
	process.platform === "win32"
		? ".venv\\Scripts\\python.exe"
		: ".venv/bin/python";

/** Specs that stay off the cross-browser projects: they need Chromium-only affordances. */
const SMOKE = /smoke\.spec\.ts/;

export default defineConfig({
	testDir: "./tests",
	globalSetup: "./tests/support/coverage.setup.ts",
	// GPU-touching specs serialise themselves with `test.describe.configure`;
	// the rest (DOM absence, toolbar generation, codec round-trips) may overlap.
	fullyParallel: false,
	workers: 1,
	timeout: 90_000,
	expect: { timeout: 15_000 },
	reporter: "list",
	retries: process.env.CI ? 1 : 0,
	use: {
		baseURL: `http://localhost:${PORT}`,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
		video: "retain-on-failure",
	},
	projects: [
		{
			// The PR gate: everything except the GPU-only budgets and snapshots.
			name: "chromium",
			testDir: "./tests/e2e",
			grepInvert: /@gpu/,
			use: { ...devices["Desktop Chrome"] },
		},
		{
			// Nightly. SwiftShader numbers are floors, not budgets, so the perf and
			// visual specs only mean anything with a real GPU behind them.
			name: "chromium-gpu",
			testDir: "./tests/e2e",
			grep: /@gpu/,
			use: {
				...devices["Desktop Chrome"],
				launchOptions: {
					args: [
						"--use-gl=angle",
						"--enable-gpu-rasterization",
						"--ignore-gpu-blocklist",
					],
				},
			},
		},
		{
			name: "firefox",
			testDir: "./tests/e2e",
			testMatch: SMOKE,
			use: {
				...devices["Desktop Firefox"],
				// Without a GPU, Firefox has WebGL in a window but not headless.
				headless: !process.env.CI,
			},
		},
		{
			name: "webkit",
			testDir: "./tests/e2e",
			testMatch: SMOKE,
			use: { ...devices["Desktop Safari"] },
		},
		{
			// Exported single-file HTML over file://, with the network blocked.
			name: "offline",
			testDir: "./tests/e2e-offline",
			use: { ...devices["Desktop Chrome"] },
		},
		{
			// A live JupyterLab with a running kernel.
			name: "jupyter",
			testDir: "./tests/e2e-jupyter",
			use: { ...devices["Desktop Chrome"] },
		},
		{
			// The Julia package in live Jupyter, Pluto and BonitoBook notebooks.
			name: "julia",
			testDir: "./tests/e2e-julia",
			use: { ...devices["Desktop Chrome"] },
		},
	],
	webServer: [
		{
			command: `npx vite --port ${PORT} --strictPort`,
			url: `http://localhost:${PORT}/`,
			reuseExistingServer: true,
			timeout: 120_000,
		},
		{
			// The FastAPI reference backend, from its own uv virtualenv — the
			// subject of `http-backend.spec.ts` and one third of
			// `transport-parity.spec.ts`.
			command: `${BACKEND_PYTHON} -m uvicorn kvader_server.demo:app --host 127.0.0.1 --port ${BACKEND_PORT}`,
			url: `http://127.0.0.1:${BACKEND_PORT}/v1/volumes`,
			cwd: "../../packages/server",
			reuseExistingServer: true,
			timeout: 120_000,
		},
	],
});
