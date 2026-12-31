import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

/**
 * The product claim: a notebook exported to one HTML file
 * stays interactive with the kernel dead.
 *
 * The artifact is the real one — `scripts/export_notebook.py` runs a notebook
 * with nbclient and converts it with nbconvert, exactly as a user would.
 *
 * Both halves now hold: the viewer bundle, worker and data are inline, and
 * `export_notebook.py` vendors the three pieces of nbconvert's own shell that
 * used to come from CDNs (require.js, `@jupyter-widgets/html-manager` and the
 * anywidget front-end module), so a fully offline open mounts the viewer.
 */
test.describe.configure({ mode: "serial" });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../../..");
const NOTEBOOK_PKG = path.join(ROOT, "packages/notebook-py");
const OUT_DIR = path.resolve(HERE, "../../.artifacts/offline");
const PYTHON = path.join(
	NOTEBOOK_PKG,
	process.platform === "win32"
		? ".venv/Scripts/python.exe"
		: ".venv/bin/python",
);
const BUNDLE = path.join(NOTEBOOK_PKG, "src/kvader/static/widget.js");

const ONE = path.join(OUT_DIR, "one-viewer.html");
const TWO = path.join(OUT_DIR, "two-viewers.html");
const COMPLEX = path.join(OUT_DIR, "complex-viewer.html");
const FLOAT = path.join(OUT_DIR, "float-viewer.html");
const SAVED = path.join(OUT_DIR, "saved-view.html");

test.beforeAll(async () => {
	test.skip(
		!existsSync(PYTHON) || !existsSync(BUNDLE),
		"needs packages/notebook-py/.venv and the widget bundle " +
			"(pnpm --filter @kvader/ui build:widget)",
	);
	if ([ONE, TWO, COMPLEX, FLOAT, SAVED].every((p) => existsSync(p))) return;
	execFileSync(PYTHON, ["scripts/export_notebook.py", OUT_DIR], {
		cwd: NOTEBOOK_PKG,
		timeout: 600_000,
		stdio: "inherit",
	});
});

type Page = import("@playwright/test").Page;

/** Open an exported file, optionally with every non-local request refused. */
async function open(
	page: Page,
	file: string,
	opts: { offline?: boolean } = {},
): Promise<string[]> {
	const remote: string[] = [];
	await page.route("**/*", (route) => {
		const url = route.request().url();
		const local =
			url.startsWith("file:") ||
			url.startsWith("data:") ||
			url.startsWith("blob:");
		if (!local) remote.push(new URL(url).host);
		if (local || !opts.offline) return route.continue();
		return route.abort();
	});
	await page.goto(pathToFileURL(file).href);
	return remote;
}

/** The exported page carries no harness, so read the pixels off the canvas. */
function stats(page: Page, index = 0) {
	return page.evaluate((i) => {
		const host = document.querySelectorAll("kvader-viewer")[i];
		const canvas = host?.shadowRoot?.querySelector(
			"canvas",
		) as HTMLCanvasElement | null;
		if (!canvas?.width) return { variance: -1, hash: "" };
		const ctx = canvas.getContext("2d");
		if (!ctx) return { variance: -1, hash: "" };
		const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
		let sum = 0;
		let sumSq = 0;
		let n = 0;
		let hash = 2166136261;
		for (let p = 0; p < d.length; p += 4) {
			sum += d[p];
			sumSq += d[p] * d[p];
			n++;
			hash = Math.imul(hash ^ d[p], 16777619) >>> 0;
		}
		const mean = sum / n;
		return {
			variance: sumSq / n - mean * mean,
			hash: (hash >>> 0).toString(16),
		};
	}, index);
}

async function waitPainted(page: Page, index = 0): Promise<void> {
	await page.waitForSelector("kvader-viewer", { timeout: 60_000 });
	await expect
		.poll(async () => (await stats(page, index)).variance, { timeout: 60_000 })
		.toBeGreaterThan(1);
}

test("the exported viewer renders with the kernel dead", async ({ page }) => {
	await open(page, ONE);
	await waitPainted(page);
});

test("the viewer's own payload is inline — no file: sibling is fetched", async ({
	page,
}) => {
	const fileRequests: string[] = [];
	page.on("request", (r) => {
		const url = r.url();
		if (url.startsWith("file:") && !url.endsWith("one-viewer.html"))
			fileRequests.push(url);
	});

	await open(page, ONE);
	await waitPainted(page);

	// Risk 7: a worker chunk, a WASM sibling or a font next to the HTML would
	// show up here. The bundle, its projection worker and the volume are all inline,
	// and anywidget is now a named module registered in the page, so requirejs
	// no longer probes for `anywidget.js` next to the document either.
	expect(fileRequests).toEqual([]);
});

