import { MEASURE_TOOL_IDS } from "@kvaderjs/core";
import {
	changes,
	drag,
	pointOn,
	type Snapshot,
	snapshot,
} from "../support/snapshot";
import { expect as strict, test } from "../support/test";
import { type CellName, type Side, ViewerHandle } from "../support/viewer";

/**
 * Every feature in every combination it can be used in. Each step says all that
 * it changes, in every pane, so a pane that should have followed and one that
 * should have stayed are both caught.
 */
const expect = strict.configure({ soft: true, timeout: 4_000 });

const PLANES: Record<string, CellName[]> = {
	single: ["axial"],
	mpr: ["axial", "coronal", "sagittal"],
	"mpr+3d": ["axial", "coronal", "sagittal"],
};
const LAYOUTS = Object.keys(PLANES);
const MODES = ["alone", "linked", "free"] as const;
type Mode = (typeof MODES)[number];

/** As a snapshot rounds it. */
const PI = Math.round(Math.PI * 1000) / 1000;

/** Two volumes that differ in size, spacing and range of values. */
async function open(
	page: Parameters<typeof ViewerHandle.open>[0],
	layout: string,
	mode: Mode,
	query: Record<string, string> = {},
): Promise<ViewerHandle> {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout,
		...(mode === "alone" ? {} : { compare: "ct-aniso" }),
		...query,
	});
	if (mode === "free")
		for (const lock of ["camera", "voi"] as const)
			await viewer.toolbar.setLock(lock, false);
	return viewer;
}

const sidesOf = (mode: Mode): Side[] => (mode === "alone" ? ["a"] : ["a", "b"]);

/** The sides that move when `side` is moved. */
const moved = (mode: Mode, side: Side): Side[] =>
	mode === "linked" ? ["a", "b"] : [side];

/** Do something, and check that it changed this and nothing else. */
async function changing(
	viewer: ViewerHandle,
	what: string,
	expected: string[],
	act: () => Promise<unknown>,
): Promise<void> {
	const before = await snapshot(viewer);
	await act();
	await expect
		.poll(
			async () =>
				changes(before, await snapshot(viewer)).filter(
					(c) => !/^3d.* window$/.test(c),
				),
			what,
		)
		.toEqual([...expected].sort());
}

/** Window, pan, zoom and scroll every pane, the right side further than the left. */
async function moveEverything(
	viewer: ViewerHandle,
	layout: string,
	mode: Mode,
) {
	const { page, toolbar } = viewer;
	await toolbar.selectTool("wwwc");
	for (const side of sidesOf(mode)) {
		const by = side === "a" ? 15 : 30;
		for (const cell of PLANES[layout]) {
			const at = await pointOn(viewer, cell, side);
			await drag(page, at, [by, 10]);
			await drag(page, at, [by, 10], "middle");
			await drag(page, at, [0, by], "right");
			await page.mouse.wheel(0, 100);
		}
		if (layout === "mpr+3d")
			await drag(page, await pointOn(viewer, "3d", side), [by, 20]);
	}
}

const ACTIONS = [
	["window", "wwwc", "left"],
	["pan", "pan", "left"],
	["zoom", "zoom", "left"],
	["slice", "scroll", "left"],
	["pan", null, "middle"],
	["zoom", null, "right"],
	["slice", null, "wheel"],
] as const;

/** All that an action in one pane changes. */
function effect(
	layout: string,
	mode: Mode,
	what: string,
	cell: CellName,
	side: Side,
) {
	// Zooming keeps the point under the pointer where it is.
	const parts = what === "zoom" ? ["pan", "zoom"] : [what];
	const cells = what === "window" ? PLANES[layout] : [cell];
	return cells.flatMap((c) =>
		moved(mode, side).flatMap((s) => parts.map((part) => `${c}.${s} ${part}`)),
	);
}

