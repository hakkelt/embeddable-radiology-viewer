import type { Page } from "@playwright/test";
import { changes, drag, pointOn, snapshot } from "../support/snapshot";
import { expect as strict, test } from "../support/test";
import { type CellName, type Side, ViewerHandle } from "../support/viewer";

/**
 * What a viewer remembers: across viewers, exports, saved states and undo.
 * The mouse and the links are in matrix.spec.ts.
 */
const expect = strict.configure({ soft: true, timeout: 5_000 });

/** Move the time slider to a frame, counted from 0. */
async function showFrame(viewer: ViewerHandle, frame: number): Promise<void> {
	const slider = viewer.toolbar.role("frame");
	await slider.fill(String(frame));
	await slider.dispatchEvent("input");
	await expect.poll(async () => (await viewer.selection()).time).toBe(frame);
}

/** As a snapshot rounds it. */
const PI = Math.round(Math.PI * 1000) / 1000;

const measurements = (viewer: ViewerHandle): Promise<any[]> =>
	viewer.page.evaluate(
		(i) => window.__kvader!.viewers[i].getAnnotations(),
		viewer.index,
	);

/** Lines drawn on one side of a cell. */
const drawn = (viewer: ViewerHandle, cell: CellName, side: Side = "a") =>
	viewer.cell(cell).locator(`[data-side="${side}"] svg line`);

async function measure(
	viewer: ViewerHandle,
	cell: CellName = "axial",
	side: Side = "a",
	shift = 0,
): Promise<[number, number]> {
	await viewer.toolbar.selectTool("length");
	const [x, y] = await pointOn(viewer, cell, side);
	await drag(viewer.page, [x - 20, y - 20 + shift], [40, 0]);
	return [x - 20, y - 20 + shift];
}

test("measurements belong to one viewer", async ({ page }) => {
	const first = await ViewerHandle.open(page, { volume: "ct", viewers: "2" });
	const second = new ViewerHandle(page, 1);
	await second.ready();
	await measure(first);
	await expect.poll(() => drawn(first, "axial").count()).toBeGreaterThan(0);
	expect(await measurements(second)).toHaveLength(0);
	expect(await drawn(second, "axial").count()).toBe(0);
	await measure(second);
	await second.toolbar.open("measure");
	await second.toolbar.role("clear-measurements").click();
	await expect.poll(async () => (await measurements(second)).length).toBe(0);
	expect(await measurements(first)).toHaveLength(1);
	// A copy into another viewer leaves the one it was made from.
	await page.evaluate(() => {
		const [a, b] = window.__kvader!.viewers;
		b.setAnnotations(a.getAnnotations());
	});
	expect(await measurements(first)).toHaveLength(1);
	expect(await measurements(second)).toHaveLength(1);
	await expect.poll(() => drawn(second, "axial").count()).toBeGreaterThan(0);
});

for (const how of ["key", "menu"] as const)
	for (const compare of [false, true])
		test(`one measurement is deleted by ${how}${compare ? ", compared" : ""}`, async ({
			page,
		}) => {
			const viewer = await ViewerHandle.open(page, {
				volume: "ct",
				layout: "mpr",
				...(compare ? { compare: "ct" } : {}),
			});
			const side = compare ? "b" : "a";
			const remove = async () => {
				if (how === "key") return page.keyboard.press("Delete");
				await viewer.toolbar.open("measure");
				await viewer.toolbar.role("delete-measurement").click();
			};
			const ids = async () =>
				(await measurements(viewer)).map((a) => a.annotationUID);
			const at = await measure(viewer, "axial", side);
			await measure(viewer, "axial", side, 40);
			await measure(viewer, "coronal", side);
			const [one, two, three] = await ids();
			// The one drawn last is selected.
			await remove();
			await expect.poll(ids).toEqual([one, two]);
			expect(three).toBeTruthy();
			// Nothing is selected now.
			await page.keyboard.press("Delete");
			expect(await ids()).toEqual([one, two]);
			await viewer.toolbar.open("measure");
			await expect(viewer.toolbar.role("delete-measurement")).toHaveCount(0);
			await viewer.toolbar.close("measure");
			// A click selects, whatever the left button does.
			await viewer.toolbar.selectTool("pan");
			await page.mouse.click(at[0] + 20, at[1]);
			// The click is held back for a moment: it could become a double click.
			await expect
				.poll(() =>
					viewer.toolbar.element.evaluate((t: any) => t.measurementSelected),
				)
				.toBe(true);
			await remove();
			await expect.poll(ids).toEqual([two]);
			// Undo brings it back.
			await page.evaluate(() => window.__kvader!.viewers[0].undo());
			await expect.poll(async () => (await ids()).length).toBe(2);
		});

