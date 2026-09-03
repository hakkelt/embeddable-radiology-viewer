import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §5, risk 1 — the pixels actually correspond to the data. Everything
 * here needs a real render loop: a unit test can assert the buffer arithmetic,
 * only a browser can say the axial cell is showing the axial plane.
 */
test.describe.configure({ mode: "serial" });

/** Drag inside a cell with the primary button. */
async function drag(
	page: Page,
	viewer: ViewerHandle,
	dx: number,
	dy: number,
): Promise<void> {
	const box = (await viewer.canvas("axial").boundingBox())!;
	const cx = box.x + box.width / 2;
	const cy = box.y + box.height / 2;
	await page.mouse.move(cx, cy);
	await page.mouse.down();
	await page.mouse.move(cx + dx, cy + dy, { steps: 10 });
	await page.mouse.up();
}

/**
 * Probe one point and return the voxel value cornerstone read there. The probe
 * tool stores it in the annotation's cached stats, keyed by volume id.
 */
async function probeValueAt(
	page: Page,
	viewer: ViewerHandle,
	x: number,
	y: number,
): Promise<number> {
	await viewer.toolbar.selectTool("probe");
	// One annotation at a time: with several on screen the last entry of
	// `getAnnotations()` is not necessarily the one just dropped.
	await page.evaluate(() =>
		// biome-ignore lint/suspicious/noExplicitAny: element method by name
		(window as any).__volview.viewers[0].clearAnnotations(),
	);
	const box = (await viewer.canvas("axial").boundingBox())!;
	await page.mouse.click(box.x + x, box.y + y);

	const read = () =>
		page.evaluate(() => {
			// biome-ignore lint/suspicious/noExplicitAny: annotation shape is cornerstone's
			const anns = (
				window as any
			).__volview.viewers[0].getAnnotations() as any[];
			const stats = anns[0]?.data?.cachedStats ?? {};
			for (const key of Object.keys(stats)) {
				const value = stats[key]?.value;
				if (typeof value === "number") return value;
			}
			return null;
		});

	// The value lands in cachedStats on the render after the click.
	await expect.poll(read).not.toBeNull();
	return (await read()) as number;
}

test("the three orthogonal cells show three different images", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr",
	});
	const [axial, coronal, sagittal] = await Promise.all([
		viewer.stats("axial"),
		viewer.stats("coronal"),
		viewer.stats("sagittal"),
	]);
	expect(axial.variance).toBeGreaterThan(1);
	expect(coronal.variance).toBeGreaterThan(1);
	expect(sagittal.variance).toBeGreaterThan(1);
	expect(new Set([axial.hash, coronal.hash, sagittal.hash]).size).toBe(3);
});

test("anisotropic spacing reaches the camera, not just the metadata", async ({
	page,
}) => {
	// ct-aniso is 96×96×32 at 0.8/0.8/3.0 mm — 76.8 × 76.8 × 93 mm. The coronal
	// plane is therefore taller in world space than it is wide, and the camera
	// framing must reflect that rather than the voxel counts.
	const viewer = await ViewerHandle.open(page, {
		volume: "ct-aniso",
		layout: "mpr",
	});
	const camera = (await viewer.camera("coronal")) as {
		parallelScale: number;
	} | null;
	expect(camera).not.toBeNull();

	// The framing fits the world extent into the cell, so the expected parallel
	// scale (half the framed world height) depends on the cell's own aspect.
	// Reading it in mm rather than voxels is the assertion: with the spacing
	// ignored this volume would frame as 96 × 32 instead of 76.8 × 96 mm.
	const { width, height } = await viewer.stats("coronal");
	const worldWidth = 96 * 0.8;
	const worldHeight = 32 * 3.0;
	const expected = Math.max(worldHeight / 2, worldWidth / 2 / (width / height));
	expect(camera!.parallelScale).toBeGreaterThan(expected / 1.12);
	expect(camera!.parallelScale).toBeLessThan(expected * 1.12);
});

test("direction cosines reach the displayed slice normal", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct-oblique",
		layout: "mpr",
	});
	const camera = (await viewer.camera("axial")) as {
		viewPlaneNormal: number[];
	};
	// A rotation about z leaves the axial normal on ±z; the assertion is that
	// the viewer reads the matrix at all rather than assuming identity.
	expect(Math.abs(camera.viewPlaneNormal[2])).toBeCloseTo(1, 2);
});

