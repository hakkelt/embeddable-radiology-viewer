import { expect, test } from "@playwright/test";

declare global {
	interface Window {
		// biome-ignore lint/suspicious/noExplicitAny: framework example harness
		__fw: any;
	}
}

/**
 * Spec §11, phase 4 — the framework wrappers in a real app. Each target has a
 * minimal Vite-served page under `apps/playground/examples/framework-<name>/`
 * that mounts the adapter and exposes `window.__fw`.
 *
 * §15.5 (wrapper types match the manifest) is a build-time check and lives in
 * the packages' own typecheck, not here.
 */
test.describe.configure({ mode: "serial" });

const rendered = (page: import("@playwright/test").Page, index = 0) =>
	page.evaluate((i) => {
		const el = document.querySelectorAll("#root volume-viewer")[
			i
		] as HTMLElement | null;
		const canvas = el?.shadowRoot?.querySelector(
			"canvas",
		) as HTMLCanvasElement | null;
		if (!canvas?.width) return -1;
		const ctx = canvas.getContext("2d");
		if (!ctx) return -1;
		const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
		let sum = 0;
		let sq = 0;
		let n = 0;
		for (let p = 0; p < d.length; p += 4) {
			sum += d[p];
			sq += d[p] * d[p];
			n++;
		}
		const mean = sum / n;
		return sq / n - mean * mean;
	}, index);

test("React 19: object props set as properties, no StrictMode leak", async ({
	page,
}) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto("/examples/framework-react/index.html");
	await page.waitForFunction(() => window.__fw !== undefined);

	// The element upgraded and painted from the `source` prop…
	await expect.poll(() => rendered(page)).toBeGreaterThan(1);
	// …which was set as a property, not stamped on as an attribute.
	expect(
		await page.evaluate(() => window.__fw.element()?.hasAttribute("source")),
	).toBe(false);

	// A reactive prop swap re-runs `setSource`.
	await page.evaluate(() => window.__fw.setSource("cplx"));
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					// biome-ignore lint/suspicious/noExplicitAny: element reach-in
					(window.__fw.element() as any)?.currentController?.meta?.dtype,
			),
		)
		.toBe("complex64");

	// StrictMode mounts every effect twice; a leaked RenderingEngine would show
	// as a count above one. Unmount + remount and it still holds at one.
	expect(await page.evaluate(() => window.__fw.engineCount())).toBe(1);
	await page.evaluate(() => window.__fw.unmount());
	await page.evaluate(() => window.__fw.remount());
	await expect.poll(() => rendered(page)).toBeGreaterThan(1);
	expect(await page.evaluate(() => window.__fw.engineCount())).toBe(1);

	expect(errors).toEqual([]);
});

test("Vue: isCustomElement compilation and reactive updates", async ({
	page,
}) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	const warnings: string[] = [];
	page.on("console", (m) => {
		if (m.type() === "warning") warnings.push(m.text());
	});

	await page.goto("/examples/framework-vue/index.html");
	await page.waitForFunction(() => window.__fw !== undefined);

	// Two `<volume-viewer>`: one templated raw (needs `compilerOptions.
	// isCustomElement`), one via the adapter component. Both paint.
	await expect.poll(() => rendered(page, 0)).toBeGreaterThan(1);
	await expect.poll(() => rendered(page, 1)).toBeGreaterThan(1);
	// A raw custom element that Vue tried to resolve as a component would warn.
	expect(
		warnings.filter((w) => /failed to resolve component/i.test(w)),
	).toEqual([]);

	// The reactive `source` ref drives the adapter.
	await page.evaluate(() => window.__fw.setSource("dyn"));
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					// biome-ignore lint/suspicious/noExplicitAny: element reach-in
					(window.__fw.element() as any)?.currentController?.isDynamic,
			),
		)
		.toBe(true);

	expect(errors).toEqual([]);
});

test.fixme("Angular: property binding, events and change detection", async () => {
	// `@volview/angular` ships the standalone component, but Angular 19's
	// compiler-cli hard-refuses TypeScript >= 5.9 (the repo is on 5.9.3), so the
	// Vite Angular plugin cannot build an example app here. Needs either an
	// Angular that supports TS 5.9 or a pinned older TS for the playground.
});

test.fixme("SSR: each app renders on the server and hydrates client-only", async () => {
	// The adapters (`@volview/{react,vue,angular}`) run `import "@volview/ui"` at
	// module load, which calls `customElements.define` — that throws under Node.
	// SSR-safety needs the element registration deferred to first mount.
});