for (const layout of LAYOUTS)
	for (const mode of MODES)
		test(`mouse: ${layout}, ${mode}`, async ({ page }) => {
			const viewer = await open(page, layout, mode);
			const panes = PLANES[layout].flatMap((cell) =>
				sidesOf(mode).map((side) => ({ cell, side })),
			);
			let way = 1;
			for (const [what, tool, button] of ACTIONS) {
				if (tool) await viewer.toolbar.selectTool(tool);
				for (const { cell, side } of panes) {
					way = -way;
					const at = await pointOn(viewer, cell, side);
					await changing(
						viewer,
						`${what}, ${button} button, ${cell}.${side}`,
						effect(layout, mode, what, cell, side),
						async () => {
							if (button !== "wheel")
								return drag(page, at, [20 * way, 24 * way], button);
							await page.mouse.move(...at);
							await page.mouse.wheel(0, 100 * way);
						},
					);
				}
			}
		});

for (const mode of MODES)
	test(`mouse in 3D: ${mode}`, async ({ page }) => {
		const viewer = await open(page, "mpr+3d", mode);
		const turnOrMove = async (
			what: string,
			side: Side,
			act: () => Promise<unknown>,
		) => {
			const before = await snapshot(viewer);
			await act();
			const panes = moved(mode, side).map((s) => `3d.${s} ${what}`);
			// Seen along the new direction, the same point has another depth.
			const seen = async () =>
				changes(before, await snapshot(viewer)).filter(
					(c) => c.endsWith(` ${what}`) || !c.startsWith("3d"),
				);
			await expect.poll(seen, `${what}, ${side}`).toEqual(panes);
		};
		for (const side of sidesOf(mode)) {
			const at = await pointOn(viewer, "3d", side);
			await turnOrMove("turn", side, () => drag(page, at, [25, 15]));
			await page.keyboard.down("Shift");
			await turnOrMove("pan", side, () => drag(page, at, [25, 15]));
			await page.keyboard.up("Shift");
			await turnOrMove("zoom", side, () => drag(page, at, [0, 20], "right"));
			await turnOrMove("pan", side, () => drag(page, at, [9, 20], "middle"));
		}
	});

for (const layout of LAYOUTS)
	for (const mode of MODES)
		test(`slice buttons and arrow keys: ${layout}, ${mode}`, async ({
			page,
		}) => {
			const viewer = await open(page, layout, mode);
			for (const cell of PLANES[layout]) {
				const sides = moved(mode, "a").map((s) => `${cell}.${s} slice`);
				for (const name of ["Next", "Previous"])
					await changing(viewer, `${name} ${cell}`, sides, () =>
						viewer.root
							.getByRole("button", { name: `${name} ${cell} slice` })
							.click(),
					);
				await viewer.toolbar.selectTool("pan");
				await page.mouse.click(...(await pointOn(viewer, cell, "a")));
				for (const key of ["ArrowDown", "ArrowUp"])
					await changing(viewer, `${key} ${cell}`, sides, () =>
						page.keyboard.press(key),
					);
			}
		});

for (const layout of LAYOUTS)
	for (const mode of MODES)
		test(`reset undoes every move: ${layout}, ${mode}`, async ({ page }) => {
			const viewer = await open(page, layout, mode);
			const start = await snapshot(viewer);
			const shake = () => moveEverything(viewer, layout, mode);
			await shake();
			expect(changes(start, await snapshot(viewer))).not.toEqual([]);
			await viewer.toolbar.role("reset").click();
			await expect
				.poll(async () => changes(start, await snapshot(viewer)))
				.toEqual([]);
			if (mode !== "free") return;
			// A difference kept by a new link is no reason to miss the start.
			await shake();
			for (const lock of ["camera", "voi"] as const)
				await viewer.toolbar.setLock(lock, true);
			await viewer.toolbar.role("reset").click();
			await expect
				.poll(async () => changes(start, await snapshot(viewer)), "linked anew")
				.toEqual([]);
		});

