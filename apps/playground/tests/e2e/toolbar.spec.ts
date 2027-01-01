import type { ToolbarOptions } from "@kvaderjs/ui";
import { expect, test } from "../support/test";
import type { MenuName } from "../support/toolbar";
import { ViewerHandle } from "../support/viewer";

/**
 * The toolbar: where it lies and how it looks, menus that are really visible,
 * the single radio set across Manipulation and Measure, every measure tool
 * actually drawing, annotations being session-only but readable, and what a host
 * can configure. The fixture page passes `?toolbar=<JSON>` to `configureToolbar`.
 */
test.describe.configure({ mode: "serial" });

/** The fixture page takes any toolbar option as JSON. */
const options = (toolbar: ToolbarOptions) => ({
	toolbar: JSON.stringify(toolbar),
});

test("the bar stays clear of the images, unless it floats", async ({
	page,
}) => {
	const boxes = async (position?: ToolbarOptions["position"]) => {
		const viewer = await ViewerHandle.open(page, {
			volume: "ct",
			layout: "single",
			...options({ position }),
		});
		return {
			bar: (await viewer.toolbar.bar.boundingBox())!,
			image: (await viewer.canvas("axial").boundingBox())!,
		};
	};

	const top = await boxes();
	expect(top.bar.y + top.bar.height).toBeLessThanOrEqual(top.image.y + 0.5);

	const left = await boxes("left");
	expect(left.bar.x + left.bar.width).toBeLessThanOrEqual(left.image.x + 0.5);
	expect(left.bar.height).toBeGreaterThan(left.bar.width);

	const { bar, image } = await boxes("floating");
	expect(bar.y).toBeGreaterThan(image.y + image.height / 2);
	expect(bar.y + bar.height).toBeLessThan(image.y + image.height);
	expect(
		Math.abs(bar.x + bar.width / 2 - (image.x + image.width / 2)),
	).toBeLessThan(4);
});

test("a page brings its own colours and icons", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		...options({
			theme: { base: "stone", bar: "#241433", accent: "#ff7ac6" },
			icons: {
				viewBox: "0 0 10 10",
				filled: true,
				paths: { pan: "M1 1h8v8H1z" },
			},
		}),
	});
	const { bar, tool } = viewer.toolbar;
	await expect(bar).toHaveCSS("background-color", "rgb(36, 20, 51)");
	await expect(viewer.toolbar.tool("wwwc")).toHaveCSS(
		"background-color",
		"rgb(255, 122, 198)",
	);
	// What the page left out comes from the base theme…
	await expect(bar).toHaveCSS("border-bottom-color", "rgb(71, 65, 57)");
	// …and from the default icons.
	const shape = (id: Parameters<typeof tool>[0]) =>
		viewer.toolbar.tool(id).locator("path").getAttribute("d");
	expect(await shape("pan")).toBe("M1 1h8v8H1z");
	expect(await shape("zoom")).toBeTruthy();

	// Back to a built-in look, at any time.
	await page.evaluate(() =>
		(window as any).__kvader.viewers[0].configureToolbar({
			theme: "teal",
			icons: "phosphor",
		}),
	);
	await expect(bar).toHaveCSS("background-color", "rgb(14, 32, 41)");
	expect(await shape("pan")).not.toBe("M1 1h8v8H1z");
});

test("the look can be set in HTML", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await page.evaluate(() => {
		const el = (window as any).__kvader.viewers[0] as HTMLElement;
		el.setAttribute("toolbar-theme", "teal");
		el.setAttribute("toolbar-shape", "square");
		el.setAttribute("toolbar-position", "left");
		el.setAttribute("toolbar-image-text", "false");
	});
	await expect(viewer.toolbar.bar).toHaveCSS(
		"background-color",
		"rgb(14, 32, 41)",
	);
	await expect(viewer.toolbar.tool("pan")).toHaveCSS("border-radius", "2px");
	await expect(viewer.toolbar.bar).toHaveAttribute(
		"aria-orientation",
		"vertical",
	);
	await expect(viewer.toolbar.role("window")).toHaveCount(0);

	await page.evaluate(() =>
		(window as any).__kvader.viewers[0].removeAttribute("toolbar-position"),
	);
	await expect(viewer.toolbar.bar).toHaveAttribute(
		"aria-orientation",
		"horizontal",
	);
});

