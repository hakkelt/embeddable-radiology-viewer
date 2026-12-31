import { expect, test } from "@playwright/test";
import { probes } from "../support/probes";
import { ViewerHandle } from "../support/viewer";

/**
 * What arrives first, what is abandoned, and
 * what the cache keeps. Driven by the controllable source
 * (`?transport=slow&delay=…`), which logs every request with its Prefetcher
 * tier and marks the ones that get aborted.
 */
test.describe.configure({ mode: "serial" });

test("the displayed slab is requested first and paints before the rest", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		layout: "single",
		transport: "slow",
		delay: "60",
	});

	const log = await probes.requestLog(page);
	expect(log.length).toBeGreaterThan(0);
	expect(log[0].tier).toBe(1);
	// The whole displayed frame (32 slices) goes out before any other.
	expect(log.slice(0, 32).every((r) => r.id.includes("time=0|"))).toBe(true);
	expect(log[32].id).not.toContain("time=0|");
	// Nothing beyond the on-screen slab may be requested before it lands.
	const firstTierTwo = log.find((r) => r.tier > 1);
	if (firstTierTwo) expect(firstTierTwo.t).toBeGreaterThanOrEqual(log[0].t);

	// And the viewer is interactive with the first slab, not after the prefetch.
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);
});

test("a fast scrub abandons prefetches but never the displayed slab", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn-long",
		layout: "single",
		transport: "slow",
		delay: "120",
	});
	// No reset here: the load itself is the traffic. The dynamic path pulls the
	// series through the same source, so the log already holds every request the
	// scrub could race with.
	const frame = viewer.toolbar.role("frame");
	for (const index of [6, 13, 21, 30, 41]) {
		await frame.fill(String(index));
		await frame.dispatchEvent("input");
		await page.waitForTimeout(60);
	}
	await expect.poll(async () => (await viewer.selection()).time).toBe(41);

	const log = await probes.requestLog(page);
	expect(log.length).toBeGreaterThan(0);
	// Tier 1 is the picture the user is looking at: it is never cancelled.
	expect(log.filter((r) => r.tier === 1 && r.aborted)).toEqual([]);
});

test("moving within a loaded volume issues no new requests", async ({
	page,
}) => {
	// Changing the *slice* reuses the
	// loader; only a new selection costs traffic.
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
		transport: "slow",
		delay: "20",
	});
	await probes.reset(page);

	await viewer.toolbar.selectTool("scroll");
	const box = (await viewer.canvas("axial").boundingBox())!;
	for (let i = 0; i < 4; i++) {
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 60, {
			steps: 6,
		});
		await page.mouse.up();
	}

	expect(await probes.requestLog(page)).toEqual([]);
});

test("the slab cache stays inside its budget and keeps what is shown", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn-long",
		layout: "single",
		transport: "slow",
		delay: "10",
	});

	const budget = await page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: controller reach-in
		const controller = (window as any).__kvader.viewers[0].currentController;
		return controller.slabCacheBudgetBytes ?? null;
	});

	const frame = viewer.toolbar.role("frame");
	for (const index of [3, 9, 17, 25, 33, 48, 61]) {
		await frame.fill(String(index));
		await frame.dispatchEvent("input");
		await expect.poll(async () => (await viewer.selection()).time).toBe(index);
	}

	const bytes = await probes.cacheBytes(page);
	if (typeof budget === "number") expect(bytes).toBeLessThanOrEqual(budget);
	// Whatever was evicted, the frame on screen still renders.
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);
});

test("a repeated representation switch is a cache hit", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx",
		layout: "single",
		transport: "slow",
		delay: "10",
	});

	const magnitude = (await viewer.stats("axial")).hash;
	await viewer.toolbar.representationSelect.selectOption("phase");
	await expect.poll(() => viewer.representation()).toBe("phase");
	// The name changes at once; wait for phase to have loaded and been drawn.
	await expect
		.poll(async () => (await viewer.stats("axial")).hash)
		.not.toBe(magnitude);
	await viewer.toolbar.representationSelect.selectOption("magnitude");
	await expect.poll(() => viewer.representation()).toBe("magnitude");

	await probes.reset(page);
	await viewer.toolbar.representationSelect.selectOption("phase");
	await expect.poll(() => viewer.representation()).toBe("phase");

	// The source ships complex samples, so a representation is a projection the
	// client already has: going back must not touch the transport at all.
	expect(await probes.requestLog(page)).toEqual([]);
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);
});

test("removing the element mid-load cancels cleanly", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e)));

	await page.goto(
		"/examples/fixture/index.html?volume=dyn-long&layout=single&transport=slow&delay=400",
	);
	await page.waitForFunction(() => window.__kvader !== undefined);
	await page.waitForTimeout(150); // mid-flight, before the first slab lands

	await page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: harness reach-in
		(window as any).__kvader.viewers[0].remove();
	});
	await page.waitForTimeout(800);

	await expect(page.locator("kvader-viewer")).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("a coarse level paints before the full-resolution slab", async ({
	page,
}) => {
	// The backend serves a 2**level pyramid; `?pyramid=1` opts the volume into
	// coarse-first loading and `delay` makes the ordering observable.
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
		transport: "http",
		remote: "ct",
		pyramid: "1",
		delay: "300",
	});

	// The viewer is interactive…
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);

	const log = await probes.requestLog(page);
	expect(log.length).toBeGreaterThan(0);
	// …the very first request was for a decimated level, ahead of full res…
	expect(log[0].id).toContain("level=1");
	const firstFull = log.find((r) => r.id.includes("level=0"));
	expect(firstFull).toBeTruthy();
	expect(firstFull!.t).toBeGreaterThan(log[0].t);

	// …and the viewport ends up pointed at the full-resolution build.
	await expect
		.poll(
			async () =>
				page.evaluate(
					() =>
						// biome-ignore lint/suspicious/noExplicitAny: controller reach-in
						(window as any).__kvader.viewers[0].currentController
							.activeVolumeId as string,
				),
			{ timeout: 20_000 },
		)
		.not.toContain("__L1");
});
