import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

/**
 * Phase 3 — motion. These checks need a real WebGL context and a live
 * `requestAnimationFrame`, so they run here rather than in the node unit suite.
 *
 * Playwright's CSS selector engine pierces open shadow roots, so a control
 * inside `<volume-viewer>`'s → `<volume-toolbar>`'s shadow is reachable by a
 * plain selector.
 *
 * The four scenarios live on one page, `examples/motion-3d/`, selected by
 * `?scene=`. It exposes the same globals the phase-3 pages did:
 * `window.__viewer`, `window.__PHASE3_READY__`, `window.__LAST_RECORDING__`.
 */

const PLAYBACK = "/examples/motion-3d/index.html?scene=playback";
const SWEEP = "/examples/motion-3d/index.html?scene=sweep";
const DUAL_TIME = "/examples/motion-3d/index.html?scene=dual-time";
const ORBIT = "/examples/motion-3d/index.html?scene=orbit";

async function waitReady(page: Page) {
	await page.waitForFunction(
		// biome-ignore lint/suspicious/noExplicitAny: window reach-in
		() => (window as any).__PHASE3_READY__ === true,
		null,
		{ timeout: 30_000 },
	);
}

/** Current `time` index the primary controller is displaying. */
function timeIndex(page: Page) {
	// biome-ignore lint/suspicious/noExplicitAny: window reach-in
	return page.evaluate(
		() => (window as any).__viewer?.currentController?.selection?.time ?? -1,
	);
}

/** Divider percent the block is currently at. */
function dividerPos(page: Page) {
	// biome-ignore lint/suspicious/noExplicitAny: window reach-in
	return page.evaluate(
		() => (window as any).__viewer?.block?.getDividerPosition?.() ?? -1,
	);
}

test("play advances the time axis, pause halts it", async ({ page }) => {
	await page.goto(PLAYBACK);
	await waitReady(page);

	expect(await timeIndex(page)).toBe(0);

	const playButton = page.locator('[data-group="playback"] button').first();
	await playButton.click();

	await expect
		.poll(() => timeIndex(page), { timeout: 10_000 })
		.toBeGreaterThan(0);

	await playButton.click(); // pause
	const a = await timeIndex(page);
	await page.waitForTimeout(600);
	expect(await timeIndex(page)).toBe(a);
});

test("APNG export downloads a file and restores the selection", async ({
	page,
}) => {
	await page.goto(PLAYBACK);
	await waitReady(page);

	const downloadPromise = page.waitForEvent("download", { timeout: 45_000 });
	await page.locator('[data-role="record"]').click();
	const download = await downloadPromise;

	expect(download.suggestedFilename()).toMatch(/^volview-axis-\d+\.png$/);

	// biome-ignore lint/suspicious/noExplicitAny: window reach-in
	const rec = await page.evaluate(() => (window as any).__LAST_RECORDING__);
	expect(rec?.format).toBe("apng");
	expect(rec?.size).toBeGreaterThan(1024);

	expect(await timeIndex(page)).toBe(0);
});

test("divider sweep export restores the divider position", async ({ page }) => {
	await page.goto(SWEEP);
	await waitReady(page);

	const before = await dividerPos(page);
	expect(before).toBeGreaterThan(0);

	const downloadPromise = page.waitForEvent("download", { timeout: 45_000 });
	await page.locator('[data-role="record"]').click();
	await downloadPromise;

	expect(await dividerPos(page)).toBe(before);
});

test("the t₂ slider moves only the comparison series", async ({ page }) => {
	await page.goto(DUAL_TIME);
	await waitReady(page);

	const state = () =>
		page.evaluate(() => {
			// biome-ignore lint/suspicious/noExplicitAny: window reach-in
			const v = (window as any).__viewer;
			return {
				prim: v.currentController?.selection?.time ?? -1,
				comp: v.currentComparisonController?.selection?.time ?? -1,
			};
		});

	const t2 = page.locator(
		'[data-group="compare"] input[aria-label="Comparison time"]',
	);
	await expect(t2).toBeEnabled(); // default time policy is "offset"

	const start = await state();
	await t2.fill("7");
	await t2.dispatchEvent("input");

	await expect.poll(async () => (await state()).comp).toBe(7);
	expect((await state()).prim).toBe(start.prim);
});

test("orbit export spins the 3D camera and restores it", async ({ page }) => {
	await page.goto(ORBIT);
	await waitReady(page);

	const camPos = () =>
		page.evaluate(() => {
			// biome-ignore lint/suspicious/noExplicitAny: window reach-in
			const b = (window as any).__viewer.block;
			const id = b.volume3dViewportIds[0];
			return b.getRenderingEngine().getViewport(id).getCamera().position as
				| number[]
				| undefined;
		});

	await page.selectOption('[aria-label="Animation track"]', "orbit");
	const before = await camPos();
	expect(before).toBeTruthy();

	const downloadPromise = page.waitForEvent("download", { timeout: 45_000 });
	await page.locator('[data-role="record"]').click();
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toMatch(/^volview-orbit-\d+\.png$/);

	const after = await camPos();
	for (let i = 0; i < 3; i++) {
		expect(
			Math.abs((after as number[])[i] - (before as number[])[i]),
		).toBeLessThan(1e-6);
	}
});