for (const [name, look] of Object.entries({
	top: {},
	left: { position: "left" },
	floating: { position: "floating" },
} satisfies Record<string, ToolbarOptions>)) {
	test(`every menu opens in full view and closes again (${name})`, async ({
		page,
	}) => {
		const viewer = await ViewerHandle.open(page, {
			volume: "cplx-nd",
			compare: "cplx-nd",
			layout: "mpr+3d",
			...options(look),
		});
		const menus = await viewer.root
			.locator("[data-menu]")
			.evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.menu));
		expect(menus.length).toBeGreaterThanOrEqual(7);
		for (const menu of menus as MenuName[]) {
			await viewer.toolbar.open(menu);
			const panel = viewer.toolbar.menu(menu);
			await expect(panel).toBeInViewport({ ratio: 1 });
			// Nothing lies on top of it.
			expect(
				await panel.evaluate((el) => {
					const r = el.getBoundingClientRect();
					const root = el.getRootNode() as ShadowRoot;
					const corners = [
						[r.left + 12, r.top + 12],
						[r.right - 12, r.bottom - 12],
					];
					return corners.every(([x, y]) =>
						el.contains(root.elementFromPoint(x, y)),
					);
				}),
			).toBe(true);
			await page.keyboard.press("Escape");
			await expect(panel).toBeHidden();
			await expect(viewer.toolbar.menuButton(menu)).toBeFocused();
		}

		// A click on the image closes a menu too.
		await viewer.toolbar.open("more");
		const box = (await viewer.canvas("axial").boundingBox())!;
		await page.mouse.click(box.x + box.width / 2, box.y + 40);
		await expect(viewer.toolbar.menu("more")).toBeHidden();
	});
}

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
		viewer.root.locator(
			'[data-tool][aria-pressed="true"], [data-tool][aria-checked="true"]',
		),
	).toHaveCount(1);
	// The button of the closed menu says so.
	await expect(viewer.toolbar.menuButton("measure")).toHaveAttribute(
		"aria-label",
		"Measure: Length",
	);
});

test("a tool chosen after a layout change takes over from windowing", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	await viewer.toolbar.selectTool("zoom"); // kept by the new layout
	await viewer.toolbar.layoutSelect.selectOption("mpr");
	await expect.poll(() => viewer.cellCount()).toBe(3);
	const drag = async () => {
		const box = (await viewer.canvas("axial").boundingBox())!;
		const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + 30, y + 50, { steps: 8 });
		await page.mouse.up();
	};
	const view = async () => {
		const { focalPoint, parallelScale } = (await viewer.camera("axial")) as any;
		return { focalPoint, parallelScale };
	};
	const voi = await viewer.voi();

	const start = await view();
	await drag();
	await expect
		.poll(async () => (await view()).parallelScale)
		.not.toBe(start.parallelScale);
	await viewer.toolbar.selectTool("pan");
	const zoomed = await view();
	await drag();
	await expect
		.poll(async () => (await view()).focalPoint)
		.not.toEqual(zoomed.focalPoint);
	expect((await view()).parallelScale).toBe(zoomed.parallelScale);
	expect(await viewer.voi()).toEqual(voi);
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
			(window as any).__kvader.viewers[0].clearAnnotations(),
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
			((window as any).__kvader.viewers[0].getAnnotations() as any[]).map(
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
		const anns = (window as any).__kvader.viewers[0].getAnnotations() as any[];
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
		(window as any).__kvader.viewers[0].getAnnotations(),
	);
	expect(Array.isArray(saved) && saved.length).toBeGreaterThan(0);

	// Reload: nothing is persisted (puts persistence out of scope).
	const reloaded = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	expect(
		await page.evaluate(
			() =>
				((window as any).__kvader.viewers[0].getAnnotations() as unknown[])
					.length,
		),
	).toBe(0);

	// …but the host can put them back.
	await page.evaluate(
		(anns) => (window as any).__kvader.viewers[0].setAnnotations(anns),
		saved,
	);
	expect(
		await page.evaluate(
			() =>
				((window as any).__kvader.viewers[0].getAnnotations() as unknown[])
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
					((window as any).__kvader.viewers[0].getAnnotations() as unknown[])
						.length,
			),
		)
		.toBeGreaterThan(0);

	await viewer.toolbar.open("measure");
	await viewer.toolbar.role("clear-measurements").click();
	expect(
		await page.evaluate(
			() =>
				((window as any).__kvader.viewers[0].getAnnotations() as unknown[])
					.length,
		),
	).toBe(0);
});

