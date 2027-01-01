import type { Page } from "@playwright/test";
import { expect, test } from "../support/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Comparison. Two volumes in one divider split. Camera and VOI each
 * carry a two-state lock (`offset` = locked, maintaining whatever diff was
 * captured when locked, zero by default; `free` = unlocked, independent). A
 * per-axis link (time, echo, ...) stays three-state (`linked`/`offset`/
 * `free`). Representation is never a lock — it is always synced while a
 * comparison is active.
 */
test.describe.configure({ mode: "serial" });

async function openCompare(
	page: Page,
	query: Record<string, string> = {},
): Promise<ViewerHandle> {
	return ViewerHandle.open(page, {
		volume: "dyn",
		compare: "dyn",
		layout: "mpr",
		...query,
	});
}

/** Cycle a per-axis link button (three-state) until it reads the wanted policy. */
async function setAxisPolicy(
	viewer: ViewerHandle,
	link: string,
	policy: "linked" | "offset" | "free",
): Promise<void> {
	const button = viewer.root.locator(`[data-link="${link}"]`);
	await viewer.toolbar.open("compare");
	for (let i = 0; i < 4; i++) {
		const current = await button.getAttribute("data-policy");
		if (current === policy) break;
		await button.click();
		// The toolbar re-renders asynchronously; without waiting for the attribute
		// to actually change, the next iteration reads a stale value and cycles
		// past the policy it was asked for.
		await expect(button).not.toHaveAttribute("data-policy", current ?? "");
	}
	await expect(button).toHaveAttribute("data-policy", policy);
	await viewer.toolbar.close("compare");
}

/** Toggle the camera/voi lock button until it reads the wanted (two-state) policy. */
async function setLockPolicy(
	viewer: ViewerHandle,
	label: "camera" | "voi",
	locked: boolean,
): Promise<void> {
	const button = viewer.toolbar.lockButton(label);
	const wanted = locked ? "offset" : "free";
	await viewer.toolbar.open("compare");
	for (let i = 0; i < 3; i++) {
		const current = await button.getAttribute("data-policy");
		if (current === wanted) break;
		await button.click();
		await expect(button).not.toHaveAttribute("data-policy", current ?? "");
	}
	await expect(button).toHaveAttribute("data-policy", wanted);
	await viewer.toolbar.close("compare");
}

/** The on-canvas divider handle for one cell (the toolbar has no divider control). */
function dividerHandle(
	viewer: ViewerHandle,
	cell: Parameters<ViewerHandle["cell"]>[0] = "axial",
) {
	return viewer.cell(cell).locator('[data-role="divider-handle"]');
}

async function panPrimary(page: Page, viewer: ViewerHandle, dx: number) {
	await viewer.toolbar.selectTool("pan");
	const box = (await viewer.canvas("axial", "a").boundingBox())!;
	// Stay in the left quarter: the comparison side overlays the right of the
	// cell, so a drag from the centre lands on B, not A.
	const cx = box.x + box.width * 0.25;
	const cy = box.y + box.height / 2;
	await page.mouse.move(cx, cy);
	await page.mouse.down();
	await page.mouse.move(cx + dx, cy, { steps: 10 });
	await page.mouse.up();
}

test("comparison brings up a second viewport in every cell", async ({
	page,
}) => {
	const viewer = await openCompare(page);
	expect(await viewer.cellCount()).toBe(3);
	await expect(viewer.root.locator('[data-side="b"] canvas')).toHaveCount(3);
	expect((await viewer.stats("axial", "b")).variance).toBeGreaterThan(1);
});

test("the divider is independent per viewport, not shared", async ({
	page,
}) => {
	const viewer = await openCompare(page);
	await expect.poll(() => viewer.dividerPercent("axial")).toBe(50);
	await expect.poll(() => viewer.dividerPercent("coronal")).toBe(50);

	// Drag only the axial cell's handle.
	const handle = dividerHandle(viewer, "axial");
	await handle.focus();
	await page.keyboard.press("Home"); // clamps to DIVIDER_MIN (5)
	await expect.poll(() => viewer.dividerPercent("axial")).toBe(5);
	// The other cells' dividers never moved.
	await expect.poll(() => viewer.dividerPercent("coronal")).toBe(50);
	await expect.poll(() => viewer.dividerPercent("sagittal")).toBe(50);

	// Each cell's own comparison side is clipped to its own fraction.
	const clip = (cell: "axial" | "coronal") =>
		viewer
			.cell(cell)
			.locator('[data-side="b"]')
			.evaluate((el) => getComputedStyle(el as HTMLElement).clipPath);
	expect(await clip("axial")).not.toBe(await clip("coronal"));
});

