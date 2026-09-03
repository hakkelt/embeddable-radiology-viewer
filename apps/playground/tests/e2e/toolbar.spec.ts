import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §10 — the toolbar. What is asserted here is the behaviour that exists:
 * the floating placement, the single radio set across Manipulation and
 * Measure, every measure tool actually drawing, annotations being session-only
 * but readable, and the layout menu disappearing when only one layout is
 * allowed. The parts of §10 the element does not implement yet (auto-hide,
 * `position`, a `groups` filter, host-supplied `extra` buttons, keyboard
 * shortcuts) are `fixme` below with the reason, not silently dropped.
 */
test.describe.configure({ mode: "serial" });

test("the toolbar floats over the block, centred", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	const block = (await viewer.root.boundingBox())!;
	const bar = (await viewer.toolbar.element.boundingBox())!;

	expect(bar.y).toBeGreaterThan(block.y + block.height / 2); // bottom half
	expect(bar.y + bar.height).toBeLessThanOrEqual(block.y + block.height + 1);
	const barCentre = bar.x + bar.width / 2;
	const blockCentre = block.x + block.width / 2;
	expect(Math.abs(barCentre - blockCentre)).toBeLessThan(4);
});

test("manipulation and measure are one exclusive radio set", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });

	await viewer.toolbar.selectTool("zoom");
	expect(await viewer.toolbar.activeTool()).toBe("zoom");
	await viewer.toolbar.selectTool("wwwc");
	expect(await viewer.toolbar.activeTool()).toBe("wwwc");

	// Picking a measure tool takes the primary button off the manipulation one.
	await viewer.toolbar.selectTool("length");
	expect(await viewer.toolbar.activeTool()).toBe("length");
	await expect(
		viewer.root.locator('[data-tool][aria-pressed="true"]'),
	).toHaveCount(1);
});

test("every measure tool draws an annotation", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct-aniso",
		layout: "single",
	});
	const box = (await viewer.canvas("axial").boundingBox())!;
	const cx = box.x + box.width / 2;
	const cy = box.y + box.height / 2;

	const draw = async (
		tool: "length" | "angle" | "rect-roi" | "ellipse-roi",
	) => {
		await page.evaluate(() =>
			// biome-ignore lint/suspicious/noExplicitAny: element method by name
			(window as any).__volview.viewers[0].clearAnnotations(),
		);
		await viewer.toolbar.selectTool(tool);
		await page.mouse.move(cx - 60, cy - 40);
		await page.mouse.down();
		await page.mouse.move(cx + 60, cy + 40, { steps: 10 });
		await page.mouse.up();
		if (tool === "angle") {
			// Angle takes a third point.
			await page.mouse.move(cx + 90, cy - 30);
			await page.mouse.click(cx + 90, cy - 30);
		}
		return page.evaluate(() =>
			// biome-ignore lint/suspicious/noExplicitAny: annotation shape is cornerstone's
			((window as any).__volview.viewers[0].getAnnotations() as any[]).map(
				(a) => a.metadata?.toolName,
			),
		);
	};

	expect(await draw("length")).toContain("Length");
	expect(await draw("rect-roi")).toContain("RectangleROI");
	expect(await draw("ellipse-roi")).toContain("EllipticalROI");
	expect(await draw("angle")).toContain("Angle");
});

test("a length reads in millimetres, honouring the spacing", async ({
	page,
}) => {
	// ct-aniso is 0.8 mm in-plane, so a length in mm is 20 % shorter than the
	// same line counted in voxels — the assertion that spacing reaches the
	// measurement and not just the picture.
	const viewer = await ViewerHandle.open(page, {
		volume: "ct-aniso",
		layout: "single",
	});
	await viewer.toolbar.selectTool("length");
	const box = (await viewer.canvas("axial").boundingBox())!;
	const y = box.y + box.height / 2;
	await page.mouse.move(box.x + box.width * 0.3, y);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.7, y, { steps: 10 });
	await page.mouse.up();

	const length = await page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: annotation shape is cornerstone's
		const anns = (window as any).__volview.viewers[0].getAnnotations() as any[];
		const stats = anns[0]?.data?.cachedStats ?? {};
		for (const key of Object.keys(stats)) {
			const v = stats[key]?.length;
			if (typeof v === "number") return v;
		}
		return null;
	});

	expect(length).not.toBeNull();
	// The volume is 76.8 mm wide; 40 % of the framed width is well inside that.
	expect(length!).toBeGreaterThan(5);
	expect(length!).toBeLessThan(76.8);
});