test("a fully offline open mounts the viewer", async ({ page }) => {
	// Every non-local request is refused. The export carries its own require.js,
	// embed-amd and anywidget module, so the widget still mounts and paints.
	await open(page, ONE, { offline: true });
	await page.waitForSelector("kvader-viewer", { timeout: 20_000 });
	expect((await stats(page)).variance).toBeGreaterThan(1);
});

test("the export's remaining network dependencies are only the notebook shell", async ({
	page,
}) => {
	const remote = await open(page, ONE);
	await waitPainted(page);

	// Nothing of kvader's own is fetched: every remote host here belongs to the
	// notebook shell. If a kvader asset ever appears in this list, the
	// single-file guarantee has regressed.
	const hosts = [...new Set(remote)].sort();
	expect(hosts).toEqual(
		["cdn.jsdelivr.net", "cdnjs.cloudflare.com", "unpkg.com"].filter((h) =>
			hosts.includes(h),
		),
	);
	expect(hosts.length).toBeLessThanOrEqual(3);
});

test("slice scroll and window/level work in the exported page", async ({
	page,
}) => {
	await open(page, ONE);
	await waitPainted(page);

	const box = (await page
		.locator("kvader-viewer canvas")
		.first()
		.boundingBox())!;
	const cx = box.x + box.width / 2;
	const cy = box.y + box.height / 2;
	const hash = async () => (await stats(page)).hash;

	await page.locator('[data-tool="scroll"]').click();
	const beforeScroll = await hash();
	await page.mouse.move(cx, cy);
	await page.mouse.down();
	await page.mouse.move(cx, cy - 90, { steps: 8 });
	await page.mouse.up();
	await expect.poll(hash).not.toBe(beforeScroll);

	await page.locator('[data-tool="wwwc"]').click();
	const beforeVoi = await hash();
	await page.mouse.move(cx, cy);
	await page.mouse.down();
	await page.mouse.move(cx + 110, cy, { steps: 8 });
	await page.mouse.up();
	await expect.poll(hash).not.toBe(beforeVoi);
});

// The notebook bundle leaves out libraries the viewer does not reach, and
// drawing tools are where a wrong guess about that surfaces.
for (const tool of ["Length", "PlanarFreehandROI", "SplineROI"] as const) {
	test(`${tool} can be drawn in the exported page`, async ({ page }) => {
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e)));
		await open(page, ONE);
		await waitPainted(page);

		const viewer = page.locator("kvader-viewer").first();
		await viewer.evaluate((el, name) => {
			// biome-ignore lint/suspicious/noExplicitAny: no typings in the export
			(el as any).setToolConfig({
				bindings: [
					{ toolName: "WindowLevel", mouseButton: "right" },
					{ toolName: "Pan", mouseButton: "middle" },
				],
				activeAnnotations: [name],
			});
		}, tool);

		const box = (await viewer.locator("canvas").first().boundingBox())!;
		const cx = box.x + box.width / 2;
		const cy = box.y + box.height / 2;
		const r = Math.min(box.width, box.height) / 5;
		if (tool === "SplineROI") {
			for (const [dx, dy] of [
				[-r, -r],
				[r, -r],
				[r, r],
				[-r, r],
				[-r, -r], // back on the first point closes the curve
			]) {
				await page.mouse.click(cx + dx, cy + dy);
				await page.waitForTimeout(350); // slower than a double click
			}
		} else {
			await page.mouse.move(cx + r, cy);
			await page.mouse.down();
			const turns = tool === "Length" ? 20 : 40; // half a turn, or a closed loop
			for (let i = 1; i <= turns; i++) {
				const a = (i * Math.PI) / 20;
				await page.mouse.move(cx + r * Math.cos(a), cy + r * Math.sin(a));
			}
			await page.mouse.up();
		}

		await expect
			.poll(() =>
				viewer.evaluate(
					// biome-ignore lint/suspicious/noExplicitAny: no typings in the export
					(el) => (el as any).getAnnotations().length,
				),
			)
			.toBe(1);
		expect(errors).toEqual([]);
	});
}

test("two exported viewers keep independent state", async ({ page }) => {
	await open(page, TWO);
	await waitPainted(page, 0);
	await waitPainted(page, 1);

	// Different volumes (the second sphere is offset), so different pictures.
	const [a, b] = [await stats(page, 0), await stats(page, 1)];
	expect(a.hash).not.toBe(b.hash);

	// A tool change on the first must not disturb the second.
	const beforeB = b.hash;
	await page.locator('[data-tool="scroll"]').first().click();
	const box = (await page
		.locator("kvader-viewer canvas")
		.first()
		.boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 80, {
		steps: 8,
	});
	await page.mouse.up();
	await expect.poll(async () => (await stats(page, 0)).hash).not.toBe(a.hash);
	expect((await stats(page, 1)).hash).toBe(beforeB);
});