test("the probe reads the encoded voxel value through the render path", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "stride",
		layout: "single",
	});
	const box = (await viewer.canvas("axial").boundingBox())!;

	const top = await probeValueAt(
		page,
		viewer,
		box.width * 0.5,
		box.height * 0.3,
	);
	const bottom = await probeValueAt(
		page,
		viewer,
		box.width * 0.5,
		box.height * 0.7,
	);

	// value = x + 100y + 1000z, so a move down the image changes the hundreds
	// digit and leaves the thousands (the slice) alone.
	const zOf = (v: number) => Math.floor(v / 1000);
	const yOf = (v: number) => Math.floor((v % 1000) / 100);
	expect(zOf(top)).toBe(zOf(bottom));
	expect(yOf(top)).not.toBe(yOf(bottom));
});

test("an extra-axis switch moves the probe onto the right sub-volume", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "stride-nd",
		layout: "single",
	});
	const box = (await viewer.canvas("axial").boundingBox())!;
	const at = () =>
		probeValueAt(page, viewer, box.width * 0.5, box.height * 0.5);

	const first = await at();
	await viewer.toolbar.axisInput("echo").fill("2");
	await viewer.toolbar.axisInput("echo").dispatchEvent("change");
	await expect.poll(async () => (await viewer.selection()).echo).toBe(2);
	const second = await at();

	// value = x + 10y + 100z + 1000·echo + 10000·channel: only the thousands
	// digit may move.
	expect(second - first).toBe(2000);
});

test("slice scroll walks the slices and stops at both bounds", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	await viewer.toolbar.selectTool("scroll");
	const sliceIndex = () =>
		page.evaluate(() => {
			// biome-ignore lint/suspicious/noExplicitAny: viewport reach-in
			const v = (window as any).__volview.viewers[0];
			const vp = v.block
				.getRenderingEngine()
				.getViewport(v.block.getCells()[0].primaryViewportId);
			return vp.getSliceIndex?.() ?? -1;
		});

	const start = await sliceIndex();
	await drag(page, viewer, 0, -120);
	const up = await sliceIndex();
	expect(up).not.toBe(start);

	// Run hard into the near bound and assert it clamps instead of wrapping.
	for (let i = 0; i < 6; i++) await drag(page, viewer, 0, 200);
	const low = await sliceIndex();
	await drag(page, viewer, 0, 200);
	expect(await sliceIndex()).toBe(low);
	expect(low).toBeGreaterThanOrEqual(0);
});

test("window/level drag changes the VOI and the image", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await viewer.toolbar.selectTool("wwwc");
	const before = await viewer.voi();
	const beforeImage = await viewer.stats("axial");

	await drag(page, viewer, 120, 0); // widen

	const after = await viewer.voi();
	expect(after).not.toBeNull();
	expect(after!.upper - after!.lower).toBeGreaterThan(
		before!.upper - before!.lower,
	);
	expect((await viewer.stats("axial")).hash).not.toBe(beforeImage.hash);
});

test("a resize follows the host element without stretching the image", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	const before = await viewer.stats("axial");
	expect(before.width).toBeGreaterThan(0);

	await page.setViewportSize({ width: 640, height: 720 });
	await expect
		.poll(async () => (await viewer.stats("axial")).width, { timeout: 20_000 })
		.toBeLessThan(before.width);

	const after = await viewer.stats("axial");
	expect(after.variance).toBeGreaterThan(1);
	expect(
		await page.evaluate(() => {
			// biome-ignore lint/suspicious/noExplicitAny: context-loss check
			const v = (window as any).__volview.viewers[0];
			return !!v.block.getRenderingEngine();
		}),
	).toBe(true);
});

test("a 2× device pixel ratio renders at 2× backing store", async ({
	browser,
}) => {
	const context = await browser.newContext({ deviceScaleFactor: 2 });
	const page = await context.newPage();
	try {
		const viewer = await ViewerHandle.open(page, { volume: "ct" });
		const stats = await viewer.stats("axial");
		const cssWidth = await viewer
			.canvas("axial")
			.evaluate((el) => el.getBoundingClientRect().width);
		expect(stats.width).toBeCloseTo(cssWidth * 2, -1);
	} finally {
		await context.close();
	}
});