test("measurements stay visible in every layout and with every tool", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct", layout: "mpr" });
	for (const cell of ["axial", "coronal"] as const) await measure(viewer, cell);
	await viewer.toolbar.selectTool("wwwc");
	for (const layout of ["mpr+3d", "single", "mpr"]) {
		await viewer.toolbar.layoutSelect.selectOption(layout);
		await expect
			.poll(() => drawn(viewer, "axial").count(), layout)
			.toBeGreaterThan(0);
		if (layout !== "single")
			await expect
				.poll(() => drawn(viewer, "coronal").count(), layout)
				.toBeGreaterThan(0);
	}
	expect(await measurements(viewer)).toHaveLength(2);
});

test("deleting an unfinished angle leaves the tool ready", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await viewer.toolbar.selectTool("angle");
	const [x, y] = await pointOn(viewer, "axial", "a");
	await drag(page, [x, y], [30, 30]);
	await viewer.toolbar.open("measure");
	await viewer.toolbar.role("clear-measurements").click();
	await drag(page, [x, y], [30, 30]);
	await page.mouse.move(x + 20, y + 30);
	await page.mouse.click(x, y + 40);
	await expect
		.poll(async () =>
			(await measurements(viewer)).map((a) => a.data.handles.points.length),
		)
		.toEqual([3]);
});

/** Change all that a state holds. */
async function rearrange(viewer: ViewerHandle): Promise<void> {
	const { page, toolbar } = viewer;
	await toolbar.setLock("voi", false);
	await toolbar.selectTool("wwwc");
	await drag(page, await pointOn(viewer, "axial", "a"), [30, 10]);
	await drag(page, await pointOn(viewer, "axial", "b"), [60, 20]);
	await measure(viewer, "axial", "a");
	await measure(viewer, "coronal", "b");
	await page.evaluate(() => {
		const el = window.__kvader!.viewers[0];
		el.setVolume3dPreset("CT-Bone");
		el.setVolume3dOpacityScale(0.5);
		el.setVolume3dOpacityCurve([
			[0, 0],
			[0.4, 0.3],
			[1, 1],
		]);
	});
	await toolbar.setLoop("pingpong");
	await toolbar.setFps(7);
	await page.evaluate(
		() => new Promise((done) => requestAnimationFrame(() => done(null))),
	);
}

/** A state without what differs between two pages. */
const portable = (state: any) =>
	JSON.parse(
		JSON.stringify({ ...state, divider: Object.values(state.divider ?? {}) }),
	);

test("a state brings back everything on another page", async ({ page }) => {
	const query = { volume: "dyn", compare: "dyn", layout: "mpr+3d" };
	const viewer = await ViewerHandle.open(page, query);
	await rearrange(viewer);
	const state = (await viewer.state()) as any;
	expect(state.annotations).toHaveLength(2);
	expect(state.comparisonVoi).not.toEqual(state.voi);
	const windows = async (v: ViewerHandle) =>
		Object.fromEntries(
			Object.entries(await snapshot(v)).map(([k, p]) => [k, p.window]),
		);
	const before = await windows(viewer);

	const again = await ViewerHandle.open(page, { ...query, layout: "single" });
	await page.evaluate((s) => window.__kvader!.viewers[0].applyState(s), state);
	await expect
		.poll(async () => portable(await again.state()))
		.toEqual(portable(state));
	expect(await windows(again)).toEqual(before);
	await expect
		.poll(() => drawn(again, "axial", "a").count())
		.toBeGreaterThan(0);
});

