import { expect, test } from "@playwright/test";
import { probes } from "../support/probes";
import { installPageHelpers, ViewerHandle } from "../support/viewer";

/**
 * Motion. The existing `recording.spec.ts` covers the four original
 * export paths against the example pages; this adds the rate, loop,
 * track-selection and texture-cost assertions against the fixture page.
 */
test.describe.configure({ mode: "serial" });

const timeIndex = (viewer: ViewerHandle) =>
	viewer.selection().then((s) => s.time ?? -1);

test("play advances time at roughly the configured rate", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn-long",
		layout: "single",
	});
	const fps = viewer.root.locator('input[aria-label="Frames per second"]');
	await fps.fill("10");
	await fps.dispatchEvent("change");

	await viewer.toolbar.playButton.click();
	const started = Date.now();
	await expect.poll(() => timeIndex(viewer)).toBeGreaterThan(8);
	const elapsed = (Date.now() - started) / 1000;
	await viewer.toolbar.playButton.click();

	const advanced = await timeIndex(viewer);
	const measured = advanced / elapsed;
	// ±40 %: the harness's own polling is part of the measurement, and a floor
	// this loose still catches "ignores fps entirely".
	expect(measured).toBeGreaterThan(6);
	expect(measured).toBeLessThan(14);
});

test("loop: wrap returns to zero, pingpong reverses", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		layout: "single",
	});
	const loop = viewer.root.locator('select[aria-label="Loop mode"]');
	const fps = viewer.root.locator('input[aria-label="Frames per second"]');
	await fps.fill("30");
	await fps.dispatchEvent("change");

	/**
	 * Sample the index in the page itself. Polling from Node at 30 fps misses
	 * the very frames the loop mode is about — the wrap and the turn.
	 */
	const trace = (ms: number) =>
		page.evaluate(async (duration) => {
			const seen: number[] = [];
			const stop = performance.now() + duration;
			await new Promise<void>((resolve) => {
				const tick = () => {
					// biome-ignore lint/suspicious/noExplicitAny: harness reach-in
					const v = (window as any).__kvader.viewers[0];
					const t = v.currentController?.selection?.time ?? -1;
					if (seen[seen.length - 1] !== t) seen.push(t);
					if (performance.now() >= stop) resolve();
					else requestAnimationFrame(tick);
				};
				requestAnimationFrame(tick);
			});
			return seen;
		}, ms);

	await loop.selectOption("wrap");
	await viewer.toolbar.playButton.click();
	const wrapped = await trace(1500);
	await viewer.toolbar.playButton.click();
	// `dyn` is 8 frames: wrap runs up to 7 and starts again at 0.
	expect(Math.max(...wrapped)).toBe(7);
	expect(wrapped).toContain(0);
	const afterSeven = wrapped.indexOf(7);
	expect(wrapped[afterSeven + 1]).toBe(0);

	await loop.selectOption("pingpong");
	const frame = viewer.toolbar.role("frame");
	await frame.fill("7");
	await frame.dispatchEvent("input");
	await expect.poll(() => timeIndex(viewer)).toBe(7);
	await viewer.toolbar.playButton.click();
	const bounced = await trace(1200);
	await viewer.toolbar.playButton.click();
	// Reversing means it turns around at the ends rather than jumping across
	// them: somewhere in the trace the index goes down, and it never steps
	// straight from the last frame to the first.
	expect(bounced.some((v, i) => i > 0 && v < bounced[i - 1])).toBe(true);
	for (let i = 1; i < bounced.length; i++)
		expect(bounced[i - 1] === 7 && bounced[i] === 0).toBe(false);
});

test("the track selector animates only what it names", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		compare: "dyn",
		layout: "mpr+3d",
	});
	await viewer.toolbar.openPopover("export-menu");
	const track = viewer.root.locator('select[aria-label="Animation track"]');
	const kinds = await track
		.locator("option")
		.evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));

	// A 4D volume in a layout with a 3D cell and comparison on offers all four.
	expect(kinds.sort()).toEqual(["axis", "orbit", "slice", "split"]);

	const timeBefore = await timeIndex(viewer);
	const dividerBefore = await viewer.dividerPercent();
	await track.selectOption("split");
	// Selecting a track changes nothing on its own — it arms the export.
	expect(await timeIndex(viewer)).toBe(timeBefore);
	expect(await viewer.dividerPercent()).toBe(dividerBefore);
});