for (const layout of LAYOUTS)
	test(`a comparison leaves the first volume as it was: ${layout}`, async ({
		page,
	}) => {
		const viewer = await open(page, layout, "linked");
		const both = await snapshot(viewer);
		const left = (s: Snapshot) =>
			Object.fromEntries(Object.entries(s).filter(([k]) => k.endsWith(".a")));
		expect(both["axial.a"].window, "its own window").toEqual([0, 1600]);
		expect(both["axial.b"].window, "the same window").toEqual([0, 1600]);
		await viewer.toolbar.toggleCompare();
		expect(changes(left(both), await snapshot(viewer)), "off").toEqual([]);
		const at = await pointOn(viewer, "axial", "a");
		await viewer.toolbar.selectTool("wwwc");
		await drag(page, at, [30, 20]);
		await page.mouse.wheel(0, 300);
		const alone = await snapshot(viewer);
		await viewer.toolbar.toggleCompare();
		await expect
			.poll(async () => changes(alone, await snapshot(viewer)), "on")
			.toEqual(
				Object.keys(both)
					.filter((k) => k.endsWith(".b"))
					.map((k) => `${k} new`)
					.sort(),
			);
		const again = await snapshot(viewer);
		for (const cell of PLANES[layout])
			expect(again[`${cell}.b`], cell).toEqual(again[`${cell}.a`]);
	});

for (const mode of ["linked", "free"] as const)
	test(`windows, slices and tools outlive a layout change: ${mode}`, async ({
		page,
	}) => {
		const viewer = await open(page, "single", mode);
		await viewer.toolbar.selectTool("wwwc");
		for (const side of ["a", "b"] as const)
			await drag(page, await pointOn(viewer, "axial", side), [
				side === "a" ? 30 : 60,
				10,
			]);
		await page.mouse.wheel(0, 500);
		if (mode === "free") {
			await viewer.toolbar.setLock("voi", true);
		}
		const before = await snapshot(viewer);
		for (const layout of ["mpr", "mpr+3d", "single"]) {
			await viewer.toolbar.layoutSelect.selectOption(layout);
			for (const side of ["a", "b"] as const)
				for (const cell of PLANES[layout]) {
					const pane = async () => (await snapshot(viewer))[`${cell}.${side}`];
					await expect
						.poll(async () => (await pane())?.window, `${layout} ${cell}`)
						.toEqual(before[`axial.${side}`].window);
				}
			for (const side of ["a", "b"] as const)
				await expect
					.poll(
						async () => (await snapshot(viewer))[`axial.${side}`]?.slice,
						`${layout} slice ${side}`,
					)
					.toEqual(before[`axial.${side}`].slice);
			expect(await viewer.toolbar.activeTool()).toBe("wwwc");
		}
	});

for (const layout of LAYOUTS)
	for (const compare of [false, true])
		test(`representations: ${layout}${compare ? ", compared" : ""}`, async ({
			page,
		}) => {
			const viewer = await ViewerHandle.open(page, {
				volume: "cplx",
				layout,
				...(compare ? { compare: "cplx" } : {}),
			});
			const ranges = {
				phase: [-PI, PI],
				real: [-1.2, 1.2],
				logMagnitude: [-6, 0.2],
				imaginary: [-1.2, 1.2],
				magnitude: [0, 1.2],
			};
			for (const [name, range] of Object.entries(ranges)) {
				await viewer.toolbar.representationSelect.selectOption(name);
				await expect
					.poll(
						async () => [
							...new Set(
								Object.values(await snapshot(viewer)).map((p) =>
									p.window.join(),
								),
							),
						],
						name,
					)
					.toEqual([range.join()]);
			}
		});

for (const mode of ["alone", "linked"] as const)
	for (const tool of MEASURE_TOOL_IDS)
		test(`${tool} in every pane: ${mode}`, async ({ page }) => {
			const viewer = await open(page, "mpr", mode);
			const count = () =>
				page.evaluate(
					() => window.__kvader!.viewers[0].getAnnotations().length,
				);
			for (const cell of PLANES.mpr)
				for (const side of sidesOf(mode)) {
					await viewer.toolbar.selectTool(tool);
					const [x, y] = await pointOn(viewer, cell, side);
					await drag(page, [x - 15, y - 20], [30, 40]);
					if (tool === "angle") {
						await page.mouse.move(x - 10, y + 10);
						await page.mouse.click(x - 15, y + 20);
					}
					await expect.poll(count, `${cell}.${side}`).toBe(1);
					await expect
						.poll(
							() =>
								viewer
									.cell(cell)
									.locator(`[data-side="${side}"] svg g`)
									.count(),
							`drawn in ${cell}.${side}`,
						)
						.toBeGreaterThan(0);
					await viewer.toolbar.open("measure");
					await viewer.toolbar.role("clear-measurements").click();
					await expect.poll(count, "deleted").toBe(0);
				}
		});

