import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * §16.1 — the subset that also runs on firefox and webkit. Element upgrade, a
 * render, one manipulation tool, one PNG export. Anything a browser genuinely
 * cannot do is `fixme` with the reason, never quietly skipped.
 */
test.describe.configure({ mode: "serial" });

test("the element upgrades and renders", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	expect(
		await page.evaluate(
			() => customElements.get("volume-viewer") !== undefined,
		),
	).toBe(true);
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);
});

test("one manipulation tool takes the primary button", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await viewer.toolbar.selectTool("zoom");
	expect(await viewer.toolbar.activeTool()).toBe("zoom");
});

test("save image produces a PNG", async ({ page, browserName }) => {
	test.fixme(
		browserName === "webkit",
		"WebKit headless does not deliver a download event for a blob URL anchor",
	);
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	const download = page.waitForEvent("download", { timeout: 30_000 });
	await viewer.toolbar.role("save-image").click();
	const file = await download;
	expect(file.suggestedFilename()).toMatch(/^volview-\d+\.png$/);
});
