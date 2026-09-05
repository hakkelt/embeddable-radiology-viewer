import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { installPageHelpers, ViewerHandle } from "../support/viewer";

/**
 * Phase 3 — motion. These checks need a real WebGL context and a live
 * `requestAnimationFrame`, so they run here rather than in the node unit suite.
 *
 * The four scenarios live on one page, `examples/motion-3d/`, selected by
 * `?scene=`. That page installs the standard harness, so everything here goes
 * through `ViewerHandle` / `ToolbarHandle` like the rest of the suite — only
 * `__LAST_RECORDING__`, which is this page's own export probe, is read directly.
 */

const PLAYBACK = "/examples/motion-3d/index.html?scene=playback";
const SWEEP = "/examples/motion-3d/index.html?scene=sweep";
const DUAL_TIME = "/examples/motion-3d/index.html?scene=dual-time";
const ORBIT = "/examples/motion-3d/index.html?scene=orbit";

/** Open one scene and wait for its first paint. */
async function openScene(page: Page, url: string): Promise<ViewerHandle> {
	await installPageHelpers(page);
	await page.goto(url);
	const viewer = new ViewerHandle(page);
	await viewer.ready();
	return viewer;
}

/** Current `time` index the primary controller is displaying. */
async function timeIndex(viewer: ViewerHandle): Promise<number> {
	return (await viewer.selection()).time ?? -1;
}

test("play advances the time axis, pause halts it", async ({ page }) => {
	const viewer = await openScene(page, PLAYBACK);

	expect(await timeIndex(viewer)).toBe(0);

	await viewer.toolbar.playButton.click();
	await expect
		.poll(() => timeIndex(viewer), { timeout: 10_000 })
		.toBeGreaterThan(0);

	await viewer.toolbar.playButton.click(); // pause
	const a = await timeIndex(viewer);
	await page.waitForTimeout(600);
	expect(await timeIndex(viewer)).toBe(a);
});

test("APNG export downloads a file and restores the selection", async ({
	page,
}) => {
	const viewer = await openScene(page, PLAYBACK);

	await viewer.toolbar.openPopover("export-menu");
	const downloadPromise = page.waitForEvent("download", { timeout: 45_000 });
	await viewer.toolbar.clickRecord();
	const download = await downloadPromise;

	expect(download.suggestedFilename()).toMatch(/^volview-axis-\d+\.png$/);

	// biome-ignore lint/suspicious/noExplicitAny: window reach-in
	const rec = await page.evaluate(() => (window as any).__LAST_RECORDING__);
	expect(rec?.format).toBe("apng");
	expect(rec?.size).toBeGreaterThan(1024);

	expect(await timeIndex(viewer)).toBe(0);
});

test("divider sweep export restores the divider position", async ({ page }) => {
	const viewer = await openScene(page, SWEEP);

	const before = await viewer.dividerPercent();
	expect(before).toBeGreaterThan(0);

	await viewer.toolbar.openPopover("export-menu");
	const downloadPromise = page.waitForEvent("download", { timeout: 45_000 });
	await viewer.toolbar.clickRecord();
	await downloadPromise;

	expect(await viewer.dividerPercent()).toBe(before);
});

test("the t₂ slider moves only the comparison series", async ({ page }) => {
	const viewer = await openScene(page, DUAL_TIME);

	const state = async () => ({
		prim: (await viewer.selection()).time ?? -1,
		comp: (await viewer.comparisonSelection()).time ?? -1,
	});

	const t2 = viewer.toolbar
		.group("compare")
		.locator('input[aria-label="Comparison time"]');
	await expect(t2).toBeEnabled(); // default time policy is "offset"

	const start = await state();
	await t2.fill("7");
	await t2.dispatchEvent("input");

	await expect.poll(async () => (await state()).comp).toBe(7);
	expect((await state()).prim).toBe(start.prim);
});

test("orbit export spins the 3D camera and restores it", async ({ page }) => {
	const viewer = await openScene(page, ORBIT);

	const camPos = async () =>
		(await viewer.camera("3d"))?.position as number[] | undefined;

	await viewer.toolbar.openPopover("export-menu");
	await page.selectOption('[aria-label="Animation track"]', "orbit");
	const before = await camPos();
	expect(before).toBeTruthy();

	const downloadPromise = page.waitForEvent("download", { timeout: 45_000 });
	await viewer.toolbar.clickRecord();
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toMatch(/^volview-orbit-\d+\.png$/);

	const after = await camPos();
	for (let i = 0; i < 3; i++) {
		expect(
			Math.abs((after as number[])[i] - (before as number[])[i]),
		).toBeLessThan(1e-6);
	}
});