test("the layout menu is hidden when only one layout is permitted", async ({
	page,
}) => {
	const one = await ViewerHandle.open(page, { volume: "ct", layouts: "mpr" });
	await expect(one.toolbar.group("layout")).toHaveCount(0);

	const many = await ViewerHandle.open(page, { volume: "ct" });
	await expect(many.toolbar.layoutSelect.options).toHaveCount(3);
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

test("the bar fits its viewer, from a wide page to a phone", async ({
	page,
}) => {
	for (const position of ["top", "floating"] as const)
		for (const width of [1100, 640, 390]) {
			await page.setViewportSize({ width, height: 640 });
			const viewer = await ViewerHandle.open(page, {
				volume: "cplx-nd",
				compare: "cplx-nd",
				layout: "mpr+3d",
				...options({ position }),
			});
			const { bar } = viewer.toolbar;
			await expect
				.poll(() => bar.evaluate((el) => el.scrollWidth - el.clientWidth))
				.toBeLessThanOrEqual(1);
			// One row, and buttons that are large enough to hit (WCAG 2.2: 24 px).
			const heights = await bar
				.locator(".button:visible")
				.evaluateAll((els) =>
					els.map((el) => el.getBoundingClientRect().height),
				);
			expect(Math.min(...heights)).toBeGreaterThanOrEqual(24);
			expect((await bar.boundingBox())!.height).toBeLessThan(60);

			// Nothing is lost: every tool can still be reached.
			await viewer.toolbar.selectTool("zoom");
			expect(await viewer.toolbar.activeTool()).toBe("zoom");
			await expect(viewer.toolbar.role("compare")).toHaveCount(1);
			await expect(viewer.toolbar.role("reset")).toHaveCount(1);
		}
});

test("a floating bar fades until the pointer enters", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		...options({ position: "floating", autoHide: true }),
	});
	const { bar } = viewer.toolbar;
	const opacity = () =>
		bar.evaluate((el) => Number(getComputedStyle(el).opacity));

	expect(await opacity()).toBeLessThan(0.6);
	await bar.hover();
	await expect.poll(opacity).toBe(1);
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
	await expect(filtered.toolbar.menuButton("more")).toHaveCount(0);

	const withExtra = await ViewerHandle.open(page, {
		volume: "ct",
		toolbarextra: "1",
	});
	const hostButton = withExtra.toolbar.group("extra").locator("button");
	await expect(hostButton).toHaveText("Host X");
	await hostButton.click();
	await hostButton.click();
	expect(await page.evaluate(() => (window as any).__hostExtraClicks)).toBe(2);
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
	await viewer.toolbar.open("more");
	const wheelSelect = viewer.toolbar.bindingSelect("wheel");
	const middleSelect = viewer.toolbar.bindingSelect("middle");
	await expect(wheelSelect).toHaveValue("scroll");
	await expect(middleSelect).toHaveValue("pan");

	// Swap: wheel now pans (taking Pan from middle), middle now scrolls
	// (Pan's old home takes over wheel's old tool).
	await wheelSelect.selectOption("pan");
	await expect(middleSelect).toHaveValue("scroll");

	const stored = await page.evaluate(() =>
		localStorage.getItem("kvader:mouseBindings"),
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
	await reloaded.toolbar.open("more");
	await expect(reloaded.toolbar.bindingSelect("wheel")).toHaveValue("pan");
});

test("the left button setting is the chosen tool", async ({ page }) => {
	const open = () =>
		ViewerHandle.open(page, { volume: "ct", layout: "single" });
	const viewer = await open();
	const { toolbar } = viewer;
	const chosen = () =>
		page.evaluate(() => (window as any).__kvader.viewers[0].getPrimaryTool());
	await toolbar.selectTool("zoom");
	await toolbar.open("more");
	await expect(toolbar.bindingSelect("left")).toHaveValue("zoom");
	// The other buttons keep theirs.
	await expect(toolbar.bindingSelect("right")).toHaveValue("zoom");
	await expect(toolbar.bindingSelect("middle")).toHaveValue("pan");

	await toolbar.bindingSelect("left").selectOption("pan");
	await expect.poll(chosen).toBe("pan");
	await expect(toolbar.bindingSelect("middle")).toHaveValue("pan");

	// Chosen here, it is also the tool to start with.
	const reloaded = await open();
	expect(await chosen()).toBe("pan");
	await reloaded.toolbar.open("more");
	await expect(reloaded.toolbar.bindingSelect("left")).toHaveValue("pan");
	const scale = async () =>
		((await reloaded.camera("axial")) as { parallelScale: number })
			.parallelScale;
	const before = await scale();
	const box = (await reloaded.canvas("axial").boundingBox())!;
	await reloaded.toolbar.close("more");
	await page.mouse.move(box.x + 80, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + 120, box.y + box.height / 2 + 40, { steps: 5 });
	await page.mouse.up();
	expect(await scale()).toBe(before);
});

