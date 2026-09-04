import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Risk 1 — the element lives in an open shadow root inside somebody else's
 * page. The spike proved cornerstone works there; these keep it working when
 * the host's CSS, scroll position and transforms are all against us.
 */
test.describe.configure({ mode: "serial" });

/**
 * Click at a fraction of the canvas with the probe tool and report the voxel
 * index cornerstone resolved. That index is the hit-test, expressed in data
 * coordinates — exactly what a broken client-to-world mapping would move.
 */
async function probeIndexAt(
	page: Page,
	viewer: ViewerHandle,
	fx: number,
	fy: number,
): Promise<number[] | null> {
	await viewer.toolbar.selectTool("probe");
	await page.evaluate(() =>
		// biome-ignore lint/suspicious/noExplicitAny: element method by name
		(window as any).__volview.viewers[0].clearAnnotations(),
	);
	const box = (await viewer.canvas("axial").boundingBox())!;
	await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);

	const read = () =>
		page.evaluate(() => {
			// biome-ignore lint/suspicious/noExplicitAny: annotation shape is cornerstone's
			const anns = (
				window as any
			).__volview.viewers[0].getAnnotations() as any[];
			const stats = anns[0]?.data?.cachedStats ?? {};
			for (const key of Object.keys(stats)) {
				const index = stats[key]?.index;
				if (Array.isArray(index)) return index as number[];
			}
			return null;
		});
	await expect.poll(read).not.toBeNull();
	return read();
}

test("hostile host CSS does not move the hit-testing", async ({ page }) => {
	const plain = await ViewerHandle.open(page, {
		volume: "stride",
		layout: "single",
	});
	const baseline = await probeIndexAt(page, plain, 0.35, 0.6);

	const hostile = await ViewerHandle.open(page, {
		volume: "stride",
		layout: "single",
		hostcss: "1",
	});
	const underCss = await probeIndexAt(page, hostile, 0.35, 0.6);

	// The host's rules stop at the boundary: the shadow canvas keeps its own
	// margin and is not the scaled, translated thing the page asked for.
	const shadowStyle = await hostile.canvas("axial").evaluate((el) => {
		const s = getComputedStyle(el);
		return { margin: s.marginTop, transform: s.transform };
	});
	expect(shadowStyle.margin).toBe("0px");
	expect(shadowStyle.transform).toBe("none");

	// And the same fraction of the canvas still lands on the same voxel. The
	// hostile page is a different size, so one voxel of slack is the geometry,
	// not the mapping.
	for (let i = 0; i < 3; i++)
		expect(Math.abs(underCss![i] - baseline![i])).toBeLessThanOrEqual(1);
});

test("scroll and a transformed parent do not move the hit-testing", async ({
	page,
}) => {
	const plain = await ViewerHandle.open(page, {
		volume: "stride",
		layout: "single",
	});
	const baseline = await probeIndexAt(page, plain, 0.4, 0.45);

	const offset = await ViewerHandle.open(page, {
		volume: "stride",
		layout: "single",
		offset: "1",
	});
	await page.evaluate(() => window.scrollTo(0, 500));
	const moved = await probeIndexAt(page, offset, 0.4, 0.45);

	// Same fraction of the canvas, same voxel — the scroll offset and the
	// parent's translate are both absorbed by `getBoundingClientRect`. The cell
	// is a different size here, so one voxel of slack is geometry, not mapping.
	for (let i = 0; i < 3; i++)
		expect(Math.abs(moved![i] - baseline![i])).toBeLessThanOrEqual(1);
});

test("events cross the boundary retargeted to the host element", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "dyn" });

	const seen = await page.evaluate(async () => {
		const el = document.querySelector("volume-viewer") as HTMLElement;
		const result = new Promise<{ tag: string; composed: boolean }>(
			(resolve) => {
				document.addEventListener(
					"vv-state-change",
					(e) => {
						const ev = e as CustomEvent;
						resolve({
							tag: (ev.target as HTMLElement).tagName.toLowerCase(),
							composed: ev.composed,
						});
					},
					{ once: true },
				);
			},
		);
		// biome-ignore lint/suspicious/noExplicitAny: element method by name
		(el as any).resetView();
		return result;
	});

	expect(seen.tag).toBe("volume-viewer");
	expect(seen.composed).toBe(true);
	expect(await viewer.canvasCount()).toBeGreaterThan(0);
});

test("keyboard focus enters the toolbar from the light DOM", async ({
	page,
}) => {
	await ViewerHandle.open(page, { volume: "ct", button: "1" });
	await page.locator("#before").focus();
	await page.keyboard.press("Tab");

	const focus = await page.evaluate(() => ({
		host: document.activeElement?.tagName.toLowerCase() ?? "",
		inner:
			(
				document.activeElement as HTMLElement & { shadowRoot?: ShadowRoot }
			)?.shadowRoot?.activeElement?.tagName.toLowerCase() ?? null,
	}));

	expect(focus.host).toBe("volume-viewer");
	expect(focus.inner).not.toBeNull();
});

test("a closed shadow root is unsupported and says so", async ({ page }) => {
	// Documented as unsupported: a host that puts `<volume-viewer>` inside its
	// own *closed* root leaves the suite (and the element's own tooling) with
	// no way in from outside. `ViewerHandle` relies on Playwright's CSS engine
	// piercing shadow roots, which a closed one refuses, so this test drives
	// the page directly and reaches the element via the one door still open:
	// the harness's own JS reference into `window.__volview`.
	const errors: string[] = [];
	page.on("console", (msg) => {
		if (msg.type() === "error") errors.push(msg.text());
	});

	await page.goto("/examples/fixture/index.html?volume=ct&closedhost=1");
	await page.waitForFunction(() => window.__volview !== undefined);
	await page.evaluate(() => window.__volview!.ready);

	expect(errors.some((e) => e.includes("closed shadow root"))).toBe(true);

	// The element still works — closedness only blocks tooling reaching in
	// from outside, not the element's own (open) shadow root.
	const rendered = await page.evaluate(() => {
		const canvas = window.__volview!.viewers[0].shadowRoot?.querySelector(
			"canvas",
		) as HTMLCanvasElement | null | undefined;
		return !!canvas;
	});
	expect(rendered).toBe(true);
});
