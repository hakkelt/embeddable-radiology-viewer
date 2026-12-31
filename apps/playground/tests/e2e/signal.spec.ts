import { rowPixels } from "../support/canvas";
import { frameCountDuring } from "../support/probes";
import { expect, test } from "../support/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Complex is a dtype, not an axis; projecting it has a cost. The
 * named failure this guards against is "every representation switch lands on a
 * blank image", so the assertions are on the *pixels* after each switch, not
 * on the menu state.
 */
test.describe.configure({ mode: "serial" });

const REPRESENTATIONS = [
	"magnitude",
	"phase",
	"real",
	"imaginary",
	"logMagnitude",
] as const;

test("a complex volume gets the signal group, defaulting to magnitude", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx" });
	await expect(viewer.toolbar.group("signal")).toHaveCount(1);
	expect(await viewer.representation()).toBe("magnitude");
});

test("a real volume gets no signal group", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await expect(viewer.toolbar.group("signal")).toHaveCount(0);
});

test("every representation switch renders, and none throws", async ({
	page,
}) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	const viewer = await ViewerHandle.open(page, { volume: "cplx" });

	const seen = new Map<string, string>();
	for (const repr of REPRESENTATIONS) {
		const previous = [...seen.values()].at(-1);
		await viewer.toolbar.representationSelect.selectOption(repr);
		await expect.poll(() => viewer.representation()).toBe(repr);
		// The name changes before the picture does.
		await expect
			.poll(async () => (await viewer.stats("axial")).hash)
			.not.toBe(previous);
		await expect
			.poll(async () => (await viewer.stats("axial")).variance)
			.toBeGreaterThan(1);
		seen.set(repr, (await viewer.stats("axial")).hash);
	}

	// Each representation is a different picture of the same data.
	expect(new Set(seen.values()).size).toBe(REPRESENTATIONS.length);
	expect(errors).toEqual([]);
});

test("switching to phase re-windows onto the phase range", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "cplx" });
	await viewer.toolbar.representationSelect.selectOption("phase");
	await expect.poll(() => viewer.representation()).toBe("phase");

	const voi = await viewer.voi();
	expect(voi).not.toBeNull();
	expect(voi!.lower).toBeGreaterThanOrEqual(-Math.PI - 1e-6);
	expect(voi!.upper).toBeLessThanOrEqual(Math.PI + 1e-6);
	// The whole point of reading the new range: the image is not blank.
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);
});

test("the phase colormap has no seam at the wrap point", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "phase-ramp" });
	await viewer.toolbar.representationSelect.selectOption("phase");
	await expect.poll(() => viewer.representation()).toBe("phase");
	await expect
		.poll(async () => (await viewer.stats("axial")).variance)
		.toBeGreaterThan(1);

	// phase-ramp sweeps −π→π across x, so a horizontal line through the middle
	// of the image is the colormap itself. A cyclic map walks it smoothly and
	// returns near its starting colour; a linear map ends far from where it
	// began, and a broken one jumps mid-row.
	const stats = await viewer.stats("axial");
	const row = await rowPixels(
		viewer.canvas("axial"),
		Math.floor(stats.height / 2),
	);
	const lit = row.filter((p) => p[0] + p[1] + p[2] > 12);
	expect(lit.length).toBeGreaterThan(32);

	const distance = (a: number[], b: number[]) =>
		Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
	let biggestStep = 0;
	// The outermost pixels may be blended with the black around the image.
	for (let i = 2; i < lit.length - 1; i++)
		biggestStep = Math.max(biggestStep, distance(lit[i - 1], lit[i]));
	expect(biggestStep).toBeLessThan(160);
	// Both ends are the same light colour; the middle, phase 0, is dark.
	expect(distance(lit[1], lit[lit.length - 2])).toBeLessThan(40);
	const sum = (p: number[]) => p[0] + p[1] + p[2];
	expect(sum(lit[1])).toBeGreaterThan(550);
	expect(sum(lit[lit.length >> 1])).toBeLessThan(200);

	// And back to grey for everything that is not a phase.
	await viewer.toolbar.representationSelect.selectOption("real");
	await expect
		.poll(async () => {
			const grey = await rowPixels(
				viewer.canvas("axial"),
				Math.floor(stats.height / 2),
			);
			return Math.max(...grey.map((p) => Math.max(...p) - Math.min(...p)));
		})
		.toBeLessThan(4);
});

test("projection keeps the main thread alive", async ({ page }) => {
	// Risk 4's mitigation, asserted: a switch on a 96×96×48 complex volume must
	// not freeze the page while it projects.
	const viewer = await ViewerHandle.open(page, { volume: "cplx" });
	const switching =
		viewer.toolbar.representationSelect.selectOption("logMagnitude");
	const frames = await frameCountDuring(page, 500);
	await switching;
	expect(frames).toBeGreaterThanOrEqual(20);
});
