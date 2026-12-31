import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Overlapping loads: whatever was asked for last is what ends up on screen,
 * however long the earlier request takes.
 */
test("the latest setSource wins over a slower earlier one", async ({
	page,
}) => {
	await ViewerHandle.open(page, { volume: "ct", layout: "single" });

	const result = await page.evaluate(async () => {
		const el = window.__volview!.viewers[0];
		const source = (upper: number, delay: number) => ({
			kind: "inline" as const,
			deliversComplex: false,
			getMeta: async () => {
				await new Promise((r) => setTimeout(r, delay));
				return {
					dims: [16, 16, 8] as [number, number, number],
					spacing: [1, 1, 1] as [number, number, number],
					extra: [],
					dtype: "uint16" as const,
					valueRanges: { magnitude: { lower: 0, upper } },
				};
			},
			getSlab: async () => new Uint16Array(16 * 16 * 8).fill(upper),
		});
		await Promise.all([
			el.setSource(source(111, 400)),
			el.setSource(source(222, 10)),
		]);
		// biome-ignore lint/suspicious/noExplicitAny: cornerstone cache reach-in
		const cs = (window as any).__cornerstone;
		return {
			shown: el.currentController?.meta.valueRanges.magnitude?.upper,
			volumes: cs.cache.getVolumes().length as number,
		};
	});

	// The superseded load leaves nothing behind in the cache either.
	expect(result).toEqual({ shown: 222, volumes: 1 });
});

test("a slow representation does not replace a newer choice", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx",
		layout: "single",
		transport: "slow",
		delay: "300",
	});
	const magnitude = (await viewer.stats("axial")).hash;

	// Phase has to load; magnitude is already there and finishes first.
	await viewer.toolbar.representationSelect.selectOption("phase");
	await viewer.toolbar.representationSelect.selectOption("magnitude");
	await page.waitForTimeout(1200);

	expect(await viewer.representation()).toBe("magnitude");
	expect((await viewer.stats("axial")).hash).toBe(magnitude);
});