// Nobody waits for a slow volume before the next click.
const MEANWHILE: Record<string, (v: ViewerHandle) => Promise<unknown>> = {
	"comparison off": ({ page }) =>
		page.evaluate(() => window.__kvader!.viewers[0].clearComparison()),
	"another layout": ({ page }) =>
		page.evaluate(() => window.__kvader!.viewers[0].setLayout("single")),
	"two layouts": ({ page }) =>
		page.evaluate(() => {
			window.__kvader!.viewers[0].setLayout("single");
			window.__kvader!.viewers[0].setLayout("mpr");
		}),
	"another representation": ({ toolbar }) =>
		toolbar.representationSelect.selectOption("real"),
	reset: ({ page }) =>
		page.evaluate(() => window.__kvader!.viewers[0].resetView()),
};
for (const [name, act] of Object.entries(MEANWHILE))
	test(`${name} while a representation loads`, async ({ page }) => {
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message));
		const viewer = await ViewerHandle.open(page, {
			volume: "cplx-nd",
			compare: "cplx-nd",
			layout: "mpr",
		});
		await expect
			.poll(async () => Object.keys(await snapshot(viewer)).length)
			.toBe(6);
		await page.mouse.move(...(await pointOn(viewer, "axial", "a")));
		await page.mouse.wheel(0, 300);
		const slice = (await snapshot(viewer))["axial.a"].slice;
		await viewer.toolbar.representationSelect.selectOption("phase");
		await act(viewer);
		const shown = name === "another representation" ? "real" : "phase";
		const panes =
			name === "comparison off" ? 3 : name === "another layout" ? 2 : 6;
		await expect.poll(() => viewer.representation()).toBe(shown);
		await expect
			.poll(async () => Object.keys(await snapshot(viewer)).length)
			.toBe(panes);
		const range = shown === "phase" ? [-PI, PI] : null;
		await expect
			.poll(async () => {
				const windows = Object.values(await snapshot(viewer)).map((p) =>
					JSON.stringify(p.window),
				);
				return new Set(windows).size === 1 && (!range || windows[0]);
			})
			.toEqual(range ? JSON.stringify(range) : true);
		if (name !== "reset")
			expect((await snapshot(viewer))["axial.a"].slice).toEqual(slice);
		// It still works.
		const before = await snapshot(viewer);
		await viewer.toolbar.selectTool("wwwc");
		await drag(page, await pointOn(viewer, "axial", "a"), [20, 20]);
		expect(changes(before, await snapshot(viewer))).toEqual(
			Object.keys(before).map((pane) => `${pane} window`),
		);
		expect(errors).toEqual([]);
	});

test("a 3D preset keeps its colours whatever the window", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		compare: "ct",
		layout: "mpr+3d",
	});
	const colours = async () => {
		const all = await snapshot(viewer);
		return [all["3d.a"].window, all["3d.b"].window];
	};
	const preset = (name: string | null) =>
		page.evaluate(
			(n) => window.__kvader!.viewers[0].setVolume3dPreset(n),
			name,
		);
	await preset("CT-Bone");
	const bone = await colours();
	const [x, y] = await pointOn(viewer, "axial", "a");
	await drag(page, [x, y], [40, 20]);
	expect(await colours()).toEqual(bone);
	for (const layout of ["mpr", "mpr+3d"])
		await viewer.toolbar.layoutSelect.selectOption(layout);
	await expect
		.poll(async () => Object.keys(await snapshot(viewer)).length)
		.toBe(8);
	await expect.poll(colours).toEqual(bone);
	await preset(null);
	const range = (await snapshot(viewer))["axial.a"].window;
	expect(await colours()).toEqual([range, range]);
});

