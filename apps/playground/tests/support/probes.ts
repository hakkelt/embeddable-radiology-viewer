import type { Page } from "@playwright/test";

/**
 * Thin readers over `window.__volview!.probes` (§1.3). A spec asserting on
 * uploads, cache size or request order goes through here so the day the probe
 * implementation changes, one file moves.
 */
export const probes = {
	textureUploads: (page: Page) =>
		page.evaluate(() => window.__volview!.probes.textureUploads()),
	cacheBytes: (page: Page) =>
		page.evaluate(() => window.__volview!.probes.cacheBytes()),
	requestLog: (page: Page) =>
		page.evaluate(() => window.__volview!.probes.requestLog()),
	frameCount: (page: Page) =>
		page.evaluate(() => window.__volview!.probes.frameCount()),
	reset: (page: Page) => page.evaluate(() => window.__volview!.probes.reset()),
};

/** rAF ticks the page managed during `ms` of wall clock, via the harness counter. */
export async function frameCountDuring(
	page: Page,
	ms: number,
): Promise<number> {
	const before = await probes.frameCount(page);
	await page.waitForTimeout(ms);
	return (await probes.frameCount(page)) - before;
}