test("the divider clamps and is keyboard-operable", async ({ page }) => {
	const viewer = await openCompare(page);
	const handle = dividerHandle(viewer, "axial");

	// The control cannot express an out-of-range position at all: the block
	// clamps whatever it is handed, and the DOM handle exposes the same bounds.
	await expect(handle).toHaveAttribute("aria-valuemin", "5");
	await expect(handle).toHaveAttribute("aria-valuemax", "95");
	await page.evaluate(() => {
		const block = (window as any).__kvader.viewers[0].block;
		const cellId = block
			.getCells()
			.find((c: { viewportType: string }) => c.viewportType === "axial").cellId;
		block.setDividerPosition(cellId, 140);
	});
	await expect
		.poll(() => viewer.dividerPercent("axial"))
		.toBeLessThanOrEqual(100);

	await handle.focus();
	await page.keyboard.press("Home");
	await expect.poll(() => viewer.dividerPercent("axial")).toBe(5);
	await page.keyboard.press("End");
	await expect.poll(() => viewer.dividerPercent("axial")).toBe(95);
	await page.keyboard.press("ArrowLeft");
	await expect.poll(() => viewer.dividerPercent("axial")).toBe(94);
});

test("both sides start in the same place, and a new representation keeps it", async ({
	page,
}) => {
	const viewer = await openCompare(page, {
		volume: "cplx",
		compare: "cplx",
	});
	const cameras = async () => [
		await viewer.camera("axial"),
		await viewer.camera("axial", "b"),
	];
	const [a, b] = await cameras();
	expect(b).toEqual(a);

	await panPrimary(page, viewer, 30);
	const moved = await cameras();
	expect(moved[0]).not.toEqual(a);
	await viewer.toolbar.representationSelect.selectOption("phase");
	await expect.poll(() => viewer.representation()).toBe("phase");
	await expect.poll(cameras).toEqual(moved);
});

test("camera: locked mirrors at zero offset, unlocked decouples, re-locking keeps the diff", async ({
	page,
}) => {
	const viewer = await openCompare(page);

	// A fresh comparison activates locked at zero offset (see `initPolicy`):
	// panning the primary carries the comparison side the same delta.
	await setLockPolicy(viewer, "camera", true);
	const lockedBefore = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	const primaryStart = (await viewer.camera("axial", "a")) as {
		focalPoint: number[];
	};
	await panPrimary(page, viewer, 60);
	expect(
		((await viewer.camera("axial", "a")) as { focalPoint: number[] })
			.focalPoint,
	).not.toEqual(primaryStart.focalPoint);
	const lockedAfter = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	expect(lockedAfter.focalPoint).not.toEqual(lockedBefore.focalPoint);

	await setLockPolicy(viewer, "camera", false);
	const freeBefore = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	await panPrimary(page, viewer, -80);
	const freeAfter = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	expect(freeAfter.focalPoint).toEqual(freeBefore.focalPoint);

	// Re-locking keeps the difference the free pan just created.
	await setLockPolicy(viewer, "camera", true);
	const offsetBefore = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	const primaryBefore = (await viewer.camera("axial", "a")) as {
		focalPoint: number[];
	};
	await panPrimary(page, viewer, 40);
	const offsetAfter = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	const primaryAfter = (await viewer.camera("axial", "a")) as {
		focalPoint: number[];
	};
	for (let i = 0; i < 3; i++) {
		const beforeDiff = offsetBefore.focalPoint[i] - primaryBefore.focalPoint[i];
		const afterDiff = offsetAfter.focalPoint[i] - primaryAfter.focalPoint[i];
		expect(Math.abs(afterDiff - beforeDiff)).toBeLessThan(0.5);
	}
});

test("voi: locked follows, unlocked does not", async ({ page }) => {
	const viewer = await openCompare(page);
	await setLockPolicy(viewer, "voi", true);
	await viewer.toolbar.selectTool("wwwc");

	const window = async () => {
		const voi = await viewer.voiOf("axial", "b");
		return voi ? voi.upper - voi.lower : -1;
	};

	const before = await window();
	const box = (await viewer.canvas("axial", "a").boundingBox())!;
	const drag = async (dx: number) => {
		// Left quarter only: the comparison side overlays the right of the cell.
		const x = box.x + box.width * 0.25;
		const y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + dx, y, { steps: 8 });
		await page.mouse.up();
	};
	await drag(100);
	await expect.poll(window).not.toBe(before);

	await setLockPolicy(viewer, "voi", false);
	const held = await window();
	await drag(-100);
	expect(await window()).toBe(held);
});