test("undo takes back every change, and redo repeats it", async ({ page }) => {
	test.slow();
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx",
		compare: "cplx",
		layout: "mpr+3d",
	});
	const { toolbar } = viewer;
	const settle = () =>
		page.evaluate(
			() =>
				new Promise((done) =>
					requestAnimationFrame(() => requestAnimationFrame(() => done(null))),
				),
		);
	const axial = (side: Side) => pointOn(viewer, "axial", side);
	const call = (method: string, ...args: unknown[]) =>
		page.evaluate(
			([m, a]) =>
				(window.__kvader!.viewers[0] as any)[m as string](...(a as [])),
			[method, args] as const,
		);
	const steps: Record<string, () => Promise<unknown>> = {
		"left window": async () => {
			await toolbar.selectTool("wwwc");
			await drag(page, await axial("a"), [30, 10]);
		},
		"unlinked windows": () => toolbar.setLock("voi", false),
		"right window": async () => drag(page, await axial("b"), [50, 20]),
		measurement: () => measure(viewer),
		"second measurement": () => measure(viewer, "axial", "b", -70),
		"deleted measurement": () => page.keyboard.press("Delete"),
		preset: () => call("setVolume3dPreset", "CT-Bone"),
		opacity: () => call("setVolume3dOpacityScale", 0.4),
		curve: () =>
			call("setVolume3dOpacityCurve", [
				[0, 0],
				[0.5, 0.2],
				[1, 1],
			]),
		representation: () => toolbar.representationSelect.selectOption("phase"),
		layout: () => toolbar.layoutSelect.selectOption("mpr"),
	};
	/** The last entry of the undo history, once it is what the viewer shows. */
	const recorded = () =>
		page.evaluate(() => {
			const el = window.__kvader!.viewers[0] as any;
			const now = JSON.stringify(el.getState());
			return el.history.at(-1) === now ? el.history.length - 1 : -1;
		});
	await settle();
	await expect.poll(recorded).toBe(0);
	const states = [await viewer.state()];
	for (const [name, step] of Object.entries(steps)) {
		await step();
		await expect
			.poll(() => viewer.state(), `${name} changes the state`)
			.not.toEqual(states.at(-1));
		// A slow step changes the state bit by bit, and is recorded at its end.
		await expect
			.poll(recorded, { message: `${name} is recorded`, timeout: 30_000 })
			.toBe(states.length);
		states.push(await viewer.state());
	}
	const names = Object.keys(steps);
	for (let i = names.length; i > 0; i--) {
		await call("undo");
		await expect
			.poll(() => viewer.state(), {
				message: `undo ${names[i - 1]}`,
				timeout: 30_000,
			})
			.toEqual(states[i - 1]);
	}
	for (let i = 1; i <= names.length; i++) {
		await call("redo");
		await expect
			.poll(() => viewer.state(), {
				message: `redo ${names[i - 1]}`,
				timeout: 30_000,
			})
			.toEqual(states[i]);
	}
});

const TRACKS = ["axis", "slice", "orbit", "split"] as const;
for (const compare of [false, true])
	for (const kind of TRACKS) {
		if (kind === "split" && !compare) continue;
		test(`export of ${kind} puts everything back${compare ? ", compared" : ""}`, async ({
			page,
		}) => {
			test.slow();
			await page.setViewportSize({ width: 640, height: 480 });
			const viewer = await ViewerHandle.open(page, {
				volume: "dyn",
				layout: kind === "orbit" ? "mpr+3d" : "mpr",
				...(compare ? { compare: "dyn" } : {}),
			});
			await showFrame(viewer, 3);
			for (const cell of ["axial", "coronal"] as const) {
				await page.mouse.move(...(await pointOn(viewer, cell, "a")));
				await page.mouse.wheel(0, 300);
			}
			if (kind === "orbit")
				await drag(page, await pointOn(viewer, "3d", "a"), [30, 15]);
			const [views, state] = [await snapshot(viewer), await viewer.state()];
			const done = page.evaluate(
				() =>
					new Promise((resolve) =>
						window.__kvader!.viewers[0].addEventListener(
							"kvader-recording-complete",
							(e: any) => resolve(e.detail.blob.size),
							{ once: true },
						),
					),
			);
			await viewer.toolbar.open("export");
			await viewer.toolbar.role("export-kind").selectOption(kind);
			const range = viewer.toolbar.role("export-range").locator("input");
			if (await range.count())
				for (const [n, value] of ["2", "5"].entries()) {
					await range.nth(n).fill(value);
					await range.nth(n).dispatchEvent("change");
				}
			await viewer.toolbar.clickRecord();
			expect(await done).toBeGreaterThan(1000);
			await viewer.toolbar.close("export");
			await expect
				.poll(async () => changes(views, await snapshot(viewer)))
				.toEqual([]);
			await expect.poll(() => viewer.state()).toEqual(state);
		});
	}

