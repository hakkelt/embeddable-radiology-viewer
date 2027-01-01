import type { Page } from "@playwright/test";
import type { CellName, Side, ViewerHandle } from "./viewer";

/** What one side of one cell shows, in numbers that can be compared. */
interface PaneView {
	window: number[];
	/** Where the camera looks, across the screen and up. */
	pan: number[];
	/** Where the camera looks, in depth. */
	slice: number[];
	zoom: number[];
	turn: number[];
}

/** Keyed by pane: `axial.a` is the left side of the axial cell. */
export type Snapshot = Record<string, PaneView>;

declare function viewerIn(index: number): any;

/** Every pane of a viewer, both sides of a comparison included. */
export function snapshot({ page, index }: ViewerHandle): Promise<Snapshot> {
	return page.evaluate((i) => {
		const { block } = viewerIn(i);
		const engine = block.getRenderer().engine;
		const round = (n: number) => Math.round(n * 1000) / 1000 + 0;
		const dot = (a: number[], b: number[]) =>
			round(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
		const out: Record<string, any> = {};
		for (const cell of block.getCells())
			for (const [side, id] of [
				["a", cell.primaryViewportId],
				["b", cell.comparisonViewportId],
			]) {
				const viewport = engine.getViewport(id);
				if (!viewport) continue;
				const c = viewport.getCamera();
				const [u, n, f] = [c.viewUp, c.viewPlaneNormal, c.focalPoint];
				const r = [
					u[1] * n[2] - u[2] * n[1],
					u[2] * n[0] - u[0] * n[2],
					u[0] * n[1] - u[1] * n[0],
				];
				const voi = viewport.getProperties()?.voiRange ?? {};
				out[`${cell.viewportType}.${side}`] = {
					window: [round(voi.lower), round(voi.upper)],
					pan: [dot(f, r), dot(f, u)],
					slice: [dot(f, n)],
					zoom: [round(c.parallelScale)],
					turn: [...u, ...n].map(round),
				};
			}
		return out;
	}, index);
}

/** What differs between two snapshots, such as `["axial.a window"]`. */
export function changes(before: Snapshot, after: Snapshot): string[] {
	const names = new Set([...Object.keys(before), ...Object.keys(after)]);
	return [...names]
		.flatMap((pane) => {
			const [x, y] = [before[pane], after[pane]];
			if (!x || !y) return [`${pane} ${x ? "gone" : "new"}`];
			return (Object.keys(x) as (keyof PaneView)[])
				.filter((k) => x[k].some((v, i) => Math.abs(v - y[k][i]) > 0.01))
				.map((k) => `${pane} ${k}`);
		})
		.sort();
}

/** A point on one side of a cell, away from the divider in the middle. */
export async function pointOn(
	viewer: ViewerHandle,
	cell: CellName,
	side: Side,
): Promise<[number, number]> {
	const box = (await viewer.cell(cell).boundingBox())!;
	return [
		box.x + box.width * (side === "a" ? 0.35 : 0.65),
		box.y + box.height * 0.45,
	];
}

export async function drag(
	page: Page,
	[x, y]: [number, number],
	[dx, dy]: [number, number],
	button: "left" | "middle" | "right" = "left",
): Promise<void> {
	await page.mouse.move(x, y);
	await page.mouse.down({ button });
	await page.mouse.move(x + dx, y + dy, { steps: 5 });
	await page.mouse.up({ button });
}
