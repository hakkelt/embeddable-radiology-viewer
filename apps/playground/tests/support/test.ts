import { test as base } from "@playwright/test";
import { COVERAGE, report } from "./coverage";

export { expect } from "@playwright/test";

/** Playwright's `test`, collecting coverage when `COVERAGE` is set. */
export const test = base.extend({
	page: async ({ page }, use) => {
		if (!COVERAGE) return use(page);
		await page.coverage.startJSCoverage({ resetOnNavigation: false });
		await use(page);
		await report().add(await page.coverage.stopJSCoverage());
	},
});