for (const layout of ["single", "mpr", "mpr+3d"])
	for (const compare of [false, true])
		test(`playing draws every pane: ${layout}${compare ? ", compared" : ""}`, async ({
			page,
		}) => {
			const viewer = await ViewerHandle.open(page, {
				volume: "dyn",
				layout,
				...(compare ? { compare: "dyn" } : {}),
			});
			const before = await snapshot(viewer);
			const pictures = () =>
				page.evaluate(() => {
					const { block } = window.__kvader!.viewers[0] as any;
					return block
						.getCells()
						.filter((c: any) => c.viewportType !== "3d")
						.flatMap((c: any) => [c.element, c.comparisonElement])
						.filter(Boolean)
						.map((e: any) => e.querySelector("canvas").toDataURL());
				}) as Promise<string[]>;
			const still = await pictures();
			await viewer.toolbar.setFps(20);
			await viewer.toolbar.playButton.click();
			await expect
				.poll(async () => (await viewer.selection()).time)
				.toBeGreaterThan(1);
			// The speed can be changed on the way.
			await viewer.toolbar.setFps(4);
			expect(await viewer.toolbar.playButton.getAttribute("aria-label")).toBe(
				"Pause",
			);
			await viewer.toolbar.playButton.click();
			if ((await viewer.selection()).time === 0) await showFrame(viewer, 2);
			const at = (await viewer.selection()).time;
			const now = await pictures();
			expect(now).toHaveLength(still.length);
			now.forEach((picture, i) => {
				expect(picture === still[i], `pane ${i} changed`).toBe(false);
			});
			if (compare)
				expect(await viewer.comparisonSelection()).toEqual(
					await viewer.selection(),
				);
			expect(changes(before, await snapshot(viewer))).toEqual([]);
			await page.waitForTimeout(400);
			expect((await viewer.selection()).time).toBe(at);
		});

const bars: Record<
	string,
	[Page["viewportSize"] extends () => infer V ? V : never, string]
> = {
	wide: [{ width: 1280, height: 720 }, "top"],
	narrow: [{ width: 420, height: 720 }, "top"],
	left: [{ width: 1000, height: 720 }, "left"],
	floating: [{ width: 1000, height: 720 }, "floating"],
};
for (const [name, [size, position]] of Object.entries(bars))
	test(`every control works on a ${name} bar`, async ({ page }) => {
		await page.setViewportSize(size!);
		const viewer = await ViewerHandle.open(page, {
			volume: "cplx-nd",
			compare: "cplx-nd",
			layout: "mpr+3d",
			toolbar: JSON.stringify({ position }),
		});
		const { toolbar } = viewer;
		const has = (menu: "compare" | "3d") =>
			toolbar.menuButton(menu).isVisible();
		const inMenu = async (
			menu: "compare" | "3d",
			act: () => Promise<unknown>,
		) => toolbar.within((await has(menu)) ? menu : "more", act);
		for (const tool of ["pan", "zoom", "scroll", "length", "wwwc"] as const) {
			await toolbar.selectTool(tool);
			await expect.poll(() => toolbar.activeTool(), tool).toBe(tool);
		}
		await toolbar.representationSelect.selectOption("phase");
		await expect.poll(() => viewer.representation()).toBe("phase");
		await toolbar.setAxis("echo", 2);
		await expect.poll(async () => (await viewer.selection()).echo).toBe(2);
		await inMenu("compare", () => toolbar.role("compare").click());
		await expect
			.poll(async () => Object.keys(await snapshot(viewer)).length)
			.toBe(4);
		await inMenu("compare", () => toolbar.role("compare").click());
		await expect
			.poll(async () => Object.keys(await snapshot(viewer)).length)
			.toBe(8);
		await inMenu("compare", () =>
			toolbar.lockButton("camera").setChecked(false),
		);
		await inMenu("3d", () =>
			toolbar.role("preset").selectOption({ label: "CT-Bone" }),
		);
		await expect
			.poll(async () => ((await viewer.state()) as any).preset3d)
			.toBe("CT-Bone");
		await toolbar.layoutSelect.selectOption("single");
		await expect.poll(() => viewer.cellCount()).toBe(1);
		await expect
			.poll(async () => ((await viewer.state()) as any).links?.camera)
			.toBe("free");
		const start = await snapshot(viewer);
		await drag(page, await pointOn(viewer, "axial", "a"), [20, 20]);
		await expect
			.poll(async () => changes(start, await snapshot(viewer)))
			.not.toEqual([]);
		if (!(await toolbar.role("reset").isVisible())) await toolbar.open("more");
		await toolbar.role("reset").click();
		await expect
			.poll(async () => changes(start, await snapshot(viewer)))
			.toEqual([]);
	});