for (const mode of ["alone", "linked"] as const)
	test(`buttons given other tools keep them in every layout: ${mode}`, async ({
		page,
	}) => {
		const viewer = await open(page, "mpr", mode);
		const { toolbar } = viewer;
		await toolbar.open("more");
		// Swaps the two: wheel pans, middle moves through the slices.
		await toolbar.bindingSelect("middle").selectOption("scroll");
		await toolbar.close("more");
		for (const layout of ["mpr", "mpr+3d", "single"]) {
			if (layout !== "mpr") await toolbar.layoutSelect.selectOption(layout);
			const panes =
				(PLANES[layout].length + (layout === "mpr+3d" ? 1 : 0)) *
				sidesOf(mode).length;
			await expect
				.poll(async () => Object.keys(await snapshot(viewer)).length)
				.toBe(panes);
			for (const cell of PLANES[layout])
				for (const side of sidesOf(mode)) {
					const at = await pointOn(viewer, cell, side);
					await changing(
						viewer,
						`${layout}, ${cell}.${side}`,
						effect(layout, mode, "slice", cell, side),
						() => drag(page, at, [0, 30], "middle"),
					);
				}
		}
	});

test("tool shortcuts work in every layout, whichever pane was used last", async ({
	page,
}) => {
	const viewer = await open(page, "mpr+3d", "linked");
	for (const layout of ["mpr+3d", "mpr", "single"]) {
		await viewer.toolbar.layoutSelect.selectOption(layout);
		for (const cell of PLANES[layout])
			for (const side of ["a", "b"] as const) {
				await page.keyboard.press("p");
				await page.mouse.click(...(await pointOn(viewer, cell, side)));
				for (const [id, key] of Object.entries({
					wwwc: "w",
					zoom: "z",
					scroll: "s",
					length: "l",
					"ellipse-roi": "e",
					pan: "p",
				})) {
					await page.keyboard.press(key);
					await expect.poll(() => viewer.toolbar.activeTool()).toBe(id);
				}
			}
	}
});

/** Every pane as it looks. */
const pictures = (viewer: ViewerHandle): Promise<Record<string, string>> =>
	viewer.page.evaluate((i) => {
		const { block } = window.__kvader!.viewers[i] as any;
		return Object.fromEntries(
			block.getCells().flatMap((c: any) =>
				[
					[`${c.viewportType}.a`, c.element],
					[`${c.viewportType}.b`, c.comparisonElement],
				]
					.filter(([, el]) => el)
					.map(([name, el]: any) => [
						name,
						el.querySelector("canvas").toDataURL(),
					]),
			),
		);
	}, viewer.index);

test("other dimensions change every pane on both sides", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx-nd",
		compare: "cplx-nd",
		layout: "mpr",
	});
	await expect
		.poll(async () => Object.keys(await snapshot(viewer)).length)
		.toBe(6);
	for (const axis of ["echo", "channel"]) {
		const before = await pictures(viewer);
		const views = await snapshot(viewer);
		await viewer.toolbar.setAxis(axis, 2);
		await expect
			.poll(async () => {
				const now = await pictures(viewer);
				return Object.keys(before).filter((pane) => now[pane] === before[pane]);
			}, `panes that ${axis} left as they were`)
			.toEqual([]);
		expect(changes(views, await snapshot(viewer))).toEqual([]);
		expect(await viewer.comparisonSelection()).toEqual(
			await viewer.selection(),
		);
	}
});

test("choosing the layout that is already there changes nothing", async ({
	page,
}) => {
	const viewer = await open(page, "mpr", "free");
	await page.mouse.move(...(await pointOn(viewer, "axial", "b")));
	await page.mouse.wheel(0, 300);
	const before = await snapshot(viewer);
	await viewer.toolbar.layoutSelect.selectOption("mpr");
	await page.waitForTimeout(500);
	expect(changes(before, await snapshot(viewer))).toEqual([]);
});