test("advancing time keeps one volume and uploads per frame, not per frame²", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		layout: "single",
	});
	const volumeCount = () =>
		page.evaluate(() => {
			// biome-ignore lint/suspicious/noExplicitAny: cornerstone cache reach-in
			const cs = (window as any).__cornerstone;
			return cs.cache.getVolumes().length as number;
		});

	const volumesBefore = await volumeCount();
	await probes.reset(page);

	const frame = viewer.toolbar.role("frame");
	const uploadsAfter: number[] = [];
	for (const index of [1, 2, 3, 4]) {
		await frame.fill(String(index));
		await frame.dispatchEvent("input");
		await expect.poll(() => timeIndex(viewer)).toBe(index);
		// The index changes before the frame is drawn: wait for its uploads to
		// start, then for the count to hold still, before charging them to it.
		const before = uploadsAfter.at(-1) ?? 0;
		let last = before;
		await expect
			.poll(
				async () => {
					const now = await probes.textureUploads(page);
					const settled = now > before && now === last;
					last = now;
					return settled;
				},
				{ intervals: [150] },
			)
			.toBe(true);
		uploadsAfter.push(last);
	}

	// One dynamic volume, not one per timepoint.
	expect(await volumeCount()).toBe(volumesBefore);

	// Uploads grow at a roughly constant rate per frame rather than compounding.
	const steps = uploadsAfter.map((n, i) =>
		i === 0 ? n : n - uploadsAfter[i - 1],
	);
	const first = steps[1];
	for (const step of steps.slice(1))
		expect(step).toBeLessThanOrEqual(first * 2);
});

test("an orbit export uploads no textures and restores the camera", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "mpr+3d",
	});
	await viewer.toolbar.openPopover("export-menu");
	await viewer.root
		.locator('select[aria-label="Animation track"]')
		.selectOption("orbit");

	const before = (await viewer.camera("3d")) as { position: number[] };
	await probes.reset(page);

	const download = page.waitForEvent("download", { timeout: 60_000 });
	await viewer.toolbar.clickRecord();
	await download;

	// An orbit is camera
	// work only — no slice ever changes, so nothing is re-uploaded.
	expect(await probes.textureUploads(page)).toBe(0);

	const after = (await viewer.camera("3d")) as { position: number[] };
	for (let i = 0; i < 3; i++)
		expect(Math.abs(after.position[i] - before.position[i])).toBeLessThan(1e-6);
});

test("an APNG export writes a real animation and restores the selection", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		layout: "single",
	});
	const frame = viewer.toolbar.role("frame");
	await frame.fill("3");
	await frame.dispatchEvent("input");
	await expect.poll(() => timeIndex(viewer)).toBe(3);

	await viewer.toolbar.openPopover("export-menu");
	const download = page.waitForEvent("download", { timeout: 90_000 });
	await viewer.toolbar.clickRecord();
	const file = await download;

	const path = await file.path();
	const { readFile } = await import("node:fs/promises");
	const bytes = await readFile(path);
	// PNG signature, then an `acTL` chunk: that is what makes it *animated*.
	expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
	const acTL = bytes.indexOf(Buffer.from("acTL"));
	expect(acTL).toBeGreaterThan(0);
	// Frame count sits in the four bytes after the chunk name.
	expect(bytes.readUInt32BE(acTL + 4)).toBe(8); // `dyn` has 8 timepoints

	// The export sweeps the axis and puts the user back where they were.
	await expect.poll(() => timeIndex(viewer)).toBe(3);
});

test("a WebM export produces a non-empty video", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		layout: "single",
	});
	await viewer.toolbar.openPopover("export-menu");
	await viewer.root
		.locator('select[aria-label="Export format"]')
		.selectOption("webm");

	const download = page.waitForEvent("download", { timeout: 90_000 });
	await viewer.toolbar.clickRecord();
	const file = await download;
	expect(file.suggestedFilename()).toMatch(/\.webm$/);

	const { stat } = await import("node:fs/promises");
	const size = (await stat(await file.path())).size;
	expect(size).toBeGreaterThan(1024);
});

test("playback under comparison moves both sides per the time policy", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "dyn",
		compare: "dyn",
		layout: "single",
	});
	// `time` defaults to `offset`, so the two sides move together.
	const frame = viewer.toolbar.role("frame");
	await frame.fill("4");
	await frame.dispatchEvent("input");
	await expect.poll(() => timeIndex(viewer)).toBe(4);
	await expect
		.poll(async () => (await viewer.comparisonSelection()).time)
		.toBe(4);
});