test("a representation switch works offline on an embedded complex volume", async ({
	page,
}) => {
	// `view()` embeds the interleaved complex payload, so the projection is done
	// in the page — magnitude -> phase with the kernel dead and every non-local
	// request refused.
	await open(page, COMPLEX, { offline: true });
	await waitPainted(page);

	const hash = async () => (await stats(page)).hash;
	const before = await hash();

	const select = page.locator('[data-group="signal"] select');
	await expect(select).toHaveCount(1);
	await select.selectOption("phase");
	await expect.poll(hash).not.toBe(before);

	// Round-trips: back to magnitude restores the first picture.
	await select.selectOption("magnitude");
	await expect.poll(hash).toBe(before);
});

test("fractional values packed to uint16 are shown as themselves", async ({
	page,
}) => {
	await open(page, FLOAT, { offline: true });
	await waitPainted(page);
	const { dtype, voi, row } = await page.evaluate(() => {
		const host = document.querySelector("kvader-viewer");
		// biome-ignore lint/suspicious/noExplicitAny: element reach-in
		const viewer = host as any;
		const canvas = host?.shadowRoot?.querySelector(
			"canvas",
		) as HTMLCanvasElement;
		const y = Math.floor(canvas.height / 2);
		const d = canvas
			.getContext("2d")
			?.getImageData(0, y, canvas.width, 1).data as Uint8ClampedArray;
		return {
			dtype: viewer.currentController.meta.dtype,
			voi: viewer.block.getPrimaryVoi(),
			row: Array.from({ length: canvas.width }, (_, x) => d[4 * x]),
		};
	});
	expect(dtype).toBe("uint16");
	expect(voi.lower).toBeCloseTo(-2, 5);
	expect(voi.upper).toBeCloseTo(2, 5);
	// The volume is a ramp from -2 to 2 along x, so the row is the grey ramp:
	// all 24 values, evenly spaced from black to white.
	const greys = [...new Set(row)].sort((a, b) => a - b);
	expect(greys).toHaveLength(24);
	greys.forEach((grey, i) => {
		expect(Math.abs(grey - (255 * i) / 23)).toBeLessThan(3);
	});
});

test("a map with a NaN background shows the rest of its values", async ({
	page,
}) => {
	await open(page, FLOAT, { offline: true });
	await waitPainted(page, 1);
	const { voi, row } = await page.evaluate(() => {
		const host = document.querySelectorAll("kvader-viewer")[1];
		const canvas = host?.shadowRoot?.querySelector(
			"canvas",
		) as HTMLCanvasElement;
		const y = Math.floor(canvas.height / 2);
		const d = canvas
			.getContext("2d")
			?.getImageData(0, y, canvas.width, 1).data as Uint8ClampedArray;
		return {
			// biome-ignore lint/suspicious/noExplicitAny: element reach-in
			voi: (host as any).block.getPrimaryVoi(),
			row: Array.from({ length: canvas.width }, (_, x) => d[4 * x]),
		};
	});
	expect(voi.lower).toBeGreaterThan(1.1);
	expect(voi.upper).toBeLessThan(1.9);
	// Black mask at both ends, and the values use the whole grey scale.
	expect(row[0]).toBe(0);
	expect(row[row.length - 1]).toBe(0);
	expect(Math.max(...row)).toBeGreaterThan(250);
	expect(Math.abs(row[row.length >> 1] - 128)).toBeLessThan(15);
});

test("the exported page opens on the author's saved view", async ({ page }) => {
	// `view(layout=..., compare=..., split=30, fps=24)` writes a serialized
	// ViewerState into the export; the page must open on it, not the defaults.
	const html = readFileSync(SAVED, "utf-8");
	// The serialized state rode along in the widget-state JSON.
	expect(html).toContain("divider");
	expect(html.replace(/\\+"/g, '"')).toMatch(/"divider":\s*30/);

	await open(page, SAVED, { offline: true });
	await waitPainted(page);

	const state = await page.evaluate(() => {
		const host = document.querySelector("kvader-viewer") as
			| (HTMLElement & { getState(): Record<string, unknown> })
			| null;
		return host?.getState() ?? null;
	});
	expect(state).not.toBeNull();
	expect(state).toMatchObject({
		layout: "single",
		playback: { fps: 24 },
	});
	// Cell ids are generated per block, so check the positions, not the keys.
	expect(Object.values(state?.divider as Record<string, number>)).toEqual([30]);
});
