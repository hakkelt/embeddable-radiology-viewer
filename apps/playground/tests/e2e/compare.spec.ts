import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §8 — comparison. Two volumes in one divider split, with a per-property
 * link policy: `linked` holds them equal, `offset` holds their difference,
 * `free` decouples them. The policies are the product's whole comparison
 * story, so each one is asserted on both sides of the split.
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

/** Cycle a link button until it reads the wanted policy. */
async function setPolicy(
	viewer: ViewerHandle,
	link: string,
	policy: "linked" | "offset" | "free",
): Promise<void> {
	const button = viewer.root.locator(`[data-link="${link}"]`);
	for (let i = 0; i < 4; i++) {
		const current = await button.getAttribute("data-policy");
		if (current === policy) return;
		await button.click();
		// The toolbar re-renders asynchronously; without waiting for the attribute
		// to actually change, the next iteration reads a stale value and cycles
		// past the policy it was asked for.
		await expect(button).not.toHaveAttribute("data-policy", current ?? "");
	}
	await expect(button).toHaveAttribute("data-policy", policy);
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

test("the divider position is shared by every cell", async ({ page }) => {
	const viewer = await openCompare(page);
	await viewer.toolbar.divider.fill("30");
	await viewer.toolbar.divider.dispatchEvent("input");
	await expect.poll(() => viewer.dividerPercent()).toBe(30);

	// Every cell's comparison side is clipped to the same fraction.
	const widths = await viewer.root
		.locator('[data-side="b"]')
		.evaluateAll((els) =>
			els.map((el) => getComputedStyle(el as HTMLElement).clipPath),
		);
	expect(new Set(widths).size).toBe(1);
});

test("the divider clamps and is keyboard-operable", async ({ page }) => {
	const viewer = await openCompare(page);
	const divider = viewer.toolbar.divider;

	// The control cannot express an out-of-range position at all: the slider is
	// bounded, and the block clamps whatever it is handed.
	await expect(divider).toHaveAttribute("min", "5");
	await expect(divider).toHaveAttribute("max", "95");
	await page.evaluate(() =>
		// biome-ignore lint/suspicious/noExplicitAny: block method by name
		(window as any).__volview.viewers[0].block.setDividerPosition(140),
	);
	await expect.poll(() => viewer.dividerPercent()).toBeLessThanOrEqual(100);
	await page.evaluate(() =>
		// biome-ignore lint/suspicious/noExplicitAny: block method by name
		(window as any).__volview.viewers[0].block.setDividerPosition(-40),
	);
	await expect.poll(() => viewer.dividerPercent()).toBeGreaterThanOrEqual(0);

	await divider.fill("50");
	await divider.dispatchEvent("input");
	await expect.poll(() => viewer.dividerPercent()).toBe(50);
	await divider.focus();
	await page.keyboard.press("ArrowRight");
	await expect.poll(() => viewer.dividerPercent()).toBeGreaterThan(50);
	await page.keyboard.press("Home");
	await expect.poll(() => viewer.dividerPercent()).toBeLessThan(50);
});

test("camera: linked, offset and free behave differently", async ({ page }) => {
	const viewer = await openCompare(page);

	await setPolicy(viewer, "camera", "linked");
	const linkedBefore = (await viewer.camera("axial", "b")) as {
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
	const linkedAfter = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	expect(linkedAfter.focalPoint).not.toEqual(linkedBefore.focalPoint);

	await setPolicy(viewer, "camera", "free");
	const freeBefore = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	await panPrimary(page, viewer, -80);
	const freeAfter = (await viewer.camera("axial", "b")) as {
		focalPoint: number[];
	};
	expect(freeAfter.focalPoint).toEqual(freeBefore.focalPoint);

	// `offset` keeps the difference the free pan just created.
	await setPolicy(viewer, "camera", "offset");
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

test("voi: linked follows, free does not", async ({ page }) => {
	const viewer = await openCompare(page);
	await setPolicy(viewer, "voi", "linked");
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

	await setPolicy(viewer, "voi", "free");
	const held = await window();
	await drag(-100);
	expect(await window()).toBe(held);
});

test("a stored camera difference can be cleared", async ({ page }) => {
	const viewer = await openCompare(page);
	// The difference has to be made *under* `offset`: the lock cycles
	// free → linked → offset, and entry to `linked` discards a stored diff by
	// design. So pan the comparison side, which `offset` is there to allow.
	await setPolicy(viewer, "camera", "offset");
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

	// Right-click on the `offset` lock is the clear-difference gesture.
	await viewer.root.locator('[data-link="camera"]').click({ button: "right" });
	await expect.poll(diff).toBeLessThan(0.5);
});

test("the repr link is two-state — there is no offset for it", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx",
		compare: "cplx",
		layout: "single",
	});
	const button = viewer.root.locator('[data-link="repr"]');
	const seen = new Set<string>();
	for (let i = 0; i < 4; i++) {
		seen.add((await button.getAttribute("data-policy")) ?? "");
		await button.click();
	}
	expect([...seen].sort()).toEqual(["free", "linked"]);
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
	// exclusive axis may be silently hidden — spec §8 says show it, disabled,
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

test("dual time sliders move together under offset and apart under free", async ({
	page,
}) => {
	const viewer = await openCompare(page);
	const t2 = viewer.root.locator('input[aria-label="Comparison time"]');
	await setPolicy(viewer, "time", "offset");

	await t2.fill("3");
	await t2.dispatchEvent("input");
	await expect
		.poll(async () => (await viewer.comparisonSelection()).time)
		.toBe(3);
	const primary = (await viewer.selection()).time ?? 0;

	// Moving the primary keeps the +3 difference.
	const frame = viewer.toolbar.role("frame");
	await frame.fill(String(primary + 2));
	await frame.dispatchEvent("input");
	await expect
		.poll(async () => (await viewer.comparisonSelection()).time)
		.toBe(primary + 5);
});

test("comparison off leaves the primary viewer as it was", async ({ page }) => {
	const viewer = await openCompare(page);
	await expect(viewer.root.locator('[data-side="b"] canvas')).toHaveCount(3);

	await viewer.toolbar.compareToggle.click();
	await expect(viewer.root.locator('[data-side="b"] canvas')).toHaveCount(0);
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);

	await viewer.toolbar.compareToggle.click();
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
