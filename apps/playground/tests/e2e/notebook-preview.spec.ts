import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";

/**
 * `embed="preview"` in the real widget bundle: the inlined coarse copy shows at
 * once, and the full volume replaces it when a kernel is there to send it.
 */
const BUNDLE = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../../../packages/notebook-py/src/kvader/static/widget.js",
);
test.skip(!existsSync(BUNDLE), "needs pnpm --filter @kvader/ui build:widget");

/** Mount the widget with a stand-in for the notebook's model object. */
async function mount(
	page: Page,
	opts: { kernel: "alive" | "dead"; compare?: boolean },
): Promise<void> {
	await page.route("**/preview-test/widget.js", (route) =>
		route.fulfill({ path: BUNDLE, contentType: "text/javascript" }),
	);
	await page.route("**/preview-test/", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: "<!doctype html><div id=host></div>",
		}),
	);
	await page.goto("/preview-test/");
	await page.evaluate(async ({ kernel, compare }) => {
		const meta = (n: number, spacing: number) => ({
			dims: [n, n, n],
			spacing: [spacing, spacing, spacing],
			extra: [],
			dtype: "float32",
			valueRanges: { magnitude: { lower: 0, upper: 2 * n } },
		});
		const samples = (n: number) => {
			const out = new Float32Array(n ** 3);
			for (let i = 0; i < out.length; i++)
				out[i] = (i % n) + (Math.floor(i / n) % n);
			return out;
		};
		const bytes = new Uint8Array(samples(16).buffer);
		let binary = "";
		for (const b of bytes) binary += String.fromCharCode(b);
		const side = {
			meta: meta(16, 2),
			preview: true,
			deliversComplex: false,
			embed: { encoding: "raw-float32", base64: btoa(binary) },
		};
		const values: Record<string, unknown> = {
			_config: {
				primary: side,
				comparison: compare ? side : null,
				layout: "single",
			},
			_state: "",
		};
		const listeners: ((...args: unknown[]) => void)[] = [];
		// biome-ignore lint/suspicious/noExplicitAny: test page globals
		const w = window as any;
		w.answers = [];
		const model = {
			get: (key: string) => values[key],
			set: (key: string, value: unknown) => {
				values[key] = value;
			},
			save_changes: () => undefined,
			on: (event: string, cb: (...args: unknown[]) => void) => {
				if (event === "msg:custom") listeners.push(cb);
			},
			off: () => undefined,
			send: (msg: { _id: number; op: string }) => {
				if (kernel === "dead") return;
				w.answers.push(() => {
					const reply =
						msg.op === "getMeta"
							? [{ _id: msg._id, meta: meta(32, 1) }, []]
							: [{ _id: msg._id }, [new DataView(samples(32).buffer)]];
					for (const cb of listeners) cb(...reply);
				});
			},
		};
		const url = "/preview-test/widget.js";
		const { default: widget } = await import(url);
		await widget.render({ model, el: document.getElementById("host") });
		w.viewer = document.querySelector("kvader-viewer");
	}, opts);
}

const shown = (page: Page) =>
	page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: test page globals
		const v = (window as any).viewer;
		const camera = v.block
			.getRenderer()
			.getCamera(v.block.getCells()[0].primaryViewportId);
		return {
			dims: v.currentController.meta.dims[0],
			comparisonDims: v.currentComparisonController?.meta.dims[0],
			voi: v.block.getPrimaryVoi(),
			scale: Math.round(camera.parallelScale * 100),
			focal: camera.focalPoint.map(Math.round),
			slices: v.block.getSliceCount(),
		};
	});

/** Let the stand-in kernel answer everything it is asked. */
const answerAll = (page: Page) =>
	page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: test page globals
		for (const answer of (window as any).answers.splice(0)) answer();
	});

test("a live kernel replaces the preview without moving the view", async ({
	page,
}) => {
	await mount(page, { kernel: "alive", compare: true });
	const before = await shown(page);
	expect(before.dims).toBe(16);

	// The user zooms and changes the window while the preview is up.
	await page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: test page globals
		const { block } = (window as any).viewer;
		const id = block.getCells()[0].primaryViewportId;
		block.getRenderer().updateCamera(id, { parallelScale: 9 });
		block.setPrimaryVoi({ lower: 5, upper: 11 });
	});
	const adjusted = await shown(page);

	await expect
		.poll(async () => {
			await answerAll(page);
			const s = await shown(page);
			return [s.dims, s.comparisonDims, s.slices];
		})
		.toEqual([32, 32, 32]);
	await expect.poll(async () => (await shown(page)).voi).toEqual(adjusted.voi);
	const after = await shown(page);
	expect(after.scale).toBe(900);
	expect(after.focal).toEqual(adjusted.focal);
});

test("without a kernel the preview stays", async ({ page }) => {
	await mount(page, { kernel: "dead" });
	await page.waitForTimeout(500);
	expect((await shown(page)).dims).toBe(16);
});
