import { expect, test } from "@playwright/test";
import { isRendered } from "../support/canvas";
import { ViewerHandle } from "../support/viewer";

/** Viewers added, moved and removed by the host page, in whatever order it likes. */
test.describe.configure({ mode: "serial" });

test("a source set before the element is in the page loads on connection", async ({
	page,
}) => {
	await ViewerHandle.open(page, { volume: "ct" });
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.evaluate(async () => {
		// biome-ignore lint/suspicious/noExplicitAny: harness globals
		const w = window as any;
		const el = document.createElement("kvader-viewer") as any;
		el.style.cssText = "display:block;width:400px;height:300px";
		await el.setSource(w.__kvaderMakeSource());
		document.getElementById("hosts")!.appendChild(el);
	});
	const late = new ViewerHandle(page, 1);
	await expect.poll(() => late.cellCount()).toBe(1);
	await expect.poll(() => isRendered(late.canvas())).toBe(true);
	expect(await late.cellCount()).toBe(1);
	expect(errors).toEqual([]);
});

test("moving a viewer to another parent keeps its volume", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await page.evaluate(() => {
		const el = document.querySelector("kvader-viewer")!;
		const box = document.createElement("div");
		box.style.cssText = "width:500px;height:400px";
		document.body.appendChild(box);
		box.appendChild(el);
	});
	await expect.poll(() => viewer.cellCount()).toBe(1);
	await expect.poll(() => isRendered(viewer.canvas())).toBe(true);
});

test("removing a viewer while it is still starting leaves no engine behind", async ({
	page,
}) => {
	await ViewerHandle.open(page, { volume: "ct" });
	const engines = await page.evaluate(async () => {
		// biome-ignore lint/suspicious/noExplicitAny: harness globals
		const cs = (window as any).__cornerstone;
		const before = cs.getRenderingEngines().length;
		const el = document.createElement("kvader-viewer");
		document.body.appendChild(el);
		el.remove();
		await new Promise((r) => setTimeout(r, 200));
		return [before, cs.getRenderingEngines().length];
	});
	expect(engines[1]).toBe(engines[0]);
});

test("every one of five viewers keeps drawing", async ({ page }) => {
	// Browsers drop the oldest WebGL context beyond about 16, which used to
	// freeze the first viewer once a page held three.
	const first = await ViewerHandle.open(page, { volume: "ct" });
	const warnings: string[] = [];
	page.on("console", (m) => {
		if (/too many active webgl/i.test(m.text())) warnings.push(m.text());
	});
	await page.evaluate(async () => {
		// biome-ignore lint/suspicious/noExplicitAny: harness globals
		const w = window as any;
		for (let i = 0; i < 4; i++) {
			const el = document.createElement("kvader-viewer") as any;
			el.style.cssText = "display:block;width:300px;height:220px";
			document.body.appendChild(el);
			await el.setSource(w.__kvaderMakeSource());
		}
	});
	const all = [first, ...[1, 2, 3, 4].map((i) => new ViewerHandle(page, i))];
	const fingerprint = (v: ViewerHandle) =>
		v
			.canvas()
			.evaluate((el) => (el as HTMLCanvasElement).toDataURL("image/png"));
	for (const v of all)
		await expect.poll(() => isRendered(v.canvas())).toBe(true);
	const before = await Promise.all(all.map(fingerprint));
	await page.evaluate(() => {
		for (const el of document.querySelectorAll("kvader-viewer"))
			// biome-ignore lint/suspicious/noExplicitAny: private-but-present element state
			(el as any).block.setSliceIndex(12);
	});
	for (const [i, v] of all.entries())
		await expect
			.poll(async () => (await fingerprint(v)) !== before[i])
			.toBe(true);
	expect(warnings).toEqual([]);
});
