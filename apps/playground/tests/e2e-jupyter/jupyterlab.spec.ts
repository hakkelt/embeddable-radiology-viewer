import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

/**
 * The widget in a live JupyterLab, with a running kernel. The offline project
 * covers exported notebooks, where nothing answers; here the slices come from
 * Python and what the user does goes back to it.
 */
test.describe.configure({ mode: "serial" });

const PACKAGE = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../../../packages/notebook-py",
);
const JUPYTER = path.join(PACKAGE, ".venv/bin/jupyter");
const PORT = 8877;
const TOKEN = "kvader-test";

const CELLS = {
	setup: `import json
import numpy as np
import kvader
x, y, z = np.meshgrid(*[np.linspace(-1, 1, n) for n in (32, 32, 8)], indexing="ij")
ball = (x**2 + y**2 + z**2 < 0.6).astype("float32")
# A different picture in every frame, and in every representation.
series = np.stack([ball * (1 + t) + x * t for t in range(4)], axis=-1)
wave = (series * np.exp(1j * y * 2)[..., None]).astype("complex64")
kvader.store_code()`,
	kernel: `viewer = kvader.view(wave, dims=["time"], layout="single", embed=False)
viewer`,
	readBack: `state = json.loads(viewer._state)
print("frame", state["selection"]["time"], state["representation"])`,
	inline: `kvader.view(series, dims=["time"], layout="single", embed=True)`,
	kept: `kvader.view(ball, layout="single", embed=True, keep="notebook")`,
};

let server: ChildProcess;
let folder: string;

test.beforeAll(async () => {
	test.skip(!existsSync(JUPYTER), "needs packages/notebook-py/.venv");
	folder = mkdtempSync(path.join(tmpdir(), "kvader-lab-"));
	const cells = Object.values(CELLS).map((source, i) => ({
		id: `cell-${i}`,
		cell_type: "code",
		source,
		metadata: {},
		outputs: [],
		execution_count: null,
	}));
	const metadata = {
		kernelspec: { name: "python3", display_name: "Python 3" },
	};
	writeFileSync(
		path.join(folder, "live.ipynb"),
		JSON.stringify({ cells, metadata, nbformat: 4, nbformat_minor: 5 }),
	);
	// No "would you like to get news" box over the notebook.
	mkdirSync(`${folder}-config/labconfig`, { recursive: true });
	writeFileSync(
		`${folder}-config/labconfig/page_config.json`,
		JSON.stringify({
			disabledExtensions: {
				"@jupyterlab/apputils-extension:announcements": true,
			},
		}),
	);
	server = spawn(
		JUPYTER,
		[
			"lab",
			"--no-browser",
			"--allow-root",
			`--port=${PORT}`,
			"--ServerApp.port_retries=0",
			"--LabApp.expose_app_in_browser=True",
			`--IdentityProvider.token=${TOKEN}`,
			`--ServerApp.root_dir=${folder}`,
		],
		{
			stdio: "ignore",
			env: { ...process.env, JUPYTER_CONFIG_DIR: `${folder}-config` },
		},
	);
	await expect
		.poll(
			() =>
				fetch(`http://localhost:${PORT}/api?token=${TOKEN}`).then(
					(r) => r.ok,
					() => false,
				),
			{ timeout: 60_000 },
		)
		.toBe(true);
});

test.afterAll(() => {
	server?.kill();
	if (!folder) return;
	for (const f of [folder, `${folder}-config`])
		rmSync(f, { recursive: true, force: true });
});

const cell = (page: Page, name: keyof typeof CELLS) =>
	page.locator(".jp-CodeCell").nth(Object.keys(CELLS).indexOf(name));

/** Run the named cells one after the other. */
async function run(page: Page, ...names: (keyof typeof CELLS)[]) {
	for (const name of names) {
		await cell(page, name).locator(".cm-content").click();
		await page.keyboard.press("Control+Enter");
		await expect(cell(page, name).locator(".jp-InputPrompt")).toHaveText(
			/\[\d+\]/,
			{ timeout: 60_000 },
		);
		await expect(
			cell(page, name).locator('[data-mime-type*="error"]'),
		).toHaveCount(0);
	}
}

async function open(page: Page) {
	await page.goto(
		`http://localhost:${PORT}/lab/tree/live.ipynb?token=${TOKEN}`,
	);
	// JupyterLab drops a cell that is run before the notebook has its kernel.
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const context = (window as any).jupyterapp?.shell.currentWidget
						?.sessionContext;
					return context?.isReady && context.session?.kernel?.connectionStatus;
				}),
			{ timeout: 60_000 },
		)
		.toBe("connected");
}

/** A fingerprint of the picture; empty while there is none. */
const picture = (viewer: Locator) =>
	viewer.evaluate((host) => {
		const canvas = host.shadowRoot?.querySelector("canvas");
		const data = canvas
			?.getContext("2d")
			?.getImageData(0, 0, canvas.width, canvas.height).data;
		if (!data) return "";
		let hash = 0;
		let lit = 0;
		for (let i = 0; i < data.length; i += 4) {
			if (data[i] > 20) lit++;
			hash = (hash * 31 + data[i]) | 0;
		}
		return lit > 100 ? String(hash) : "";
	});

