import { expect, test } from "../support/test";
import { ViewerHandle } from "../support/viewer";

/**
 * One canonical frame per phase, `@gpu` so it runs nightly on the
 * chromium-gpu project only. Snapshots are GPU-dependent and per project;
 * update them deliberately (`--update-snapshots`), never to make a red run go
 * green.
 */
test.describe.configure({ mode: "serial" });

const cases: {
	name: string;
	query: Record<string, string>;
	cell?: "axial" | "3d";
	setup?: (viewer: ViewerHandle) => Promise<void>;
}[] = [
	{ name: "ct-axial", query: { volume: "ct", layout: "single" } },
	{ name: "ct-mpr3d", query: { volume: "ct", layout: "mpr+3d" } },
	{
		name: "cplx-magnitude",
		query: { volume: "cplx", layout: "single" },
	},
	{
		name: "cplx-phase",
		query: { volume: "cplx", layout: "single" },
		setup: async (viewer) => {
			await viewer.toolbar.representationSelect.selectOption("phase");
			await expect.poll(() => viewer.representation()).toBe("phase");
		},
	},
	{
		name: "phase-ramp",
		query: { volume: "phase-ramp", layout: "single" },
		setup: async (viewer) => {
			await viewer.toolbar.representationSelect.selectOption("phase");
			await expect.poll(() => viewer.representation()).toBe("phase");
		},
	},
	{
		name: "compare-50",
		query: { volume: "dyn", compare: "dyn", layout: "single" },
	},
	{
		name: "three-d-default",
		query: { volume: "ct", layout: "mpr+3d" },
		cell: "3d",
	},
];

for (const c of cases) {
	test(`@gpu ${c.name} matches its snapshot`, async ({ page }) => {
		const viewer = await ViewerHandle.open(page, c.query);
		await c.setup?.(viewer);
		await expect
			.poll(async () => (await viewer.stats(c.cell ?? "axial")).variance, {
				timeout: 30_000,
			})
			.toBeGreaterThan(1);

		await expect(viewer.canvas(c.cell ?? "axial")).toHaveScreenshot(
			`${c.name}.png`,
			{ maxDiffPixelRatio: 0.002 },
		);
	});
}

for (const scheme of ["light", "dark"] as const) {
	test(`@gpu the toolbar matches its snapshot (${scheme})`, async ({
		page,
	}) => {
		const viewer = await ViewerHandle.open(page, {
			volume: "dyn",
			compare: "dyn",
			layout: "single",
			toolbar: JSON.stringify({
				theme: scheme === "dark" ? "graphite" : "light",
			}),
		});
		await expect(viewer.toolbar.bar).toHaveScreenshot(`toolbar-${scheme}.png`, {
			maxDiffPixelRatio: 0.002,
		});
	});
}
