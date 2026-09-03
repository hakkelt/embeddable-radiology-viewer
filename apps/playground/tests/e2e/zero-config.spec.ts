import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §1, §5 — the regression that protects the plain-CT case from
 * N-dimensional complexity. A volume with `extra: []` gets Layout,
 * Manipulation, Measure and Output and *nothing else*; every data-driven group
 * is absent from the DOM, not merely hidden.
 */
test.describe.configure({ mode: "serial" });

test("a plain 3D volume renders", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	const stats = await viewer.stats("axial");
	expect(stats.variance).toBeGreaterThan(1);
});

test("no signal group for a real volume", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await expect(viewer.toolbar.group("signal")).toHaveCount(0);
});

test("no dimensions, playback or compare groups", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await expect(viewer.toolbar.group("dimensions")).toHaveCount(0);
	await expect(viewer.toolbar.group("playback")).toHaveCount(0);
	await expect(viewer.toolbar.group("compare")).toHaveCount(0);
});

test("no 3D group in an mpr layout", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr",
	});
	await expect(viewer.toolbar.group("3d")).toHaveCount(0);
});

test("manipulation, measure, layout and output are unconditional", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	for (const group of ["layout", "manipulation", "measure", "output"] as const)
		await expect(viewer.toolbar.group(group)).toHaveCount(1);
});

test("optional metadata is optional", async ({ page }) => {
	// dims + spacing + dtype + valueRanges only: no origin, direction or slope.
	const viewer = await ViewerHandle.open(page, { volume: "ct-minimal" });
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);
});

test("layout presets produce the documented cell counts", async ({ page }) => {
	const mpr3d = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr+3d",
	});
	expect(await mpr3d.cellCount()).toBe(4);
	await expect(mpr3d.toolbar.group("3d")).toHaveCount(1);

	const single = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	expect(await single.cellCount()).toBe(1);
});

test("an unknown layout falls back and logs once, without throwing", async ({
	page,
}) => {
	const warnings: string[] = [];
	page.on("console", (msg) => {
		if (msg.type() === "warning") warnings.push(msg.text());
	});
	const errors: string[] = [];
	page.on("pageerror", (err) => errors.push(String(err)));

	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "quad-oblique",
	});

	expect(await viewer.cellCount()).toBe(1); // documented default: single
	expect(errors).toEqual([]);
	expect(warnings.filter((w) => w.includes("quad-oblique"))).toHaveLength(1);
});