test("a stored camera difference can be cleared", async ({ page }) => {
	const viewer = await openCompare(page);
	await setLockPolicy(viewer, "camera", false);
	await viewer.toolbar.selectTool("pan");
	const box = (await viewer.canvas("axial", "b").boundingBox())!;
	const x = box.x + box.width * 0.75;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 70, y, { steps: 10 });
	await page.mouse.up();

	const diff = async () => {
		const a = (await viewer.camera("axial", "a")) as { focalPoint: number[] };
		const b = (await viewer.camera("axial", "b")) as { focalPoint: number[] };
		return Math.max(
			...a.focalPoint.map((v, i) => Math.abs(v - b.focalPoint[i])),
		);
	};
	expect(await diff()).toBeGreaterThan(0.5);
	await setLockPolicy(viewer, "camera", true);
	expect(await diff()).toBeGreaterThan(0.5);

	await viewer.toolbar.within("compare", () =>
		viewer.root.locator('[data-align="camera"]').click(),
	);
	await expect.poll(diff).toBeLessThan(0.5);
});

test("representation has no lock control and stays synced across the split", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx",
		compare: "cplx",
		layout: "single",
	});
	// No lock/toggle button exists for representation at all — it is not a
	// link property.
	await expect(viewer.root.locator('[data-link="repr"]')).toHaveCount(0);

	await viewer.toolbar.representationSelect.selectOption("phase");
	await expect.poll(() => viewer.representation()).toBe("phase");
	await expect
		.poll(() =>
			page.evaluate(
				(i) =>
					(window as any).__kvader.viewers[i].currentComparisonController
						?.representation,
				viewer.index,
			),
		)
		.toBe("phase");
});

test("axis links default per axis: time offset, others linked", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx-nd",
		compare: "cplx-nd",
		layout: "single",
	});
	await expect(viewer.root.locator('[data-link="echo"]')).toHaveAttribute(
		"data-policy",
		"linked",
	);

	const timed = await openCompare(page);
	await expect(timed.root.locator('[data-link="time"]')).toHaveAttribute(
		"data-policy",
		"offset",
	);
});

test("an axis present on only one side is shown, free and disabled", async ({
	page,
}) => {
	// `dyn` has `time`; `cplx-nd` has `echo` and `channel`. Neither side's
	// exclusive axis may be silently hidden: show it, disabled,
	// with a title that explains why.
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		compare: "cplx-nd",
		layout: "single",
	});
	const echo = viewer.root.locator('[data-link="echo"]');
	await expect(echo).toHaveAttribute("data-policy", "free");
	await expect(echo).toBeDisabled();
	await expect(echo).toHaveAttribute("title", /one side only/);
});

test("dual time sliders move apart under free and together under offset", async ({
	page,
}) => {
	const viewer = await openCompare(page);
	const frame = viewer.toolbar.role("frame");
	const t2 = viewer.toolbar.role("comparison-frame");
	const times = async () => [
		(await viewer.selection()).time,
		(await viewer.comparisonSelection()).time,
	];
	await setAxisPolicy(viewer, "time", "free");
	await t2.fill("3");
	await expect.poll(times).toEqual([0, 3]);

	// Either slider takes the other along, 3 apart.
	await setAxisPolicy(viewer, "time", "offset");
	await frame.fill("2");
	await expect.poll(times).toEqual([2, 5]);
	await t2.fill("4");
	await expect.poll(times).toEqual([1, 4]);
	// The first waits at its start, and the difference is kept.
	await t2.fill("1");
	await expect.poll(times).toEqual([0, 1]);
	await t2.fill("6");
	await expect.poll(times).toEqual([3, 6]);
});

test("the right side drives the left one too, for window and position", async ({
	page,
}) => {
	const viewer = await openCompare(page);
	const box = (await viewer.canvas("axial", "b").boundingBox())!;
	const drag = async (dx: number) => {
		const x = box.x + box.width * 0.75;
		const y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + dx, y, { steps: 8 });
		await page.mouse.up();
	};
	const width = async (side: "a" | "b") => {
		const voi = await viewer.voiOf("axial", side);
		return voi ? voi.upper - voi.lower : -1;
	};
	const before = await width("a");
	await viewer.toolbar.selectTool("wwwc");
	await drag(40);
	await expect.poll(() => width("a")).not.toBe(before);
	expect(await width("a")).toBeCloseTo(await width("b"));

	const focus = async (side: "a" | "b") =>
		((await viewer.camera("axial", side)) as { focalPoint: number[] })
			.focalPoint;
	const start = await focus("a");
	await viewer.toolbar.selectTool("pan");
	await drag(-50);
	await expect.poll(() => focus("a")).not.toEqual(start);
	const [a, b] = [await focus("a"), await focus("b")];
	for (const i of [0, 1, 2]) expect(a[i]).toBeCloseTo(b[i]);
});

