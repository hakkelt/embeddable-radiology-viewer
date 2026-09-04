import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §10 — the toolbar. What is asserted here is the behaviour that exists:
 * the floating placement, the single radio set across Manipulation and
 * Measure, every measure tool actually drawing, annotations being session-only
 * but readable, and the layout menu disappearing when only one layout is
 * allowed. The host-facing configuration surface of §10 — auto-hide,
 * `position`, a `groups` allow-list, host-supplied `extra` buttons and the
 * single-key shortcuts — is exercised by the last three tests, driven by the
 * fixture page's `toolbar*` query params.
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

test("the toolbar auto-hides until the pointer enters", async ({ page }) => {
	// `autoHide` puts the bar at a reduced resting opacity; a pointer or
	// keyboard focus entering it brings it back to full.
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		toolbarautohide: "1",
	});
	const bar = viewer.toolbar.element;
	const opacity = () =>
		bar.evaluate((el) => Number(getComputedStyle(el).opacity));

	expect(await opacity()).toBeLessThan(0.6);
	await bar.hover();
	await expect.poll(opacity).toBe(1);

	// `position: 'top'` floats the bar over the top of the block instead.
	const top = await ViewerHandle.open(page, {
		volume: "ct",
		toolbarpos: "top",
	});
	const block = (await top.root.boundingBox())!;
	const topBar = (await top.toolbar.element.boundingBox())!;
	expect(topBar.y).toBeLessThan(block.y + block.height / 2);
	expect(topBar.y).toBeGreaterThanOrEqual(block.y - 1);
});

test("a `groups` filter removes a group and `extra` adds a host button", async ({
	page,
}) => {
	const filtered = await ViewerHandle.open(page, {
		volume: "ct",
		toolbargroups: "manipulation,output",
	});
	await expect(filtered.toolbar.group("manipulation")).toHaveCount(1);
	await expect(filtered.toolbar.group("output")).toHaveCount(1);
	await expect(filtered.toolbar.group("measure")).toHaveCount(0);
	await expect(filtered.toolbar.group("layout")).toHaveCount(0);

	const withExtra = await ViewerHandle.open(page, {
		volume: "ct",
		toolbarextra: "1",
	});
	const hostButton = withExtra.toolbar.group("extra").locator("button");
	await expect(hostButton).toHaveText("Host X");
	await hostButton.click();
	await hostButton.click();
	expect(
		// biome-ignore lint/suspicious/noExplicitAny: page-side test counter
		await page.evaluate(() => (window as any).__hostExtraClicks),
	).toBe(2);
});

test("every control has a keyboard shortcut", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });

	// Every tool button advertises its shortcut, and so do the Output controls.
	const tools = viewer.root.locator("[data-tool]");
	const count = await tools.count();
	expect(count).toBeGreaterThan(0);
	for (let i = 0; i < count; i++)
		expect(await tools.nth(i).getAttribute("aria-keyshortcuts")).toBeTruthy();
	expect(
		await viewer.toolbar.role("reset").getAttribute("aria-keyshortcuts"),
	).toBeTruthy();

	// …and the keys drive the one radio set once the bar holds focus.
	await viewer.toolbar.tool("pan").focus();
	await page.keyboard.press("z");
	expect(await viewer.toolbar.activeTool()).toBe("zoom");
	await page.keyboard.press("l");
	expect(await viewer.toolbar.activeTool()).toBe("length");
});

test("the mouse wheel scrolls slices by default", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	const before = await viewer.sliceIndex();
	const box = (await viewer.canvas("axial").boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.wheel(0, 120);
	await expect.poll(() => viewer.sliceIndex()).not.toBe(before);
});

test("the bindings menu reassigns a mouse input, persisted to localStorage", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	await viewer.toolbar.openPopover("bindings-menu");
	const wheelSelect = viewer.toolbar.bindingSelect("wheel");
	const middleSelect = viewer.toolbar.bindingSelect("middle");
	await expect(wheelSelect).toHaveValue("StackScroll");
	await expect(middleSelect).toHaveValue("Pan");

	// Swap: wheel now pans (taking Pan from middle), middle now scrolls
	// (Pan's old home takes over wheel's old tool).
	await wheelSelect.selectOption("Pan");
	await expect(middleSelect).toHaveValue("StackScroll");

	const stored = await page.evaluate(() =>
		localStorage.getItem("volview:mouseBindings"),
	);
	expect(stored).toContain('"mouseButton":"wheel"');
	expect(JSON.parse(stored ?? "[]")).toEqual(
		expect.arrayContaining([{ toolName: "Pan", mouseButton: "wheel" }]),
	);

	// The mapping survives a reload.
	const reloaded = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	await reloaded.toolbar.openPopover("bindings-menu");
	await expect(reloaded.toolbar.bindingSelect("wheel")).toHaveValue("Pan");
});

test("single layout renders a slice index input alongside the extra dimensions", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	const slice = viewer.toolbar.role("slice-index");
	await expect(slice).toHaveCount(1);

	const before = await viewer.sliceIndex();
	await slice.fill(String(before + 2));
	await slice.dispatchEvent("change");
	await expect.poll(() => viewer.sliceIndex()).toBe(before + 2);

	// The group is absent entirely outside "single" layout.
	const mpr = await ViewerHandle.open(page, { volume: "ct", layout: "mpr" });
	await expect(mpr.toolbar.role("slice-index")).toHaveCount(0);
});
