import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §5 (named axes) and §10 (the Dimensions group). The rule being guarded
 * is that the toolbar is generated from the metadata: one selector per extra
 * axis, in declared order, with `time` arming the player instead.
 */
test.describe.configure({ mode: "serial" });

test("a time axis arms playback and gets no index selector", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "dyn" });
	await expect(viewer.toolbar.group("playback")).toHaveCount(1);
	await expect(viewer.toolbar.group("dimensions")).toHaveCount(0);
	await expect(viewer.toolbar.playButton).toHaveCount(1);
});

test("two extra axes render two selectors in declared order", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	const axes = await viewer.root
		.locator('[data-group="dimensions"] input[data-axis]')
		.evaluateAll((els) =>
			els.map((el) => (el as HTMLElement).dataset.axis ?? ""),
		);
	expect(axes).toEqual(["echo", "channel"]);
});

test("per-index labels and units reach the control", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	const echo = viewer.toolbar.axisInput("echo");
	await echo.fill("1");
	await echo.dispatchEvent("change");
	await expect.poll(async () => (await viewer.selection()).echo).toBe(1);
	// labels: ["10", …] with unit "ms" → "echo 1 · 20 ms"
	await expect(viewer.toolbar.axisInput("echo")).toHaveAttribute(
		"aria-label",
		"echo 1 · 20 ms",
	);
});

test("the selector moves the index, clamps, and changes the image", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	const before = await viewer.stats("axial");

	const channel = viewer.toolbar.axisInput("channel");
	await channel.fill("3");
	await channel.dispatchEvent("change");
	await expect.poll(async () => (await viewer.selection()).channel).toBe(3);
	await expect
		.poll(async () => (await viewer.stats("axial")).hash)
		.not.toBe(before.hash);

	// Bounds: 0 and size-1 hold, nothing wraps.
	await channel.fill("0");
	await channel.dispatchEvent("change");
	await expect.poll(async () => (await viewer.selection()).channel).toBe(0);
	await channel.fill("31");
	await channel.dispatchEvent("change");
	await expect.poll(async () => (await viewer.selection()).channel).toBe(31);
});

test.fixme("an out-of-range index is rejected rather than silently clamped", async ({
	page,
}) => {
	// The toolbar currently clamps a typed index into range and applies it, so
	// typing 99 silently shows channel 31. Spec §10 asks for a rejection the
	// user can see. Fails until the control reports the bad input.
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	const channel = viewer.toolbar.axisInput("channel");
	await channel.fill("99");
	await channel.dispatchEvent("change");
	expect((await viewer.selection()).channel).toBe(0);
	await expect(channel).toHaveAttribute("aria-invalid", "true");
});

test("duplicate reserved names: the first time axis wins", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "dup-time" });

	// The first `time` arms the player…
	await expect(viewer.toolbar.group("playback")).toHaveCount(1);
	// …and the second (`Time`) falls back to a plain selector.
	const axes = await viewer.root
		.locator('[data-group="dimensions"] input[data-axis]')
		.evaluateAll((els) =>
			els.map((el) => (el as HTMLElement).dataset.axis ?? ""),
		);
	expect(axes).toEqual(["Time"]);
});

test("no reduce or combine control exists anywhere in the toolbar", async ({
	page,
}) => {
	// Spec §1 puts reductions out of scope; this makes that mechanically
	// enforceable rather than a promise in prose.
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	const roles = await viewer.root
		.locator("[data-role]")
		.evaluateAll((els) =>
			els.map((el) => (el as HTMLElement).dataset.role ?? ""),
		);
	expect(roles.filter((r) => /rss|sum|mean|mip|project/i.test(r))).toEqual([]);
});

test("a dims/extra mismatch fails loudly at the element boundary", async ({
	page,
}) => {
	// One 16×12×8 volume of data, metadata claiming a 3-long `echo` axis on top.
	await page.goto("/examples/fixture/index.html?mismatch=1");
	await page.waitForFunction(() => window.__volview !== undefined);

	const message = await page.evaluate(async () => {
		try {
			await window.__volview!.ready;
			return null;
		} catch (err) {
			return String(err);
		}
	});

	expect(message).not.toBeNull();
	expect(message).toContain("1536"); // what it got
	expect(message).toContain("4608"); // what the metadata implies
	// And the page says so rather than sitting on an empty canvas.
	await expect(page.locator("#status")).toContainText("error");
});

test.fixme("twelve axes collapse into a popover without pushing the tools off screen", async ({
	page,
}) => {
	// The Dimensions group renders one selector per axis with no overflow
	// behaviour, so twelve axes push the later groups out of the block. Spec
	// §10's popover is not built yet.
	const viewer = await ViewerHandle.open(page, { volume: "twelve" });
	const block = (await viewer.root.boundingBox())!;
	const manipulation = (await viewer.toolbar
		.group("manipulation")
		.boundingBox())!;
	expect(manipulation.x).toBeGreaterThanOrEqual(block.x);
	expect(manipulation.x + manipulation.width).toBeLessThanOrEqual(
		block.x + block.width,
	);
});