test("the kernel serves slices, and gets the view back", async ({ page }) => {
	await open(page);
	await run(page, "setup", "kernel");
	const viewer = cell(page, "kernel").locator("kvader-viewer");
	await expect.poll(() => picture(viewer)).not.toBe("");
	const first = await picture(viewer);

	await viewer.getByLabel("time index").fill("3");
	await expect.poll(() => picture(viewer)).not.toBe(first);
	const later = await picture(viewer);

	await viewer.getByRole("button", { name: /^Representation/ }).click();
	await viewer.getByRole("menuitemradio", { name: "Phase" }).click();
	await expect.poll(() => picture(viewer)).not.toBe(later);

	await run(page, "readBack");
	await expect(cell(page, "readBack")).toContainText("frame 3 phase");
});

test("a viewer with inlined data draws next to it", async ({ page }) => {
	await open(page);
	await run(page, "setup", "kernel", "inline");
	for (const name of ["kernel", "inline"] as const) {
		const viewer = cell(page, name).locator("kvader-viewer");
		await viewer.scrollIntoViewIfNeeded();
		await expect.poll(() => picture(viewer)).not.toBe("");
	}
});

test("a reopened notebook shows the viewer without running it", async ({
	page,
}) => {
	await open(page);
	await run(page, "setup", "inline");
	await page.keyboard.press("Control+s");
	await expect
		.poll(() => readFileSync(path.join(folder, "live.ipynb"), "utf8"))
		.toContain("text/html");
	// A kernel that still ran would hand the widget back.
	const api = `http://localhost:${PORT}/api/sessions`;
	const query = `?token=${TOKEN}`;
	await page.goto("about:blank");
	for (const { id } of await (await fetch(api + query)).json())
		await fetch(`${api}/${id}${query}`, { method: "DELETE" });

	await open(page);
	const viewer = cell(page, "inline").locator("kvader-viewer");
	await viewer.scrollIntoViewIfNeeded();
	await expect.poll(() => picture(viewer)).not.toBe("");
	const first = await picture(viewer);
	await viewer.getByLabel("time index").fill("3");
	await expect.poll(() => picture(viewer)).not.toBe(first);
});

test("measurements can be stored in the notebook itself", async ({ page }) => {
	const saved = () => readFileSync(path.join(folder, "live.ipynb"), "utf8");
	const measurements = (viewer: Locator) =>
		viewer.evaluate((el) => (el as any).getAnnotations().length);
	const measure = async (viewer: Locator, y: number) => {
		const box = (await viewer.boundingBox())!;
		const [left, top] = [box.x + box.width / 2, box.y + box.height / 2 + y];
		await page.mouse.move(left - 20, top);
		await page.mouse.down();
		await page.mouse.move(left + 20, top, { steps: 4 });
		await page.mouse.up();
	};
	await open(page);
	await run(page, "setup", "kept");
	const viewer = cell(page, "kept").locator("kvader-viewer");
	await viewer.scrollIntoViewIfNeeded();
	await expect.poll(() => picture(viewer)).not.toBe("");
	await viewer.evaluate((el) => (el as any).setPrimaryTool("length"));
	// The second one comes after the kernel has put the first into the notebook,
	// the third after a reload, the last in a tab opened again: with the same kernel.
	for (const [i, y] of [-60, -30, 30, 60].entries()) {
		if (i === 3)
			await page.evaluate(async () => {
				const { commands } = (window as any).jupyterapp;
				// Closed while it saves, JupyterLab shows an error over the notebook.
				await commands.execute("docmanager:save");
				await commands.execute("application:close");
				await commands.execute("docmanager:open", { path: "live.ipynb" });
			});
		if (i >= 2) {
			if (i === 2) await open(page);
			await viewer.scrollIntoViewIfNeeded();
			await expect.poll(() => picture(viewer)).not.toBe("");
			await expect.poll(() => measurements(viewer)).toBe(i);
			await viewer.evaluate((el) => (el as any).setPrimaryTool("length"));
		}
		await measure(viewer, y);
		await expect.poll(() => measurements(viewer)).toBe(i + 1);
		await expect
			.poll(async () => {
				await page.keyboard.press("Control+s");
				return saved().split("annotationUID").length - 1;
			})
			.toBe(i + 1);
	}
	// It left no widget behind, which would need the kernel.
	const outputs = JSON.parse(saved()).cells.at(-1).outputs;
	expect(JSON.stringify(outputs)).not.toContain("widget-view");

	const api = `http://localhost:${PORT}/api/sessions`;
	const query = `?token=${TOKEN}`;
	await page.evaluate(() => localStorage.clear());
	await page.goto("about:blank");
	for (const { id } of await (await fetch(api + query)).json())
		await fetch(`${api}/${id}${query}`, { method: "DELETE" });
	await open(page);
	await viewer.scrollIntoViewIfNeeded();
	await expect.poll(() => picture(viewer)).not.toBe("");
	await expect.poll(() => measurements(viewer)).toBe(4);
});
