import type { Cell } from "./Block";

/** Divider is clamped to this range, matching dataClient2's `q-splitter` `[5, 95]` limits. */
export const DIVIDER_MIN = 5;
export const DIVIDER_MAX = 95;

export function clampDivider(pct: number): number {
	return Math.max(DIVIDER_MIN, Math.min(DIVIDER_MAX, pct));
}

/** clip-path insets for a given divider position — primary keeps the left band, comparison the right. */
export function clipPaths(pct: number): {
	primary: string;
	comparison: string;
} {
	const p = clampDivider(pct);
	return {
		primary: `inset(0 ${100 - p}% 0 0)`,
		comparison: `inset(0 0 0 ${p}%)`,
	};
}

export interface ComparisonCellOptions {
	/** Called while the divider is dragged, so the Block can mirror the position onto every other cell. */
	onDragPosition?: (pct: number) => void;
}

/**
 * Wraps one {@link Cell} to show a second (comparison) cornerstone viewport
 * beside the primary, split by a draggable divider — phase 2.
 *
 * Both viewport elements fill the whole cell; the split is done with
 * `clip-path`, never by resizing, so dragging the divider issues **zero**
 * cornerstone resizes or texture uploads (the `dual-3d` spike's finding).
 * Replaces `image-view`'s `ComparisonSlider`, which resized the panes and
 * split the entire container rather than each viewport.
 *
 * The divider *position* is owned by the Block and shared across every cell;
 * this class only renders it and reports drags back.
 */
export class ComparisonCell {
	readonly cell: Cell;
	private readonly container: HTMLElement;
	private readonly opts: ComparisonCellOptions;
	private comparisonEl: HTMLDivElement | null = null;
	private divider: HTMLDivElement | null = null;
	private position = 50;
	private dragging = false;
	/** Container geometry captured at drag start — see {@link startDrag}. */
	private dragRect: DOMRect | null = null;
	private readonly onPointerMove = (e: PointerEvent) => this.handleMove(e);
	private readonly onPointerUp = (e: PointerEvent) => this.endDrag(e);

	constructor(cell: Cell, opts: ComparisonCellOptions = {}) {
		this.cell = cell;
		this.opts = opts;
		const parent = cell.element.parentElement;
		if (!parent)
			throw new Error(
				"ComparisonCell: the cell element must be in the DOM before comparison is enabled",
			);
		this.container = parent;
	}

	get enabled(): boolean {
		return this.comparisonEl !== null;
	}

	getPosition(): number {
		return this.position;
	}

	/** Creates the comparison viewport host and the divider; returns the host element to hand to cornerstone. */
	enable(): HTMLDivElement {
		if (this.comparisonEl) return this.comparisonEl;

		const compEl = document.createElement("div");
		compEl.style.cssText = "position:absolute;inset:0;";
		compEl.dataset.side = "b";
		compEl.oncontextmenu = (e) => e.preventDefault();
		this.container.appendChild(compEl);
		this.comparisonEl = compEl;
		this.cell.comparisonElement = compEl;

		const divider = document.createElement("div");
		divider.style.cssText =
			"position:absolute;top:0;bottom:0;width:3px;margin-left:-1.5px;background:rgba(255,255,255,0.7);cursor:col-resize;z-index:20;touch-action:none;";
		divider.setAttribute("role", "separator");
		divider.setAttribute("aria-orientation", "vertical");
		divider.setAttribute("aria-label", "Comparison divider");
		divider.dataset.role = "divider-handle";
		// Keyboard-operable, per spec §10 ("every control carries a keyboard
		// shortcut and a visible focus state") — a pointer-only divider is
		// unusable without a mouse and untestable without one.
		divider.tabIndex = 0;
		divider.setAttribute("aria-valuemin", String(DIVIDER_MIN));
		divider.setAttribute("aria-valuemax", String(DIVIDER_MAX));
		divider.addEventListener("pointerdown", (e) => this.startDrag(e));
		divider.addEventListener("keydown", (e) => this.handleKey(e));
		this.container.appendChild(divider);
		this.divider = divider;

		this.applyPosition();
		return compEl;
	}

	disable(): void {
		this.endDrag();
		this.comparisonEl?.remove();
		this.divider?.remove();
		this.comparisonEl = null;
		this.divider = null;
		this.cell.comparisonElement = null;
		// restore the primary to full-frame
		this.cell.element.style.clipPath = "";
	}

	/** Set the divider position without reporting it back (the Block calls this to mirror a drag from another cell). */
	setPosition(pct: number): void {
		this.position = clampDivider(pct);
		this.applyPosition();
	}

	private applyPosition(): void {
		if (!this.comparisonEl || !this.divider) return;
		const { primary, comparison } = clipPaths(this.position);
		this.cell.element.style.clipPath = primary;
		this.comparisonEl.style.clipPath = comparison;
		this.divider.style.left = `${this.position}%`;
		this.divider.setAttribute(
			"aria-valuenow",
			String(Math.round(this.position)),
		);
	}

	/** Arrows step by 1 %, PageUp/Down by 10 %, Home/End to the clamped limits. */
	private handleKey(e: KeyboardEvent): void {
		const step =
			e.key === "ArrowLeft"
				? -1
				: e.key === "ArrowRight"
					? 1
					: e.key === "PageDown"
						? -10
						: e.key === "PageUp"
							? 10
							: 0;
		let next: number | null = null;
		if (step !== 0) next = this.position + step;
		else if (e.key === "Home") next = DIVIDER_MIN;
		else if (e.key === "End") next = DIVIDER_MAX;
		if (next === null) return;
		e.preventDefault();
		const pct = clampDivider(next);
		this.position = pct;
		this.applyPosition();
		this.opts.onDragPosition?.(pct);
	}

	private startDrag(e: PointerEvent): void {
		e.preventDefault();
		this.dragging = true;
		// Measured once per drag: the container cannot resize mid-drag, and
		// reading it in the pointermove handler forces a synchronous layout on
		// every event, interleaved with the clip-path writes `applyPosition` does.
		this.dragRect = this.container.getBoundingClientRect();
		this.divider?.setPointerCapture(e.pointerId);
		window.addEventListener("pointermove", this.onPointerMove);
		window.addEventListener("pointerup", this.onPointerUp);
	}

	private handleMove(e: PointerEvent): void {
		if (!this.dragging) return;
		const rect = this.dragRect;
		if (!rect || rect.width === 0) return;
		const pct = clampDivider(((e.clientX - rect.left) / rect.width) * 100);
		this.position = pct;
		this.applyPosition();
		this.opts.onDragPosition?.(pct);
	}

	private endDrag(e?: PointerEvent): void {
		if (!this.dragging) return;
		this.dragging = false;
		this.dragRect = null;
		if (e) this.divider?.releasePointerCapture(e.pointerId);
		window.removeEventListener("pointermove", this.onPointerMove);
		window.removeEventListener("pointerup", this.onPointerUp);
	}

	destroy(): void {
		this.disable();
	}
}
