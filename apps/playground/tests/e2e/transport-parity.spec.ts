import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Spec §6 — nothing above the `VolumeSource` interface knows which transport is
 * in use. The same assertions run three times: inline data, a kernel comm, and
 * the HTTP backend. If one transport needs a special case anywhere above the
 * source, one of these three fails.
 */
test.describe.configure({ mode: "serial" });

interface Transport {
	name: string;
	/** Query for the 4D, real-valued case (`mese`/`cplx-nd` server side). */
	dynamic: Record<string, string>;
	/** Query for a plain 3D volume. */
	plain: Record<string, string>;
	/** The extra axis the dynamic case carries. */
	axis: string;
	axisMax: number;
}

const TRANSPORTS: Transport[] = [
	{
		name: "inline",
		plain: { volume: "ct" },
		dynamic: { volume: "cplx-nd" },
		axis: "echo",
		axisMax: 5,
	},
	{
		name: "kernel",
		plain: { volume: "ct", transport: "kernel" },
		dynamic: { volume: "cplx-nd", transport: "kernel" },
		axis: "echo",
		axisMax: 5,
	},
	{
		name: "http",
		plain: { volume: "ct", transport: "http", remote: "ct" },
		dynamic: { volume: "cplx-nd", transport: "http", remote: "mese" },
		axis: "echo",
		axisMax: 5,
	},
];

for (const transport of TRANSPORTS) {
	test.describe(transport.name, () => {
		test("renders a plain volume in three planes", async ({ page }) => {
			const viewer = await ViewerHandle.open(page, {
				...transport.plain,
				layout: "mpr",
			});
			const [axial, coronal] = await Promise.all([
				viewer.stats("axial"),
				viewer.stats("coronal"),
			]);
			expect(axial.variance).toBeGreaterThan(1);
			expect(coronal.variance).toBeGreaterThan(1);
			expect(axial.hash).not.toBe(coronal.hash);
		});

		test("scrolls slices and windows the image", async ({ page }) => {
			const viewer = await ViewerHandle.open(page, {
				...transport.plain,
				layout: "single",
			});
			const box = (await viewer.canvas("axial").boundingBox())!;
			const cx = box.x + box.width / 2;
			const cy = box.y + box.height / 2;

			await viewer.toolbar.selectTool("scroll");
			const before = await viewer.stats("axial");
			await page.mouse.move(cx, cy);
			await page.mouse.down();
			await page.mouse.move(cx, cy - 100, { steps: 8 });
			await page.mouse.up();
			await expect
				.poll(async () => (await viewer.stats("axial")).hash)
				.not.toBe(before.hash);

			await viewer.toolbar.selectTool("wwwc");
			const beforeVoi = await viewer.voi();
			await page.mouse.move(cx, cy);
			await page.mouse.down();
			await page.mouse.move(cx + 100, cy, { steps: 8 });
			await page.mouse.up();
			await expect
				.poll(async () => {
					const voi = await viewer.voi();
					return voi!.upper - voi!.lower;
				})
				.not.toBe(beforeVoi!.upper - beforeVoi!.lower);
		});

		test("switches an extra axis", async ({ page }) => {
			const viewer = await ViewerHandle.open(page, {
				...transport.dynamic,
				layout: "single",
			});
			const before = await viewer.stats("axial");
			const input = viewer.toolbar.axisInput(transport.axis);
			await input.fill(String(transport.axisMax));
			await input.dispatchEvent("change");
			await expect
				.poll(async () => (await viewer.selection())[transport.axis])
				.toBe(transport.axisMax);
			await expect
				.poll(async () => (await viewer.stats("axial")).hash)
				.not.toBe(before.hash);
		});

		test("compares against a second volume", async ({ page }) => {
			const viewer = await ViewerHandle.open(page, {
				...transport.plain,
				compare: "ct",
				layout: "single",
			});
			await expect(viewer.root.locator('[data-side="b"] canvas')).toHaveCount(
				1,
			);
			expect((await viewer.stats("axial", "b")).variance).toBeGreaterThan(1);
		});
	});
}
