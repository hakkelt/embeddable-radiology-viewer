import { expect, test } from "../support/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Named axes and the Dimensions group. The rule being guarded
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
	await viewer.toolbar.setAxis("echo", 1);
	await expect.poll(async () => (await viewer.selection()).echo).toBe(1);
	// labels: ["10", …] with unit "ms"
	await expect(viewer.toolbar.axisInput("echo")).toHaveAttribute(
		"aria-label",
		"echo index, 20 ms",
	);
});

test("the selector moves the index, clamps, and changes the image", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	const before = await viewer.stats("axial");

	await viewer.toolbar.setAxis("channel", 3);
	await expect.poll(async () => (await viewer.selection()).channel).toBe(3);
	await expect
		.poll(async () => (await viewer.stats("axial")).hash)
		.not.toBe(before.hash);

	// Bounds: the first and the last hold, nothing wraps.
	await viewer.toolbar.setAxis("channel", 0);
	await expect.poll(async () => (await viewer.selection()).channel).toBe(0);
	await viewer.toolbar.setAxis("channel", 31);
	await expect.poll(async () => (await viewer.selection()).channel).toBe(31);
});

test("an out-of-range index is rejected rather than silently clamped", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	const channel = viewer.toolbar.axisInput("channel");
	await channel.fill("99");
	await channel.press("Enter");
	expect((await viewer.selection()).channel).toBe(0);
	await expect(channel).toHaveAttribute("aria-invalid", "true");

	// Leaving the field brings back the number of what is on screen.
	await channel.blur();
	await expect(channel).toHaveValue("1");
	await expect(channel).not.toHaveAttribute("aria-invalid", "true");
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
	// Reductions are out of scope; this makes that mechanically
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
	await page.waitForFunction(() => window.__kvader !== undefined);

	const message = await page.evaluate(async () => {
		try {
			await window.__kvader!.ready;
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

test("twelve axes collapse into a menu that leaves the tools on screen", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "twelve" });
	const block = (await viewer.root.boundingBox())!;
	for (const group of ["manipulation", "output"] as const) {
		const box = (await viewer.toolbar.group(group).boundingBox())!;
		expect(box.x).toBeGreaterThanOrEqual(block.x);
		expect(box.x + box.width).toBeLessThanOrEqual(block.x + block.width);
	}
	await viewer.toolbar.open("axes");
	const fields = viewer.toolbar.menu("axes").locator("input[data-axis]");
	expect(await fields.count()).toBeGreaterThan(10);
	await fields.last().scrollIntoViewIfNeeded();
	await expect(fields.last()).toBeInViewport();
});

test("a time series is not taken for a reduced image", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "dyn" });
	const state = () =>
		page.evaluate(() => {
			const { engine } = (window as any).__kvader.viewers[0].block.renderer;
			const [viewport] = engine.getViewports();
			return viewport
				.getFidelityLines()
				.map((line: any) => line.record.missing as number);
		});
	await expect.poll(state).toEqual([0]);
	// Nor after a step to another frame.
	await viewer.toolbar.role("frame").fill("5");
	await expect.poll(async () => (await viewer.selection()).time).toBe(5);
	await expect.poll(state).toEqual([0]);
	const label = viewer.cell("axial").locator(".fi-label");
	await expect(label).toBeHidden();

	// A true warning can be read: cornerstone's red on black.
	await label.evaluate((el) => {
		el.textContent = "Low Fidelity";
		(el.parentElement as HTMLElement).dataset.state = "lossy";
	});
	await expect(label).toBeVisible();
	await expect(label).toHaveCSS("color", "rgb(255, 32, 32)");
	await expect(label).toHaveCSS("background-color", "rgb(0, 0, 0)");
});
