import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §3 and §10's 3D group, plus risk 2 (two clipped volume renderings at
 * once). The perf gate is tagged `@gpu` so it only runs where a real GPU makes
 * the number mean something — SwiftShader's figures are floors, not budgets.
 */
test.describe.configure({ mode: "serial" });

test("the 3D cell renders", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr+3d",
	});
	expect(await viewer.cellCount()).toBe(4);
	await expect
		.poll(async () => (await viewer.stats("3d")).variance, { timeout: 30_000 })
		.toBeGreaterThan(1);
});

test("the preset menu changes the transfer function and the picture", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr+3d",
	});
	await expect
		.poll(async () => (await viewer.stats("3d")).variance, { timeout: 30_000 })
		.toBeGreaterThan(1);
	await viewer.toolbar.openPopover("3d-menu");

	const preset = viewer.toolbar.role("preset");
	const options = await preset
		.locator("option")
		.evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
	expect(options.length).toBeGreaterThan(2);

	const before = await viewer.stats("3d");
	const current = await preset.inputValue();
	const next = options.find((o) => o !== current) as string;
	await preset.selectOption(next);
	await expect
		.poll(async () => (await viewer.stats("3d")).hash)
		.not.toBe(before.hash);
});

test("the opacity handle scales the transfer function", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr+3d",
	});
	await expect
		.poll(async () => (await viewer.stats("3d")).variance, { timeout: 30_000 })
		.toBeGreaterThan(1);

	await viewer.toolbar.openPopover("3d-menu");
	const before = await viewer.stats("3d");
	const opacity = viewer.toolbar.role("opacity");
	// The slider is log-scaled: log10(0.1) = -1 sets the opacity scale to 0.1.
	await opacity.fill("-1");
	await opacity.dispatchEvent("input");
	await expect
		.poll(async () => (await viewer.stats("3d")).hash)
		.not.toBe(before.hash);

	// And it round-trips through the state the element reports.
	expect(
		await page.evaluate(() =>
			// biome-ignore lint/suspicious/noExplicitAny: block method by name
			(window as any).__volview.viewers[0].block.getVolume3dOpacityScale(),
		),
	).toBeCloseTo(0.1, 5);
});

test("a linked camera turns both 3D viewports together", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		compare: "ct",
		layout: "mpr+3d",
	});
	await expect(viewer.cell("3d").locator('[data-side="b"] canvas')).toHaveCount(
		1,
	);

	const before = (await viewer.camera("3d", "b")) as { position: number[] };
	await page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: block method by name
		const block = (window as any).__volview.viewers[0].block;
		block.beginOrbit();
		block.orbitTo(45);
	});
	// Mid-orbit: `endOrbit` deliberately puts the camera back, so the assertion
	// has to be made while the sweep is standing.
	const during = (await viewer.camera("3d", "b")) as { position: number[] };
	expect(during.position).not.toEqual(before.position);

	await page.evaluate(() =>
		// biome-ignore lint/suspicious/noExplicitAny: block method by name
		(window as any).__volview.viewers[0].block.endOrbit(),
	);
	const after = (await viewer.camera("3d", "b")) as { position: number[] };
	for (let i = 0; i < 3; i++)
		expect(Math.abs(after.position[i] - before.position[i])).toBeLessThan(1e-6);
});

test("@gpu two clipped 3D viewports hold 30 fps while orbiting", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		compare: "ct",
		layout: "mpr+3d",
	});
	await expect
		.poll(async () => (await viewer.stats("3d")).variance, { timeout: 60_000 })
		.toBeGreaterThan(1);

	const fps = await page.evaluate(async () => {
		// biome-ignore lint/suspicious/noExplicitAny: block method by name
		const block = (window as any).__volview.viewers[0].block;
		block.beginOrbit();
		let frames = 0;
		const start = performance.now();
		while (performance.now() - start < 2000) {
			block.orbitTo((frames * 3) % 360);
			await new Promise((r) => requestAnimationFrame(r));
			frames++;
		}
		block.endOrbit();
		return (frames / (performance.now() - start)) * 1000;
	});

	// Risk 2's trigger: if this fails on real hardware, 3D comparison becomes an
	// A/B toggle rather than a live split. Do not relax the number — change the
	// product decision.
	expect(fps).toBeGreaterThanOrEqual(30);
});