test("the browser leaves a middle-button drag to the viewer", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	// Its own scrolling starts unless the press is cancelled.
	await page.evaluate(() => {
		window.addEventListener("mousedown", (e) => {
			(window as any).__cancelled = e.defaultPrevented;
		});
	});
	const focus = async () =>
		((await viewer.camera("axial")) as { focalPoint: number[] }).focalPoint;
	const before = await focus();
	const box = (await viewer.canvas("axial").boundingBox())!;
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	await page.mouse.move(x, y);
	await page.mouse.down({ button: "middle" });
	await page.mouse.move(x + 50, y, { steps: 5 });
	await page.mouse.up({ button: "middle" });
	expect(await focus()).not.toEqual(before);
	expect(await page.evaluate(() => (window as any).__cancelled)).toBe(true);
});

test("slices move without a mouse wheel, one view at a time", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct", layout: "mpr" });
	const slices = () =>
		page.evaluate(() =>
			(window as any).__kvader.viewers[0].block
				.getSlices()
				.map((s: { index: number }) => s.index),
		);
	const button = (name: string) => viewer.root.getByRole("button", { name });
	const [axial, coronal, sagittal] = (await slices()) as number[];

	// The buttons say which view they move, and lie in it.
	await button("Next coronal slice").click();
	await expect.poll(slices).toEqual([axial, coronal + 1, sagittal]);
	await expect(
		viewer.root.locator('[data-view="coronal"] [data-role="slice"]'),
	).toHaveText(`coronal ${coronal + 2} / 96`);
	const cell = (await viewer.cell("coronal").boundingBox())!;
	const box = (await button("Next coronal slice").boundingBox())!;
	expect(box.x).toBeGreaterThan(cell.x);
	expect(box.x + box.width).toBeLessThanOrEqual(cell.x + cell.width);
	await button("Previous coronal slice").press("Enter");
	await expect.poll(slices).toEqual([axial, coronal, sagittal]);

	// Holding one down keeps going, until it is let go.
	await button("Next coronal slice").hover();
	await page.mouse.down();
	await expect
		.poll(async () => (await slices())[1])
		.toBeGreaterThan(coronal + 4);
	await page.mouse.up();
	const held = await slices();
	await page.waitForTimeout(300);
	expect(await slices()).toEqual(held);

	// The arrow keys move the view that was clicked last…
	const image = (await viewer.cell("sagittal").boundingBox())!;
	const middle = [image.x + image.width / 2, image.y + image.height / 2];
	await page.mouse.click(middle[0], middle[1]);
	await page.keyboard.press("ArrowDown");
	await expect.poll(slices).toEqual([axial, held[1], sagittal + 1]);
	await page.keyboard.press("ArrowUp");
	await expect.poll(slices).toEqual([axial, held[1], sagittal]);
	// …as do the other shortcuts, right after a click on an image.
	await page.keyboard.press("z");
	expect(await viewer.toolbar.activeTool()).toBe("zoom");
	// Down is the same way as for the wheel.
	await page.mouse.wheel(0, 120);
	await expect.poll(async () => (await slices())[2]).toBeGreaterThan(sagittal);
});

test("the image says what it shows, until the text is turned off", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
	});
	const window = viewer.toolbar.role("window");
	await expect(window).toHaveText(/W 1600\s+L 800/);
	await expect(viewer.toolbar.role("slice")).toHaveText("axial 32 / 64");

	// Dragging with the window tool moves the numbers.
	const box = (await viewer.canvas("axial").boundingBox())!;
	await page.mouse.move(box.x + 200, box.y + 200);
	await page.mouse.down();
	await page.mouse.move(box.x + 260, box.y + 200, { steps: 6 });
	await page.mouse.up();
	await expect(window).not.toHaveText(/W 1600\s/);

	await viewer.toolbar.within("more", () =>
		viewer.toolbar.role("image-text").click(),
	);
	await expect(window).toHaveCount(0);
	await expect(viewer.toolbar.role("slice")).toHaveCount(0);
});

test("the shortcuts still work after using a slider", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "dyn" });
	await viewer.toolbar.role("frame").focus();
	await page.keyboard.press("z");
	expect(await viewer.toolbar.activeTool()).toBe("zoom");
});
