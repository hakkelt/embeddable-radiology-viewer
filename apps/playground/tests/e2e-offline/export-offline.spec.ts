import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

/**
 * Spec §12, §13, §14 — the product claim: a notebook exported to one HTML file
 * stays interactive with the kernel dead.
 *
 * The artifact is the real one — `scripts/export_notebook.py` runs a notebook
 * with nbclient and converts it with nbconvert, exactly as a user would.
 *
 * Where the claim stands today: the *viewer* is genuinely single-file (its
 * bundle, worker and data are all inline), but nbconvert's own page shell still
 * loads require.js, `@jupyter-widgets/html-manager` and anywidget from CDNs, so
 * a fully offline open mounts nothing. That gap is asserted below as an
 * expected failure rather than hidden: it turns green the day the shell is
 * vendored, and it names the hosts in the meantime.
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
const BUNDLE = path.join(NOTEBOOK_PKG, "src/volview/static/widget.js");

const ONE = path.join(OUT_DIR, "one-viewer.html");
const TWO = path.join(OUT_DIR, "two-viewers.html");

test.beforeAll(async () => {
	test.skip(
		!existsSync(PYTHON) || !existsSync(BUNDLE),
		"needs packages/notebook-py/.venv and the widget bundle " +
			"(pnpm --filter @volview/ui build:widget)",
	);
	if (existsSync(ONE) && existsSync(TWO)) return;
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
		const host = document.querySelectorAll("volume-viewer")[i];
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
	await page.waitForSelector("volume-viewer", { timeout: 60_000 });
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
	// show up here. The bundle, its compute worker and the volume are all inline.
	// The one local miss belongs to the notebook shell: requirejs looks for
	// `anywidget` next to the document before falling back to its CDN copy.
	// Everything else — the volview bundle, its compute worker, the volume —
	// is inline, so nothing else may appear.
	expect(fileRequests.filter((u) => !u.endsWith("/anywidget.js"))).toEqual([]);
});

test.fail("a fully offline open mounts the viewer", async ({ page }) => {
	// Expected failure: nbconvert's shell fetches require.js,
	// @jupyter-widgets/html-manager and anywidget from CDNs, so with the
	// network gone the widget never mounts and no `<volume-viewer>` appears.
	// Vendoring those into the exported HTML is what makes spec §12 true.
	await open(page, ONE, { offline: true });
	await page.waitForSelector("volume-viewer", { timeout: 20_000 });
	expect((await stats(page)).variance).toBeGreaterThan(1);
});

test("the export's remaining network dependencies are only the notebook shell", async ({
	page,
}) => {
	const remote = await open(page, ONE);
	await waitPainted(page);

	// Nothing of volview's own is fetched: every remote host here belongs to the
	// notebook shell. If a volview asset ever appears in this list, the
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
		.locator("volume-viewer canvas")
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
		.locator("volume-viewer canvas")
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

test.fixme("a representation switch works offline on an embedded complex volume", async () => {
	// `view()` embeds a real projection of a complex array, so the exported
	// file holds no complex payload to switch representations on (spec §12).
});

test.fixme("the exported page opens on the author's saved view", async () => {
	// `view()` writes no serialized `ViewerState` into the export, so it always
	// opens on the defaults rather than the author's slice, VOI and divider
	// (spec §14.3).
});