for (const linked of [true, false])
	test(`the right sides of all planes share a window (${linked ? "linked" : "free"})`, async ({
		page,
	}) => {
		const viewer = await openCompare(page);
		if (!linked) await setLockPolicy(viewer, "voi", false);
		const voi = async (side: "a" | "b") =>
			Promise.all(
				(["axial", "coronal", "sagittal"] as const).map((cell) =>
					viewer.voiOf(cell, side),
				),
			);
		const [left] = await voi("a");
		const [right] = await voi("b");
		await viewer.toolbar.selectTool("wwwc");
		const box = (await viewer.canvas("axial", "b").boundingBox())!;
		const x = box.x + box.width * 0.75;
		const y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + 40, y, { steps: 8 });
		await page.mouse.up();

		await expect.poll(async () => (await voi("b"))[0]).not.toEqual(right);
		const [now] = await voi("b");
		expect(await voi("b")).toEqual([now, now, now]);
		const other = linked ? now : left;
		expect(await voi("a")).toEqual([other, other, other]);
	});

test("a constant difference is shown and typed as a difference", async ({
	page,
}) => {
	const viewer = await openCompare(page);
	const frame = viewer.toolbar.role("frame");
	const difference = viewer.toolbar.role("comparison-offset");
	const times = async () => [
		(await viewer.selection()).time,
		(await viewer.comparisonSelection()).time,
	];
	await frame.fill("4");
	await expect.poll(times).toEqual([4, 4]);

	await viewer.toolbar.open("compare");
	await expect(difference).toHaveValue("0");
	await difference.fill("-3");
	await difference.press("Enter");
	await expect.poll(times).toEqual([4, 1]);

	// B stops at its first frame, and the difference is kept for later.
	await frame.fill("2");
	await expect.poll(times).toEqual([2, 0]);
	await expect(difference).toHaveValue("-3");
	await frame.fill("5");
	await expect.poll(times).toEqual([5, 2]);
});

test("a restored difference between the sides is kept while stepping", async ({
	page,
}) => {
	const viewer = await openCompare(page);
	await page.evaluate(async () => {
		const v = (window as any).__kvader.viewers[0];
		await v.applyState({
			...v.getState(),
			selection: { time: 1 },
			comparisonSelection: { time: 3 },
		});
	});
	await viewer.toolbar.role("frame").fill("2");
	await expect
		.poll(async () => (await viewer.comparisonSelection()).time)
		.toBe(4);
});

test("two series of different length can be compared", async ({ page }) => {
	const viewer = await openCompare(page, {
		volume: "dyn-long",
		compare: "dyn",
		layout: "single",
	});
	const frame = viewer.toolbar.role("frame");
	const b = async () => (await viewer.comparisonSelection()).time;
	await frame.fill("5");
	await expect.poll(b).toBe(5);
	// The shorter one stays on its last frame.
	await frame.fill("40");
	await expect.poll(b).toBe(7);
	expect((await viewer.selection()).time).toBe(40);
	await frame.fill("6");
	await expect.poll(b).toBe(6);
});

test("so can two volumes with a different number of echoes", async ({
	page,
}) => {
	const viewer = await openCompare(page, {
		volume: "echo-8",
		compare: "echo-3",
		layout: "single",
	});
	const echoes = async () => [
		(await viewer.selection()).echo,
		(await viewer.comparisonSelection()).echo,
	];
	const echo = viewer.toolbar.bar.getByLabel("echo index");
	for (const [typed, shown] of [
		["2", [1, 1]],
		["7", [6, 2]],
	] as const) {
		await echo.fill(typed);
		await echo.press("Enter");
		await expect.poll(echoes).toEqual(shown);
	}
});

test("comparison off leaves the primary viewer as it was", async ({ page }) => {
	const viewer = await openCompare(page);
	await expect(viewer.root.locator('[data-side="b"] canvas')).toHaveCount(3);

	await viewer.toolbar.toggleCompare();
	await expect(viewer.root.locator('[data-side="b"] canvas')).toHaveCount(0);
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);

	await viewer.toolbar.toggleCompare();
	await expect(viewer.root.locator('[data-side="b"] canvas')).toHaveCount(3);
});

test("the 3D cell takes part in the comparison", async ({ page }) => {
	const viewer = await openCompare(page, { layout: "mpr+3d" });
	expect(await viewer.cellCount()).toBe(4);
	await expect(viewer.root.locator('[data-side="b"] canvas')).toHaveCount(4);
	await expect(viewer.cell("3d").locator('[data-side="b"] canvas')).toHaveCount(
		1,
	);
});
