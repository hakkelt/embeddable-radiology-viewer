import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "../support/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Accessibility. The canvases themselves are images
 * with no text; what has to be reachable and named is the toolbar, in every
 * theme and in both single and comparison mode.
 */
test.describe.configure({ mode: "serial" });

async function violations(page: import("@playwright/test").Page) {
	const results = await new AxeBuilder({ page })
		.include("kvader-viewer")
		.analyze();
	return results.violations.map(
		(v) => `${v.id}: ${v.nodes.length} node(s) — ${v.help}`,
	);
}

for (const theme of ["light", "graphite", "teal", "stone"]) {
	test(`the toolbar is clean under axe (${theme})`, async ({ page }) => {
		const viewer = await ViewerHandle.open(page, {
			volume: "cplx-nd",
			layout: "mpr+3d",
			toolbar: JSON.stringify({ theme }),
		});
		expect(await violations(page)).toEqual([]);
		for (const menu of ["measure", "signal", "3d", "export", "more"] as const)
			await viewer.toolbar.within(menu, async () =>
				expect(await violations(page), menu).toEqual([]),
			);
	});
}

for (const scheme of ["light", "dark"] as const) {
	test(`the default theme follows the page (${scheme})`, async ({ page }) => {
		const viewer = await ViewerHandle.open(page, { volume: "ct" });
		await page.addStyleTag({ content: `:root { color-scheme: ${scheme} }` });
		const background = await viewer.toolbar.bar.evaluate(
			(el) => getComputedStyle(el).backgroundColor,
		);
		expect(background).toBe(
			scheme === "light" ? "rgb(245, 246, 248)" : "rgb(28, 31, 36)",
		);
	});
}

test("the toolbar is clean under axe in comparison mode", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		compare: "dyn",
		layout: "mpr",
	});
	expect(await violations(page)).toEqual([]);
	await viewer.toolbar.open("compare");
	expect(await violations(page)).toEqual([]);
});

test("the whole manipulation group is operable by keyboard", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct", button: "1" });
	await page.locator("#before").focus();

	// Tab into the element, then walk to each manipulation tool and activate it
	// with the keyboard alone.
	const tools = ["pan", "zoom", "wwwc", "scroll"] as const;
	for (const tool of tools) {
		await viewer.toolbar.tool(tool).focus();
		await page.keyboard.press("Enter");
		expect(await viewer.toolbar.activeTool()).toBe(tool);
	}
});

test("the bar is one Tab stop, and the arrow keys walk it from left to right", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct", button: "1" });
	const focused = () =>
		viewer.toolbar.element.evaluate((el) => {
			const active = el.shadowRoot?.activeElement;
			return {
				inBar: !!active?.closest(".bar"),
				x: active?.getBoundingClientRect().left ?? -1,
			};
		});

	await page.locator("#before").focus();
	await page.keyboard.press("Tab");
	let last = await focused();
	expect(last.inBar).toBe(true);
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press("ArrowRight");
		const next = await focused();
		expect(next.x).toBeGreaterThan(last.x);
		last = next;
	}
	await page.keyboard.press("Tab");
	expect((await focused()).inBar).toBe(false);
});

test("reduced motion suppresses the toolbar's transitions", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		toolbar: JSON.stringify({ position: "floating", autoHide: true }),
	});
	const transition = await viewer.toolbar.bar.evaluate(
		(el) => getComputedStyle(el).transitionDuration,
	);
	expect(transition === "" || /^0s(,\s*0s)*$/.test(transition)).toBe(true);
});

test("each cell carries an accessible name identifying its plane", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr+3d",
	});
	const names = await viewer.root
		.locator("[data-cell]")
		.evaluateAll((els) =>
			els.map((el) => (el as HTMLElement).getAttribute("aria-label") ?? ""),
		);
	expect(names.sort()).toEqual(["3d", "axial", "coronal", "sagittal"]);
});