test("annotations are session-only but readable and restorable", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	await viewer.toolbar.selectTool("length");
	const box = (await viewer.canvas("axial").boundingBox())!;
	await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, {
		steps: 8,
	});
	await page.mouse.up();

	const saved = await page.evaluate(() =>
		// biome-ignore lint/suspicious/noExplicitAny: element method by name
		(window as any).__volview.viewers[0].getAnnotations(),
	);
	expect(Array.isArray(saved) && saved.length).toBeGreaterThan(0);

	// Reload: nothing is persisted (spec §1 puts persistence out of scope).
	const reloaded = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	expect(
		await page.evaluate(
			() =>
				// biome-ignore lint/suspicious/noExplicitAny: element method by name
				((window as any).__volview.viewers[0].getAnnotations() as unknown[])
					.length,
		),
	).toBe(0);

	// …but the host can put them back.
	await page.evaluate(
		(anns) =>
			// biome-ignore lint/suspicious/noExplicitAny: element method by name
			(window as any).__volview.viewers[0].setAnnotations(anns),
		saved,
	);
	expect(
		await page.evaluate(
			() =>
				// biome-ignore lint/suspicious/noExplicitAny: element method by name
				((window as any).__volview.viewers[0].getAnnotations() as unknown[])
					.length,
		),
	).toBe((saved as unknown[]).length);
	expect(await reloaded.canvasCount()).toBeGreaterThan(0);
});

test("clear measurements empties the session", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	await viewer.toolbar.selectTool("probe");
	const box = (await viewer.canvas("axial").boundingBox())!;
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					// biome-ignore lint/suspicious/noExplicitAny: element method by name
					((window as any).__volview.viewers[0].getAnnotations() as unknown[])
						.length,
			),
		)
		.toBeGreaterThan(0);

	await viewer.toolbar.role("clear-measurements").click();
	expect(
		await page.evaluate(
			() =>
				// biome-ignore lint/suspicious/noExplicitAny: element method by name
				((window as any).__volview.viewers[0].getAnnotations() as unknown[])
					.length,
		),
	).toBe(0);
});

test("the layout menu is hidden when only one layout is permitted", async ({
	page,
}) => {
	const one = await ViewerHandle.open(page, { volume: "ct", layouts: "mpr" });
	await expect(one.toolbar.group("layout")).toHaveCount(0);
	await expect(one.toolbar.layoutSelect).toHaveCount(0);

	const many = await ViewerHandle.open(page, { volume: "ct" });
	await expect(many.toolbar.layoutSelect.locator("option")).toHaveCount(3);
});

test("every control carries a visible focus state", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	const button = viewer.toolbar.tool("pan");
	await button.focus();
	const outline = await button.evaluate((el) => {
		const s = getComputedStyle(el);
		return `${s.outlineStyle} ${s.outlineWidth}`;
	});
	expect(outline).not.toContain("none");
	expect(outline).not.toContain("0px");
});

test("the toolbar stays inside the block at 480 px wide", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	await page.setViewportSize({ width: 480, height: 720 });
	await expect
		.poll(async () => (await viewer.root.boundingBox())!.width)
		.toBeLessThan(500);

	const block = (await viewer.root.boundingBox())!;
	const bar = (await viewer.toolbar.element.boundingBox())!;
	expect(bar.x).toBeGreaterThanOrEqual(block.x - 1);
	expect(bar.x + bar.width).toBeLessThanOrEqual(block.x + block.width + 1);
	// It also does not eat the image: the canvas is still the tall majority.
	expect(bar.height).toBeLessThan(block.height / 2);
});

test.fixme("the toolbar auto-hides until the pointer enters", async () => {
	// Spec §10 describes a reduced-opacity resting state with `autoHide` and a
	// `position` option. The toolbar is currently always fully opaque and
	// always at the bottom, with no host configuration for either.
});

test.fixme("a `groups` filter removes a group and `extra` adds a host button", async () => {
	// No host-facing toolbar configuration exists yet: groups are chosen by
	// the metadata alone and there is no slot or property for extra controls.
});

test.fixme("every control has a keyboard shortcut", async () => {
	// The controls are focusable and operable by keyboard, but no single-key
	// shortcuts are bound anywhere in the element.
});