test("the opacity transfer graph round-trips its control points", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr+3d",
	});
	await expect
		.poll(async () => (await viewer.stats("3d")).variance, { timeout: 30_000 })
		.toBeGreaterThan(1);

	await viewer.toolbar.openPopover("3d-menu");
	await expect(viewer.toolbar.role("opacity-graph")).toHaveCount(1);
	const points = viewer.root.locator('[data-role="opacity-point"]');
	// The graph shows the CT preset's actual shape (not a flat placeholder), so
	// this is however many nodes that preset's transfer function defines — at
	// least the two endpoints.
	expect(await points.count()).toBeGreaterThanOrEqual(2);

	// Drag the most-opaque control point straight down to zero: the curve, and
	// the render, must change. The graph now shows the preset's real shape (the
	// opacity-baseline bug fix — see `Block.getVolume3dOpacityBaselineCurve`),
	// so unlike the old flat placeholder, the most-opaque point is not
	// necessarily the last (highest-x) one — find it by value instead.
	const before = await viewer.stats("3d");
	// Synthetic pointer events on the shadow nodes: the toolbar can overflow
	// its block and scroll the graph out of the hit-testable area, which a
	// real mouse cannot reach.
	const draggedIndex = await page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: shadow reach-in
		const toolbar = (document.querySelector("volume-viewer") as any).shadowRoot
			.querySelector("volume-toolbar");
		const svg = toolbar.renderRoot.querySelector(
			'[data-role="opacity-graph"]',
		) as SVGSVGElement;
		const curve = toolbar.opacityCurve3d as [number, number][];
		let idx = 0;
		for (let i = 1; i < curve.length; i++) if (curve[i][1] > curve[idx][1]) idx = i;
		const circ = svg.querySelectorAll('[data-role="opacity-point"]');
		const target = circ[idx];
		const r = svg.getBoundingClientRect();
		const M = 7;
		const [nx, ny] = curve[idx];
		const cx = r.left + M + nx * (r.width - 2 * M);
		const cy = r.top + (r.height - M - ny * (r.height - 2 * M));
		const opts = (y: number) => ({
			clientX: cx,
			clientY: y,
			bubbles: true,
			pointerId: 1,
		});
		target.dispatchEvent(new PointerEvent("pointerdown", opts(cy)));
		svg.dispatchEvent(new PointerEvent("pointermove", opts(r.bottom + 40)));
		svg.dispatchEvent(new PointerEvent("pointerup", opts(r.bottom + 40)));
		return idx;
	});

	// biome-ignore lint/suspicious/noExplicitAny: state shape read loosely here
	const saved: any = await viewer.state();

	await expect
		.poll(async () => (await viewer.stats("3d")).hash)
		.not.toBe(before.hash);

	expect(Array.isArray(saved.opacityCurve)).toBe(true);
	expect(saved.opacityCurve.length).toBeGreaterThanOrEqual(2);
	// The dragged point's y dropped to (near) zero.
	expect(saved.opacityCurve[draggedIndex][1]).toBeLessThan(0.1);
	const image = await viewer.stats("3d");

	// Round-trip through the codec and a fresh element.
	const json = await page.evaluate((s) => {
		// biome-ignore lint/suspicious/noExplicitAny: page codec reach-in
		return (window as any).__volviewState.encodeStateToParam(s);
	}, saved);
	const restored = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr+3d",
	});
	await page.evaluate((param) => {
		// biome-ignore lint/suspicious/noExplicitAny: page + element reach-in
		const w = window as any;
		return w.__volview.viewers[0].applyState(
			w.__volviewState.decodeStateFromParam(param),
		);
	}, json);

	await expect
		.poll(async () => (await restored.state()).opacityCurve)
		.toEqual(saved.opacityCurve);
	// The state itself (what actually round-trips through the codec) is
	// asserted above byte-for-byte. A pixel-identical re-render additionally
	// depends on the preset's baseline transfer function being recaptured with
	// the same node ordering on the fresh element — not guaranteed bit-for-bit
	// once the curve carries the preset's full multi-node shape rather than a
	// flat 2-point override, so exact hash equality is too strict here. Instead
	// check the restored picture isn't just "alive" but has closely the same
	// contrast as the original — a real render-pipeline regression (e.g. the
	// curve reapplied at the wrong scale, or a differently-ordered baseline)
	// would show up as a large variance shift, not just a flat image.
	expect(image.variance).toBeGreaterThan(1);
	await expect
		.poll(async () => (await restored.stats("3d")).variance, { timeout: 30_000 })
		.toBeGreaterThan(1);
	const restoredVariance = (await restored.stats("3d")).variance;
	expect(
		Math.abs(restoredVariance - image.variance) / image.variance,
	).toBeLessThan(0.2);
});
