import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { ViewportType } from "@volview/core";
import { type CanvasStats, canvasStats, isRendered } from "./canvas";
import { ToolbarHandle } from "./toolbar";

/** A cell is addressed by the viewport type it holds — core's own vocabulary. */
export type CellName = ViewportType;
export type Side = "a" | "b";

/**
 * The single page object of the suite. Specs address `window.__volview!` and
 * the documented `data-*` attributes through this handle and nothing else —
 * reaching into element privates ad hoc is what the harness replaced.
 *
 * Playwright's CSS engine pierces open shadow roots, so `[data-cell="axial"]
 * canvas` resolves through `<volume-viewer>` → `<volume-toolbar>` with no
 * `>>>` syntax.
 */
export class ViewerHandle {
	readonly toolbar: ToolbarHandle;

	constructor(
		readonly page: Page,
		/** 0 for the first `<volume-viewer>` on the page, 1 for the second. */
		readonly index = 0,
	) {
		this.toolbar = new ToolbarHandle(this.root);
	}

	/** Open the fixture page with a query and wait for first paint. */
	static async open(
		page: Page,
		query: Record<string, string> = {},
	): Promise<ViewerHandle> {
		await installPageHelpers(page);
		const search = new URLSearchParams(query).toString();
		await page.goto(
			`/examples/fixture/index.html${search ? `?${search}` : ""}`,
		);
		const viewer = new ViewerHandle(page);
		await viewer.ready();
		return viewer;
	}

	get root(): Locator {
		return this.page.locator("volume-viewer").nth(this.index);
	}

	/** Resolves after first paint; throws with the page's own error if it failed. */
	async ready(timeout = 60_000): Promise<void> {
		const failed = await this.readyError(timeout);
		if (failed) throw new Error(`page reported: ${failed}`);
		await expect.poll(() => isRendered(this.canvas()), { timeout }).toBe(true);
	}

	/**
	 * Wait for the page's load promise and report how it settled: `null` on
	 * success, the error text otherwise. For specs asserting that a failure is
	 * *visible* rather than a blank canvas — {@link ready} throws on it instead.
	 */
	async readyError(timeout = 60_000): Promise<string | null> {
		await this.page.waitForFunction(
			() => window.__volview !== undefined,
			null,
			{ timeout },
		);
		return this.page.evaluate(async (): Promise<string | null> => {
			try {
				await window.__volview!.ready;
				return null;
			} catch (err) {
				return String(err);
			}
		});
	}

	cell(name: CellName = "axial"): Locator {
		return this.root.locator(`[data-cell="${name}"]`);
	}

	canvas(name: CellName = "axial", side: Side = "a"): Locator {
		return this.cell(name).locator(`[data-side="${side}"] canvas`).first();
	}

	stats(name: CellName = "axial", side: Side = "a"): Promise<CanvasStats> {
		return canvasStats(this.canvas(name, side));
	}

	/** Painted viewport canvases across every cell of this viewer. */
	canvasCount(): Promise<number> {
		return this.root.locator("[data-cell] canvas").count();
	}

	cellCount(): Promise<number> {
		return this.root.locator("[data-cell]").count();
	}

	// ─── State read-back, always via the harness's viewer list ────────────────

	selection(): Promise<Record<string, number>> {
		return this.page.evaluate(
			(i) => viewerIn(i).currentController?.selection ?? {},
			this.index,
		);
	}

	comparisonSelection(): Promise<Record<string, number>> {
		return this.page.evaluate(
			(i) => viewerIn(i).currentComparisonController?.selection ?? {},
			this.index,
		);
	}

	representation(): Promise<string | null> {
		return this.page.evaluate(
			(i) => viewerIn(i).currentController?.representation ?? null,
			this.index,
		);
	}

	voi(): Promise<{ lower: number; upper: number } | null> {
		return this.page.evaluate(
			(i) => viewerIn(i).block?.getPrimaryVoi?.() ?? null,
			this.index,
		);
	}

	/** Current slice index of the first orthographic viewport. */
	sliceIndex(): Promise<number> {
		return this.page.evaluate(
			(i) => viewerIn(i).block?.getSliceIndex?.() ?? -1,
			this.index,
		);
	}

	/** Divider position of one cell — the divider is independent per viewport. */
	dividerPercent(cell: CellName = "axial"): Promise<number> {
		return this.page.evaluate(
			([i, name]) => {
				const block = viewerIn(i as number).block;
				const match = cellIn(i as number, name as string);
				if (!match) return -1;
				return block.getDividerPosition?.(match.cellId) ?? -1;
			},
			[this.index, cell] as const,
		);
	}

	camera(
		cell: CellName = "axial",
		side: Side = "a",
	): Promise<Record<string, unknown> | null> {
		return this.viewportProp(cell, side, "camera") as Promise<Record<
			string,
			unknown
		> | null>;
	}

	/** VOI of one side of a cell, read from the viewport rather than the model. */
	voiOf(
		cell: CellName = "axial",
		side: Side = "a",
	): Promise<{ lower: number; upper: number } | null> {
		return this.viewportProp(cell, side, "voi") as Promise<{
			lower: number;
			upper: number;
		} | null>;
	}

	/** One property off one cell's cornerstone viewport, primary or comparison side. */
	private viewportProp(
		cell: CellName,
		side: Side,
		prop: "camera" | "voi",
	): Promise<unknown> {
		return this.page.evaluate(
			([i, name, which, want]) => {
				const match = cellIn(i as number, name as string);
				if (!match) return null;
				const block = viewerIn(i as number).block;
				const viewportId =
					which === "b" ? match.comparisonViewportId : match.primaryViewportId;
				const viewport = block.getRenderingEngine().getViewport(viewportId);
				return want === "camera"
					? (viewport?.getCamera?.() ?? null)
					: (viewport?.getProperties?.()?.voiRange ?? null);
			},
			[this.index, cell, side, prop] as const,
		);
	}

	state(): Promise<Record<string, unknown>> {
		return this.page.evaluate((i) => viewerIn(i).getState(), this.index);
	}
}

/**
 * `viewerIn(n)` — the nth viewer as the specs read it, *inside the page*.
 *
 * Playwright ships only the body of an `evaluate` callback to the browser, so a
 * helper it calls has to already exist there: `installPageHelpers` defines it
 * before navigation and this declaration is the Node-side type for it. The
 * element's own fields are private to TypeScript but present at runtime, and a
 * spec that could not see them would have to assert on pixels alone — this is
 * the one place that is admitted, instead of an `any` at every call site.
 */
// biome-ignore lint/suspicious/noExplicitAny: private-but-present element state
declare function viewerIn(index: number): any;

/** The nth viewer's cell holding a given viewport type, page-side. See {@link viewerIn}. */
// biome-ignore lint/suspicious/noExplicitAny: see above
declare function cellIn(index: number, viewportType: string): any;

export async function installPageHelpers(page: Page): Promise<void> {
	await page.addInitScript(() => {
		// biome-ignore lint/suspicious/noExplicitAny: page-side helper install
		const w = window as any;
		w.viewerIn = (index: number) => w.__volview.viewers[index];
		w.cellIn = (index: number, viewportType: string) =>
			(w.viewerIn(index)?.block?.getCells?.() ?? []).find(
				(c: { viewportType: string }) => c.viewportType === viewportType,
			);
	});
}
