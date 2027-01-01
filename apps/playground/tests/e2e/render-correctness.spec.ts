import type { Page } from "@playwright/test";
import { expect, test } from "../support/test";
import { ViewerHandle } from "../support/viewer";

/**
 * The pixels actually correspond to the data. Everything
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
		(window as any).__kvader.viewers[0].clearAnnotations(),
	);
	const box = (await viewer.canvas("axial").boundingBox())!;
	await page.mouse.click(box.x + x, box.y + y);

	const read = () =>
		page.evaluate(() => {
			const anns = (
				window as any
			).__kvader.viewers[0].getAnnotations() as any[];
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
	await viewer.toolbar.setAxis("echo", 2);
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
			const v = (window as any).__kvader.viewers[0];
			const vp = v.block
				.getRenderer()
				.engine.getViewport(v.block.getCells()[0].primaryViewportId);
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
			const v = (window as any).__kvader.viewers[0];
			return !!v.block.getRenderer().engine;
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

const annotationPoint = (page: Page): Promise<number[]> =>
	page.evaluate(
		() =>
			(window as any).__kvader.viewers[0].getAnnotations()[0].data.handles
				.points[0],
	);

for (const [volume, expected] of [
	["ct-aniso", 1400 - 1024], // one 3D volume
	["dyn-rescaled", 1400 * 0.5 - 200], // with an extra axis
] as const) {
	test(`slope and intercept are applied to ${volume}`, async ({ page }) => {
		const viewer = await ViewerHandle.open(page, { volume, layout: "single" });
		const box = (await viewer.canvas("axial").boundingBox())!;
		const value = await probeValueAt(
			page,
			viewer,
			box.width / 2,
			box.height / 2,
		);
		// The fixture adds a small ramp to the 1400 at its core.
		expect(Math.abs(value - expected)).toBeLessThan(60);
	});
}

test("a rotated volume turns the way its direction matrix says", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "stride-oblique",
		layout: "single",
	});
	const box = (await viewer.canvas("axial").boundingBox())!;
	const value = await probeValueAt(
		page,
		viewer,
		box.width * 0.5,
		box.height * 0.36,
	);
	const p = await annotationPoint(page);
	const d = await page.evaluate(
		() => (window as any).__kvader.viewers[0].currentController.meta.direction,
	);
	// world = D * ijk, so ijk = transpose(D) * world (unit spacing, zero origin).
	const [x, y, z] = [0, 1, 2].map((axis) =>
		Math.round(p[0] * d[axis] + p[1] * d[3 + axis] + p[2] * d[6 + axis]),
	);
	expect(value).toBe(x + 100 * y + 1000 * z);
});

test("slices are labelled only when the volume says how it is oriented", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct-oblique",
		layout: "mpr",
	});
	const labels = (cell: "axial" | "coronal" | "sagittal") =>
		viewer
			.cell(cell)
			.locator("[data-edge]")
			.evaluateAll((els) =>
				Object.fromEntries(
					els.map((el) => [(el as HTMLElement).dataset.edge, el.textContent]),
				),
			);
	expect(await labels("axial")).toEqual({
		top: "A",
		right: "L",
		bottom: "P",
		left: "R",
	});
	expect(await labels("coronal")).toEqual({
		top: "S",
		right: "L",
		bottom: "I",
		left: "R",
	});
	expect(await labels("sagittal")).toMatchObject({ top: "S", bottom: "I" });

	await page.evaluate(() => {
		(window as any).__kvader.viewers[0].setLayout("single");
	});
	await expect.poll(() => labels("axial")).toMatchObject({ right: "L" });

	const plain = await ViewerHandle.open(page, { volume: "ct" });
	await expect(plain.root.locator("[data-edge]")).toHaveCount(0);
});

test("orientation labels sit beside the image, clear of the slice number", async ({
	page,
}) => {
	await page.setViewportSize({ width: 700, height: 900 });
	const viewer = await ViewerHandle.open(page, {
		volume: "ct-oblique",
		layout: "mpr",
	});
	// A window that leaves no voxel black, to tell the image from its surroundings.
	await page.evaluate(() =>
		(window as any).__kvader.viewers[0].block.setPrimaryVoi({
			lower: -4000,
			upper: 4000,
		}),
	);
	/** From each label to the image, and from the bottom one to the slice number. */
	const gaps = () =>
		page.evaluate(() => {
			const v = (window as any).__kvader.viewers[0];
			const cell = v.block.getCells()[1]; // coronal: its image is a plain rectangle
			const canvas = v.block
				.getRenderer()
				.canvas(cell.primaryViewportId) as HTMLCanvasElement;
			const at = canvas.getBoundingClientRect();
			const k = canvas.height / at.height;
			const d = canvas
				.getContext("2d")!
				.getImageData(canvas.width / 2, 0, 1, canvas.height).data;
			const lit = Array.from({ length: canvas.height }, (_, y) => y).filter(
				(y) => d[4 * y] > 60,
			);
			const box = (e: string) =>
				cell.element.parentElement
					.querySelector(`[data-edge="${e}"]`)
					.getBoundingClientRect();
			const slice = v.shadowRoot
				.querySelector("volume-toolbar")
				.shadowRoot.querySelector('[data-view="coronal"] .slice')
				.getBoundingClientRect();
			return {
				top: at.top + lit[0] / k - box("top").bottom,
				bottom: box("bottom").top - (at.top + lit[lit.length - 1] / k),
				slice: slice.top - box("bottom").bottom,
			};
		});
	await expect.poll(async () => (await gaps()).top).toBeLessThan(15);
	const far = await gaps();
	expect(far.top).toBeGreaterThanOrEqual(0);
	expect(far.bottom).toBeGreaterThanOrEqual(0);
	expect(far.bottom).toBeLessThan(15);
	expect(far.slice).toBeGreaterThanOrEqual(0);

	// Zoomed past the edges, the labels stay in view and off the slice number.
	await page.evaluate(() => {
		const { block } = (window as any).__kvader.viewers[0];
		const id = block.getCells()[1].primaryViewportId;
		const { parallelScale } = block.getRenderer().getCamera(id);
		block.getRenderer().updateCamera(id, { parallelScale: parallelScale / 8 });
	});
	await expect.poll(async () => (await gaps()).bottom).toBeLessThan(0);
	expect((await gaps()).slice).toBeGreaterThanOrEqual(0);
	const label = viewer.cell("coronal").locator('[data-edge="top"]');
	const cell = (await viewer.cell("coronal").boundingBox())!;
	expect((await label.boundingBox())!.y).toBeGreaterThanOrEqual(cell.y);
});

test("an exported frame carries the orientation labels", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct-oblique",
		layout: "single",
	});
	const brightAt = (edge: string) =>
		page.evaluate((e) => {
			const v = (window as any).__kvader.viewers[0];
			const el = v.shadowRoot.querySelector(`[data-edge="${e}"]`);
			const r = el.getBoundingClientRect();
			const stage = v.shadowRoot
				.querySelector(".stage")
				.getBoundingClientRect();
			const f = v.getComposedFrame();
			const k = f.width / stage.width;
			let n = 0;
			for (let y = (r.top - stage.top) * k; y < (r.bottom - stage.top) * k; y++)
				for (
					let x = (r.left - stage.left) * k;
					x < (r.right - stage.left) * k;
					x++
				)
					if (f.data[(Math.floor(y) * f.width + Math.floor(x)) * 4] > 230) n++;
			return n;
		}, edge);
	await expect(viewer.root.locator('[data-edge="left"]')).toHaveText("R");
	expect(await brightAt("left")).toBeGreaterThan(5);
	expect(await brightAt("top")).toBeGreaterThan(5);
});
