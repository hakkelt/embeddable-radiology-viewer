import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * The architecture regression (§16.3). Structural change 1 was "one
 * `RenderingEngine` per element": two viewers on one page must not share
 * anything, and a change to one must be invisible to the other.
 */
test.describe.configure({ mode: "serial" });

async function openPair(page: import("@playwright/test").Page) {
	const a = await ViewerHandle.open(page, {
		volume: "ct",
		viewers: "2",
		volume2: "dyn",
	});
	const b = new ViewerHandle(page, 1);
	await b.ready();
	return { a, b };
}

test("each viewer owns a distinct rendering engine", async ({ page }) => {
	await openPair(page);
	const ids = await page.evaluate(() =>
		// biome-ignore lint/suspicious/noExplicitAny: private-but-present element state
		(window as any).__volview.viewers.map(
			// biome-ignore lint/suspicious/noExplicitAny: see above
			(v: any) => v.block.getRenderingEngine().id,
		),
	);
	expect(ids).toHaveLength(2);
	expect(ids[0]).not.toBe(ids[1]);
});

test("a tool change on one viewer leaves the other alone", async ({ page }) => {
	const { a, b } = await openPair(page);
	await a.toolbar.selectTool("zoom");
	expect(await a.toolbar.activeTool()).toBe("zoom");
	expect(await b.toolbar.activeTool()).not.toBe("zoom");
});

test("a layout change on one viewer leaves the other alone", async ({
	page,
}) => {
	const { a, b } = await openPair(page);
	const before = await b.cellCount();
	await a.toolbar.layoutSelect.selectOption("mpr");
	await expect.poll(() => a.cellCount()).toBe(3);
	expect(await b.cellCount()).toBe(before);
});

test("a selection change on one viewer leaves the other alone", async ({
	page,
}) => {
	// Viewer B carries the `time` axis; A has none, so only B can move.
	const { a, b } = await openPair(page);
	await b.toolbar.playButton.click();
	await expect.poll(async () => (await b.selection()).time).toBeGreaterThan(0);
	await b.toolbar.playButton.click();
	expect(await a.selection()).toEqual({});
});

test("a window/level change on one viewer leaves the other alone", async ({
	page,
}) => {
	const { a, b } = await openPair(page);
	const beforeB = await b.stats("axial");
	const beforeA = await a.stats("axial");

	await a.toolbar.selectTool("wwwc");
	const box = (await a.canvas("axial").boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(
		box.x + box.width / 2 + 80,
		box.y + box.height / 2 + 40,
		{
			steps: 8,
		},
	);
	await page.mouse.up();

	await expect
		.poll(async () => (await a.stats("axial")).hash)
		.not.toBe(beforeA.hash);
	expect((await b.stats("axial")).hash).toBe(beforeB.hash);
});

test("destroying one viewer leaves the other rendering", async ({ page }) => {
	await openPair(page);
	await page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: harness reach-in
		(window as any).__volview.viewers[0].remove();
	});

	// The survivor is now the only `<volume-viewer>` in the document, so it is
	// addressed at index 0 — the removed element's handle is gone with it.
	await expect(page.locator("volume-viewer")).toHaveCount(1);
	const survivor = new ViewerHandle(page, 0);
	expect((await survivor.stats("axial")).variance).toBeGreaterThan(1);
});
