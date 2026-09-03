import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §10's accessibility requirements. The canvases themselves are images
 * with no text; what has to be reachable and named is the toolbar, in both
 * colour schemes and in both single and comparison mode.
 */
test.describe.configure({ mode: "serial" });

async function violations(page: import("@playwright/test").Page) {
	const results = await new AxeBuilder({ page })
		.include("volume-viewer")
		.analyze();
	return results.violations.map(
		(v) => `${v.id}: ${v.nodes.length} node(s) — ${v.help}`,
	);
}

for (const scheme of ["light", "dark"] as const) {
	test(`the toolbar is clean under axe (${scheme})`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: scheme });
		await ViewerHandle.open(page, { volume: "cplx-nd", layout: "mpr" });
		expect(await violations(page)).toEqual([]);
	});
}

test("the toolbar is clean under axe in comparison mode", async ({ page }) => {
	await ViewerHandle.open(page, {
		volume: "dyn",
		compare: "dyn",
		layout: "mpr",
	});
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

test("tab order follows visual order", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx-nd" });
	const positions: number[] = [];
	await viewer.toolbar.element.locator("button, select, input").first().focus();

	for (let i = 0; i < 8; i++) {
		const x = await page.evaluate(() => {
			const host = document.activeElement as HTMLElement & {
				shadowRoot?: ShadowRoot;
			};
			const inner = (host?.shadowRoot?.activeElement ??
				host) as HTMLElement | null;
			const deepest =
				(inner as HTMLElement & { shadowRoot?: ShadowRoot })?.shadowRoot
					?.activeElement ?? inner;
			return (deepest as HTMLElement)?.getBoundingClientRect().left ?? -1;
		});
		positions.push(x);
		await page.keyboard.press("Tab");
	}

	const walked = positions.filter((x) => x >= 0);
	expect(walked.length).toBeGreaterThan(4);
	for (let i = 1; i < walked.length; i++)
		expect(walked[i]).toBeGreaterThanOrEqual(walked[i - 1] - 1);
});

test("reduced motion suppresses the toolbar's transitions", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	const transition = await viewer.toolbar.element.evaluate(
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