test("a stalled source makes playback wait rather than skip frames", async ({
	page,
}) => {
	await installPageHelpers(page);
	await page.goto(
		"/examples/fixture/index.html?volume=dyn-long&layout=single&transport=slow&delay=15&gate=3",
	);
	await page.waitForFunction(() => window.__kvader !== undefined);
	const viewer = new ViewerHandle(page);
	// Deliberately not `viewer.ready()`: the gate holds frames 4+ so the source
	// never finishes loading the volume. Wait for the first frame to paint, then
	// drive playback into the gate while the rest is still unavailable.
	// The timeout is well below the gate's own 20 s fallback: the first frame
	// must not have to wait for the held ones.
	await expect
		.poll(async () => (await viewer.stats("axial")).variance, {
			timeout: 10_000,
		})
		.toBeGreaterThan(1);

	const fps = viewer.root.locator('input[aria-label="Frames per second"]');
	await fps.fill("20");
	await fps.dispatchEvent("change");

	// Frames 0–3 are available; everything past frame 3 is held by the source
	// until we release it. Arm playback into the gate and watch from the page.
	const stalled = await page.evaluate(
		(ms) =>
			new Promise<{ frames: number[]; buffered: boolean }>((resolve) => {
				// biome-ignore lint/suspicious/noExplicitAny: harness reach-in
				const v = (window as any).__kvader.viewers[0];
				const tb = v.shadowRoot.querySelector("volume-toolbar");
				tb.dispatchEvent(
					new CustomEvent("kvader-playback-toggle", {
						detail: true,
						bubbles: true,
						composed: true,
					}),
				);
				const seen: number[] = [];
				let buffered = false;
				const stop = performance.now() + ms;
				const tick = () => {
					const t = v.currentController?.selection?.time ?? -1;
					if (seen[seen.length - 1] !== t) seen.push(t);
					if (tb.shadowRoot?.querySelector('[data-role="buffering"]'))
						buffered = true;
					if (performance.now() >= stop) resolve({ frames: seen, buffered });
					else requestAnimationFrame(tick);
				};
				requestAnimationFrame(tick);
			}),
		3000,
	);

	// Playback ran into the wall: the buffering indicator showed, the index
	// climbed one frame at a time and then held — it never jumped past frame 3
	// to a loaded-later position.
	expect(stalled.buffered).toBe(true);
	expect(stalled.frames.length).toBeGreaterThan(2);
	expect(Math.max(...stalled.frames)).toBeLessThanOrEqual(4);
	for (let i = 1; i < stalled.frames.length; i++)
		expect(stalled.frames[i] - stalled.frames[i - 1]).toBe(1);

	// Release the gate: the held frames arrive and playback resumes past 3.
	await page.evaluate(() => {
		// biome-ignore lint/suspicious/noExplicitAny: fixture reach-in
		(window as any).__releaseGate();
	});
	await expect
		.poll(async () => (await viewer.selection()).time, { timeout: 15_000 })
		.toBeGreaterThan(6);
});

test("an exported frame carries the burn-in overlay", async ({ page }) => {
	await ViewerHandle.open(page, {
		volume: "dyn",
		layout: "single",
		burnin: "1",
	});

	// Sample the bottom-left region where the burn-in plate sits, plus a mirror
	// region on the bottom-right that must stay untouched.
	const sample = (overlay?: string) =>
		page.evaluate((ov) => {
			// biome-ignore lint/suspicious/noExplicitAny: harness reach-in
			const v = (window as any).__kvader.viewers[0];
			const f = ov ? v.getComposedFrame({ overlay: ov }) : v.getComposedFrame();
			const { width, height, data } = f as {
				width: number;
				height: number;
				data: Uint8Array;
			};
			const bright = (x0: number, x1: number) => {
				let n = 0;
				for (let y = Math.floor(height * 0.8); y < height - 2; y++)
					for (let x = x0; x < x1; x++) {
						const p = (y * width + x) * 4;
						if (data[p] > 180 && data[p + 1] > 180 && data[p + 2] > 180) n++;
					}
				return n;
			};
			return {
				left: bright(2, Math.floor(width * 0.35)),
				right: bright(Math.floor(width * 0.65), width - 2),
			};
		}, overlay);

	// The configured burn-in stamps text bottom-left.
	const withBurn = await sample();
	expect(withBurn.left).toBeGreaterThan(40);

	// An explicit overlay string is honoured too, and a longer one paints more.
	const explicit = await sample("frame 12 / 12  ·  phase");
	expect(explicit.left).toBeGreaterThan(withBurn.left / 2);

	// The opposite corner never carries text.
	expect(withBurn.right).toBe(0);
});
