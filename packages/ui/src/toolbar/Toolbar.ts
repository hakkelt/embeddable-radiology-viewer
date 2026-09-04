import {
	type AnimationTrack,
	isComplexDtype,
	LAYOUT_PRESET_LABELS,
	type LayoutPreset,
	type LinkPolicy,
	type Links,
	type LoopMode,
	MANIPULATION_TOOL_IDS,
	MEASURE_TOOL_IDS,
	type MouseInput,
	type MouseToolBinding,
	PRIMARY_TOOL_LABELS,
	type PrimaryToolId,
	type Representation,
	type Selection,
	type VolumeMeta,
} from "@volview/core";
import { css, html, LitElement } from "lit";
import { property } from "lit/decorators.js";
import { planDimensions } from "./axisControls";
import { cyclePolicy, planCompare, toggleLockPolicy } from "./compareControls";
import {
	BINDABLE_TOOL_LABELS,
	type BindableTool,
	MOUSE_INPUT_LABELS,
	assignInput,
	toBindingList,
	toInputMap,
} from "./mouseBindingsControls";

export interface LinkChangeDetail {
	prop: "camera" | "voi" | { axis: string };
	policy: LinkPolicy;
}
export type ClearDiffDetail = "camera" | "voi" | { axis: string };

export interface RecordDetail {
	track: AnimationTrack;
	format: "apng" | "webm";
}

export type ExportTrackKind = "axis" | "split" | "slice" | "orbit";

/** Button glyphs for the one primary-tool radio set (Manipulation + Measure). */
const TOOL_GLYPHS: Record<PrimaryToolId, string> = {
	pan: "✥",
	zoom: "🔍",
	wwwc: "◐",
	scroll: "⇕",
	length: "📏",
	angle: "∠",
	"rect-roi": "▭",
	"ellipse-roi": "⬭",
	probe: "✛",
};

/** Single-key shortcut for each primary-tool button (spec §10: every control carries one). */
export const PRIMARY_TOOL_SHORTCUTS: Record<PrimaryToolId, string> = {
	pan: "p",
	zoom: "z",
	wwwc: "w",
	scroll: "s",
	length: "l",
	angle: "a",
	"rect-roi": "r",
	"ellipse-roi": "e",
	probe: "b",
};

/** Shortcuts for the always-present Output controls. */
export const OUTPUT_SHORTCUTS = {
	reset: "v",
	"save-image": "i",
	play: "k",
} as const;

export type ToolbarGroupName =
	| "layout"
	| "bindings"
	| "manipulation"
	| "measure"
	| "signal"
	| "dimensions"
	| "playback"
	| "compare"
	| "3d"
	| "output"
	| "extra";

/** A host-supplied toolbar button (spec §10 `toolbar.extra`). */
export interface ToolbarExtraButton {
	id: string;
	label: string;
	title?: string;
	/** Optional single-key shortcut, a single character. */
	key?: string;
}

export interface ComparisonSelectionDetail {
	name: string;
	value: number;
}

/**
 * The floating toolbar: Tools (host provides the buttons via slots in a
 * later pass; phase 1 focuses on the data-driven groups) · Signal
 * (representation, hidden when the volume is real) · Dimensions (generated
 * from `meta.extra`) · Playback (armed by a `time` axis). Compare and Export
 * are phase 2/3 and stay out of this element until then.
 *
 * `extra: []` — the common, zero-config case — renders none of Signal,
 * Dimensions or Playback: no empty containers, no disabled controls. See
 * `./axisControls.ts` for the decision logic and its unit tests.
 */
export class VolumeToolbar extends LitElement {
	static styles = css`
    :host {
      position: absolute;
      left: 50%;
      bottom: 12px;
      z-index: 10;
      transform: translateX(-50%);
      transition: opacity 120ms ease;
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 10px;
      padding: 6px 10px;
      border-radius: 10px;
      background: color-mix(in srgb, canvas 78%, transparent);
      backdrop-filter: blur(6px);
      color: canvastext;
      font: 12px system-ui, sans-serif;
      max-width: calc(100% - 24px);
      overflow-x: auto;
      box-sizing: border-box;
    }
    /* Spec §10: floats over the top or the bottom of the block. */
    :host([position='top']) {
      bottom: auto;
      top: 12px;
    }
    /* Spec §10: reduced-opacity resting state until pointer or keyboard focus enters. */
    :host([auto-hide]) {
      opacity: 0.32;
    }
    :host([auto-hide]:hover),
    :host([auto-hide]:focus-within) {
      opacity: 1;
    }
    @media (prefers-reduced-motion: reduce) {
      :host {
        transition: none;
      }
    }
    .group {
      display: flex;
      align-items: center;
      gap: 6px;
      padding-right: 10px;
      border-right: 1px solid color-mix(in srgb, canvastext 20%, transparent);
      white-space: nowrap;
    }
    .group:last-child {
      border-right: none;
      padding-right: 0;
    }
    label {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    input[type='number'] {
      width: 3.5em;
    }
    select {
      font: inherit;
    }
    .subgroup {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    /* Spec §10: many named axes collapse into a popover so the later groups
       stay on screen. The panel is absolutely positioned so an open popover
       never widens the bar. */
    .dim-popover {
      position: relative;
    }
    .dim-popover > summary {
      list-style: none;
      cursor: pointer;
      user-select: none;
    }
    .dim-popover > summary::-webkit-details-marker {
      display: none;
    }
    .dim-popover[open] > summary {
      font-weight: 700;
    }
    .dim-panel {
      position: absolute;
      bottom: calc(100% + 8px);
      left: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 10px;
      border-radius: 8px;
      background: color-mix(in srgb, canvas 92%, transparent);
      backdrop-filter: blur(6px);
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
      z-index: 1;
    }
    :host([position='top']) .dim-panel {
      bottom: auto;
      top: calc(100% + 8px);
    }
    button {
      font: inherit;
      cursor: pointer;
    }
    button[aria-pressed='true'] {
      font-weight: 700;
      outline: 1px solid currentColor;
    }
    /* Every control carries a visible focus state (spec §10). */
    button:focus-visible,
    select:focus-visible,
    input:focus-visible {
      outline: 2px solid Highlight;
      outline-offset: 1px;
    }
  `;

	@property({ attribute: false }) meta: VolumeMeta | undefined;
	@property({ attribute: false }) selection: Selection = {};
	@property({ attribute: false }) representation: Representation = "magnitude";
	@property({ type: Boolean }) playing = false;
	/** Set by the element during playback when the shown frame's slices are not yet resident. */
	@property({ type: Boolean }) buffering = false;

	// ─── Mouse bindings (menu + legend) ─────────────────────────────────────
	@property({ attribute: false }) mouseBindings: MouseToolBinding[] = [];

	// ─── Single-layout slice index ──────────────────────────────────────────
	@property({ type: Number }) sliceIndex = 0;
	@property({ type: Number }) sliceCount = 1;

	// ─── Motion / export (phase 3) ────────────────────────────────────────
	@property({ type: Number }) fps = 10;
	@property({ attribute: false }) loop: LoopMode = "wrap";
	/** Set true by the element while a recording runs; the Record button shows progress. */
	@property({ type: Boolean }) recording = false;
	/** 0–100. */
	@property({ type: Number }) recordProgress = 0;
	@property({ attribute: false }) exportFormat: "apng" | "webm" = "apng";
	@property({ attribute: false }) exportTrackKind: ExportTrackKind = "axis";
	/** Inclusive frame range for an axis/slice export sweep — undefined means "full range". */
	@property({ type: Number }) exportRangeStart: number | undefined;
	@property({ type: Number }) exportRangeEnd: number | undefined;
	/** Which non-axis motion tracks the current layout can drive — set by the element. */
	@property({ attribute: false }) motionCapabilities: {
		orbit?: boolean;
		slice?: boolean;
	} = {};
	/** Comparison-side selection, for the dual time sliders under a split. */
	@property({ attribute: false }) comparisonSelection: Selection = {};

	// ─── Host-facing configuration (spec §10 `toolbar: {...}`) ─────────────
	/** `'top'` or `'bottom'` — where the bar floats. Reflected for the CSS. */
	@property({ type: String, reflect: true }) position: "top" | "bottom" =
		"bottom";
	/** Resting reduced-opacity state until the pointer or focus enters. Reflected for the CSS. */
	@property({ type: Boolean, reflect: true, attribute: "auto-hide" })
	autoHide = false;
	/**
	 * Allow-list of groups the host permits. `null` means every group; otherwise
	 * a group is rendered only when it is in the set *and* its data condition
	 * holds. Set from `<volume-viewer>.configureToolbar({ groups })`.
	 */
	@property({ attribute: false }) groupFilter: Set<ToolbarGroupName> | null =
		null;
	/** Host-supplied buttons appended to the bar; a click emits `vv-extra-action`. */
	@property({ attribute: false }) extra: ToolbarExtraButton[] = [];

	/** Whether a group passes the host's `groups` filter. */
	private allow(name: ToolbarGroupName): boolean {
		return !this.groupFilter || this.groupFilter.has(name);
	}

	// ─── Layout / tools / 3D (spec §10) ────────────────────────────────────
	/** Layout presets the host permits. One entry hides the Layout menu entirely. */
	@property({ attribute: false }) layouts: LayoutPreset[] = [
		"single",
		"mpr",
		"mpr+3d",
	];
	@property({ attribute: false }) layout: LayoutPreset = "single";
	/** Which tool owns the primary mouse button — one radio set across two groups. */
	@property({ attribute: false }) primaryTool: PrimaryToolId = "wwwc";
	/** Set by the element: true when the current layout contains a 3D cell. */
	@property({ type: Boolean }) has3d = false;
	@property({ attribute: false }) presets3d: string[] = [];
	@property({ attribute: false }) preset3d: string | null = null;
	@property({ type: Number }) opacity3d = 1;
	/** Opacity transfer graph control points, `[x, y]` in [0, 1], sorted by x (spec §10). */
	@property({ attribute: false }) opacityCurve3d: [number, number][] = [
		[0, 0],
		[1, 1],
	];

	// ─── Comparison (phase 2) ──────────────────────────────────────────────
	/** Set by the element once a comparison source is attached; absent means "no compare available". */
	@property({ attribute: false }) comparisonMeta: VolumeMeta | undefined;
	@property({ attribute: false }) links: Links | undefined;
	@property({ type: Boolean }) compareActive = false;

	/**
	 * Axis names whose Dimensions input currently holds a rejected value. An
	 * out-of-range index is not silently clamped — the control reports it via
	 * `aria-invalid` and the selection is left untouched until the user fixes
	 * the input.
	 */
	@property({ attribute: false }) invalidAxes: Set<string> = new Set();

	private emit<T>(type: string, detail: T): void {
		this.dispatchEvent(
			new CustomEvent<T>(type, { detail, bubbles: true, composed: true }),
		);
	}

	private emitCompareToggle(): void {
		this.dispatchEvent(
			new CustomEvent<boolean>("vv-compare-toggle", {
				detail: !this.compareActive,
				bubbles: true,
				composed: true,
			}),
		);
	}
	private emitBindingChange(bindings: MouseToolBinding[]): void {
		this.mouseBindings = bindings;
		this.dispatchEvent(
			new CustomEvent<MouseToolBinding[]>("vv-binding-change", {
				detail: bindings,
				bubbles: true,
				composed: true,
			}),
		);
	}
	private emitSliceChange(index: number): void {
		this.dispatchEvent(
			new CustomEvent<number>("vv-slice-change", {
				detail: index,
				bubbles: true,
				composed: true,
			}),
		);
	}
	private emitLinkChange(detail: LinkChangeDetail): void {
		this.dispatchEvent(
			new CustomEvent<LinkChangeDetail>("vv-link-change", {
				detail,
				bubbles: true,
				composed: true,
			}),
		);
	}
	private emitClearDiff(detail: ClearDiffDetail): void {
		this.dispatchEvent(
			new CustomEvent<ClearDiffDetail>("vv-clear-diff", {
				detail,
				bubbles: true,
				composed: true,
			}),
		);
	}

	private emitSelectionChange(name: string, value: number): void {
		this.dispatchEvent(
			new CustomEvent<Selection>("vv-selection-change", {
				detail: { ...this.selection, [name]: value },
				bubbles: true,
				composed: true,
			}),
		);
	}

	private emitRepresentationChange(repr: Representation): void {
		this.dispatchEvent(
			new CustomEvent<Representation>("vv-representation-change", {
				detail: repr,
				bubbles: true,
				composed: true,
			}),
		);
	}

	private emitPlaybackToggle(): void {
		this.dispatchEvent(
			new CustomEvent<boolean>("vv-playback-toggle", {
				detail: !this.playing,
				bubbles: true,
				composed: true,
			}),
		);
	}

	private emitFpsChange(fps: number): void {
		this.fps = fps;
		this.dispatchEvent(
			new CustomEvent<number>("vv-fps-change", {
				detail: fps,
				bubbles: true,
				composed: true,
			}),
		);
	}

	private emitLoopChange(loop: LoopMode): void {
		this.loop = loop;
		this.dispatchEvent(
			new CustomEvent<LoopMode>("vv-loop-change", {
				detail: loop,
				bubbles: true,
				composed: true,
			}),
		);
	}

	private emitComparisonSelectionChange(name: string, value: number): void {
		this.dispatchEvent(
			new CustomEvent<ComparisonSelectionDetail>(
				"vv-comparison-selection-change",
				{ detail: { name, value }, bubbles: true, composed: true },
			),
		);
	}

	/** The current export range as `[start, end]`, or undefined for "full range". */
	private exportRange(): [number, number] | undefined {
		return this.exportRangeStart !== undefined &&
			this.exportRangeEnd !== undefined
			? [this.exportRangeStart, this.exportRangeEnd]
			: undefined;
	}

	private emitRecord(): void {
		const kind = this.effectiveTrackKind();
		const track: AnimationTrack =
			kind === "split"
				? { kind: "split" }
				: kind === "slice"
					? { kind: "slice", range: this.exportRange() }
					: kind === "orbit"
						? { kind: "orbit" }
						: {
								kind: "axis",
								name: this.timeAxisName() ?? "time",
								range: this.exportRange(),
							};
		this.dispatchEvent(
			new CustomEvent<RecordDetail>("vv-record", {
				detail: { track, format: this.exportFormat },
				bubbles: true,
				composed: true,
			}),
		);
	}

	private timeAxisName(): string | undefined {
		const t = this.meta?.extra.find((d) => d.name.toLowerCase() === "time");
		return t?.name;
	}

	/** Every track kind the current state can actually export, in menu order. */
	private availableTrackKinds(): ExportTrackKind[] {
		const kinds: ExportTrackKind[] = [];
		if (this.timeAxisName()) kinds.push("axis");
		if (this.comparisonMeta && this.compareActive) kinds.push("split");
		if (this.motionCapabilities.slice) kinds.push("slice");
		if (this.motionCapabilities.orbit) kinds.push("orbit");
		return kinds;
	}

	/** The user's track preference, corrected for what is actually available. */
	private effectiveTrackKind(): ExportTrackKind {
		const kinds = this.availableTrackKinds();
		if (kinds.includes(this.exportTrackKind)) return this.exportTrackKind;
		return kinds[0] ?? "axis";
	}

	render() {
		if (!this.meta) {
			this.style.display = "none";
			return html``;
		}
		const plan = planDimensions(this.meta);
		const showSignal = isComplexDtype(this.meta.dtype);
		const showCompare = !!this.comparisonMeta;
		const showExport = this.availableTrackKinds().length > 0;
		const showLayout = this.layouts.length > 1;

		// Layout, Manipulation, Measure and Output are unconditional — they
		// operate on any volume. The *data-driven* groups (Signal, Dimensions,
		// Playback, Compare) are what a zero-config volume renders none of: no
		// empty pill, no disabled controls. That distinction is the zero-config
		// guarantee, and it is asserted by the e2e suite.
		this.style.display = "";

		return html`
      ${showLayout && this.allow("layout") ? this.renderLayoutGroup() : ""}
      ${this.allow("bindings") ? this.renderBindingsGroup() : ""}
      ${this.allow("manipulation") ? this.renderManipulationGroup() : ""}
      ${this.allow("measure") ? this.renderMeasureGroup() : ""}
      ${showSignal && this.allow("signal") ? this.renderSignalGroup() : ""}
      ${this.layout === "single" && this.sliceCount > 1 && this.allow("dimensions") ? this.renderSliceGroup() : ""}
      ${plan.selectors.length > 0 && this.allow("dimensions") ? this.renderDimensionsGroup(plan.selectors) : ""}
      ${plan.player && this.allow("playback") ? this.renderPlaybackGroup(plan.player) : ""}
      ${showCompare && this.allow("compare") ? this.renderCompareGroup() : ""}
      ${this.has3d && this.allow("3d") ? this.render3dGroup() : ""}
      ${this.allow("output") ? this.renderOutputGroup(showExport) : ""}
      ${this.extra.length > 0 && this.allow("extra") ? this.renderExtraGroup() : ""}
    `;
	}

	/** Single button + popover: doubles as a legend (title lists the current mapping) and a reassignment menu. */
	private renderBindingsGroup() {
		const map = toInputMap(this.mouseBindings);
		const inputs: MouseInput[] = ["left", "middle", "right", "wheel"];
		const legend = inputs
			.map((i) => `${MOUSE_INPUT_LABELS[i]}: ${BINDABLE_TOOL_LABELS[map[i]]}`)
			.join(" · ");
		return html`
      <div class="group" data-group="bindings">
        <details class="dim-popover" data-role="bindings-menu">
          <summary aria-label="Mouse bindings" title=${legend}>🖱️</summary>
          <div class="dim-panel" role="group" aria-label="Mouse bindings">
            ${inputs.map(
							(input) => html`
              <label data-input=${input}>
                <span>${MOUSE_INPUT_LABELS[input]}</span>
                <select
                  aria-label=${`${MOUSE_INPUT_LABELS[input]} tool`}
                  .value=${map[input]}
                  @change=${(e: Event) => {
										const toolName = (e.target as HTMLSelectElement)
											.value as BindableTool;
										const next = assignInput(map, input, toolName);
										this.emitBindingChange(toBindingList(next));
									}}
                >
                  ${(Object.keys(BINDABLE_TOOL_LABELS) as BindableTool[]).map(
										(t) =>
											html`<option value=${t} ?selected=${map[input] === t}>${BINDABLE_TOOL_LABELS[t]}</option>`,
									)}
                </select>
              </label>
            `,
						)}
          </div>
        </details>
      </div>
    `;
	}

	/** Single-layout slice index — an input field alongside the extra-dimension selectors. */
	private renderSliceGroup() {
		return html`
      <div class="group" data-group="slice">
        <label title="Slice index" data-axis="slice">
          <span>slice</span>
          <input
            type="number"
            data-role="slice-index"
            aria-label="Slice index"
            min="0"
            max=${this.sliceCount - 1}
            .value=${String(this.sliceIndex)}
            @change=${(e: Event) => {
							const raw = Number((e.target as HTMLInputElement).value);
							if (
								Number.isInteger(raw) &&
								raw >= 0 &&
								raw <= this.sliceCount - 1
							)
								this.emitSliceChange(raw);
						}}
          />
          <span>/ ${this.sliceCount - 1}</span>
        </label>
      </div>
    `;
	}

	private renderLayoutGroup() {
		return html`
      <div class="group" data-group="layout">
        <select
          aria-label="Layout"
          data-role="layout"
          .value=${this.layout}
          @change=${(e: Event) =>
						this.emit<LayoutPreset>(
							"vv-layout-change",
							(e.target as HTMLSelectElement).value as LayoutPreset,
						)}
        >
          ${this.layouts.map(
						(l) =>
							html`<option value=${l} ?selected=${l === this.layout}>${LAYOUT_PRESET_LABELS[l]}</option>`,
					)}
        </select>
      </div>
    `;
	}

	/** Exclusive: one active primary-button tool across Manipulation *and* Measure. */
	private renderToolButton(id: PrimaryToolId, glyph: string) {
		const active = this.primaryTool === id;
		return html`
      <button
        data-tool=${id}
        aria-pressed=${active}
        aria-label=${PRIMARY_TOOL_LABELS[id]}
        aria-keyshortcuts=${PRIMARY_TOOL_SHORTCUTS[id]}
        title=${`${PRIMARY_TOOL_LABELS[id]} (${PRIMARY_TOOL_SHORTCUTS[id]})`}
        @click=${() => this.emit<PrimaryToolId>("vv-tool-change", id)}
      >
        ${glyph}
      </button>
    `;
	}

	private renderManipulationGroup() {
		return html`
      <div class="group" data-group="manipulation" role="radiogroup" aria-label="Manipulation">
        ${MANIPULATION_TOOL_IDS.map((id: PrimaryToolId) => this.renderToolButton(id, TOOL_GLYPHS[id]))}
      </div>
    `;
	}

	private renderMeasureGroup() {
		return html`
      <div class="group" data-group="measure" aria-label="Measure">
        ${MEASURE_TOOL_IDS.map((id: PrimaryToolId) => this.renderToolButton(id, TOOL_GLYPHS[id]))}
        <button
          data-role="clear-measurements"
          title="Clear measurements (session-only; nothing is persisted)"
          aria-label="Clear measurements"
          @click=${() => this.emit<void>("vv-clear-measurements", undefined)}
        >
          ␡
        </button>
      </div>
    `;
	}

	/** log10-scaled position for the alpha slider: p in [-2, log10(2)] maps to opacity in [0.01, 2]. */
	private static readonly ALPHA_LOG_MIN = -2;
	private static readonly ALPHA_LOG_MAX = Math.log10(2);

	private render3dGroup() {
		const logPos = Math.log10(Math.max(0.01, this.opacity3d));
		return html`
      <div class="group" data-group="3d">
        <details class="dim-popover" data-role="3d-menu">
          <summary aria-label="3D display settings" title="3D display settings">🧊</summary>
          <div class="dim-panel" role="group" aria-label="3D display settings">
            <label>
              <span>Preset</span>
              <select
                aria-label="3D preset"
                data-role="preset"
                .value=${this.preset3d ?? ""}
                @change=${(e: Event) =>
									this.emit<string>(
										"vv-preset-change",
										(e.target as HTMLSelectElement).value,
									)}
              >
                ${this.presets3d.map(
									(p) =>
										html`<option value=${p} ?selected=${p === this.preset3d}>${p}</option>`,
								)}
              </select>
            </label>
            <label title="Opacity of the preset's transfer function (log scale)">
              <span>α</span>
              <input
                type="range"
                aria-label="3D opacity"
                data-role="opacity"
                min=${VolumeToolbar.ALPHA_LOG_MIN}
                max=${VolumeToolbar.ALPHA_LOG_MAX}
                step="0.01"
                .value=${String(logPos)}
                @input=${(e: Event) =>
									this.emit<number>(
										"vv-opacity-change",
										10 ** Number((e.target as HTMLInputElement).value),
									)}
              />
              <span>${this.opacity3d.toFixed(2)}</span>
            </label>
            ${this.renderOpacityGraph()}
          </div>
        </details>
      </div>
    `;
	}

	private draggingPointIndex: number | null = null;

	/**
	 * The draggable opacity transfer *graph* (spec §10). A small SVG whose
	 * control points map to `opacityCurve3d`; dragging one emits
	 * `vv-opacity-curve-change` with the whole point list. Endpoints keep their
	 * x (0 and 1); interior points move freely and stay x-sorted.
	 */
	private renderOpacityGraph() {
		const W = 140;
		const H = 48;
		const M = 7; // inset so endpoint handles sit fully inside the box
		const pts = this.opacityCurve3d;
		const px = (x: number) => M + x * (W - 2 * M);
		const py = (y: number) => H - M - y * (H - 2 * M);
		const invX = (cx: number) => (cx - M) / (W - 2 * M);
		const invY = (cy: number) => (H - M - cy) / (H - 2 * M);
		const poly = pts.map(([x, y]) => `${px(x)},${py(y)}`).join(" ");

		const apply = (clientX: number, clientY: number) => {
			const i = this.draggingPointIndex;
			if (i === null) return;
			const svg = this.renderRoot.querySelector<SVGSVGElement>(
				'[data-role="opacity-graph"]',
			);
			if (!svg) return;
			const r = svg.getBoundingClientRect();
			const sx = ((clientX - r.left) / r.width) * W;
			const sy = ((clientY - r.top) / r.height) * H;
			const nx = Math.max(0, Math.min(1, invX(sx)));
			const ny = Math.max(0, Math.min(1, invY(sy)));
			const next = this.opacityCurve3d.map(
				(p) => [p[0], p[1]] as [number, number],
			);
			const isEnd = i === 0 || i === next.length - 1;
			next[i] = [isEnd ? next[i][0] : nx, ny];
			next.sort((a, b) => a[0] - b[0]);
			this.opacityCurve3d = next;
			this.emit<[number, number][]>("vv-opacity-curve-change", next);
		};

		return html`
      <svg
        data-role="opacity-graph"
        role="group"
        aria-label="Opacity transfer graph"
        width=${W}
        height=${H}
        viewBox=${`0 0 ${W} ${H}`}
        style="background: color-mix(in srgb, canvastext 8%, transparent); border-radius: 4px; touch-action: none;"
        @pointermove=${(e: PointerEvent) => {
					if (this.draggingPointIndex !== null) apply(e.clientX, e.clientY);
				}}
        @pointerup=${(e: PointerEvent) => {
					this.draggingPointIndex = null;
					(e.target as SVGElement).releasePointerCapture?.(e.pointerId);
				}}
        @pointerleave=${() => {
					this.draggingPointIndex = null;
				}}
      >
        <polyline points=${poly} fill="none" stroke="currentColor" stroke-width="1.5" />
        ${pts.map(
					([x, y], i) => html`
          <circle
            data-role="opacity-point"
            data-point-index=${i}
            cx=${px(x)}
            cy=${py(y)}
            r="5"
            fill="currentColor"
            style="cursor: grab;"
            @pointerdown=${(e: PointerEvent) => {
							e.preventDefault();
							this.draggingPointIndex = i;
							try {
								(e.target as SVGElement).setPointerCapture?.(e.pointerId);
							} catch {
								// synthetic event / no active pointer — capture is optional
							}
						}}
          />
        `,
				)}
      </svg>
    `;
	}

	/**
	 * Output (spec §10): reset view, save image, save animation. Always
	 * present; the animation half degrades to a disabled control when the
	 * current volume and layout offer no track to sweep.
	 */
	private renderOutputGroup(showExport: boolean) {
		return html`
      <div class="group" data-group="output">
        <button
          data-role="reset"
          title="Reset view (${OUTPUT_SHORTCUTS.reset})"
          aria-label="Reset view"
          aria-keyshortcuts=${OUTPUT_SHORTCUTS.reset}
          @click=${() => this.emit<void>("vv-reset-view", undefined)}
        >
          ⟲
        </button>
        <button
          data-role="save-image"
          title="Save image (${OUTPUT_SHORTCUTS["save-image"]})"
          aria-label="Save image"
          aria-keyshortcuts=${OUTPUT_SHORTCUTS["save-image"]}
          @click=${() => this.emit<void>("vv-save-image", undefined)}
        >
          💾 Save image
        </button>
        ${showExport ? this.renderExportControls() : ""}
      </div>
    `;
	}

	/**
	 * Host-supplied buttons (spec §10 `toolbar.extra`): a viewer embedded in a
	 * larger product extends the one control surface rather than rebuilding it.
	 * A click emits `vv-extra-action` carrying the button id; the element routes
	 * it back to the host's callback.
	 */
	private renderExtraGroup() {
		return html`
      <div class="group" data-group="extra">
        ${this.extra.map(
					(b) => html`
          <button
            data-role=${b.id}
            data-extra=${b.id}
            title=${b.title ?? b.label}${b.key ? ` (${b.key})` : ""}
            aria-label=${b.label}
            aria-keyshortcuts=${b.key ?? ""}
            @click=${() => this.emit<string>("vv-extra-action", b.id)}
          >
            ${b.label}
          </button>
        `,
				)}
      </div>
    `;
	}

	/** The full range for the current export track kind, for the range inputs' bounds and reset. */
	private exportRangeBounds(kind: ExportTrackKind): [number, number] | null {
		if (kind === "axis") {
			const size = this.meta?.extra.find(
				(d) => d.name === this.timeAxisName(),
			)?.size;
			return size ? [0, size - 1] : null;
		}
		if (kind === "slice") return [0, Math.max(0, this.sliceCount - 1)];
		return null;
	}

	/**
	 * One button opening a popover for export configuration (spec §10): the
	 * menu's content changes with the selected track kind — a static/orbit/
	 * split sweep has no "which frames" range, so no range inputs are shown.
	 */
	private renderExportControls() {
		const kind = this.effectiveTrackKind();
		const labels: Record<ExportTrackKind, string> = {
			axis: "time",
			split: "divider",
			slice: "slice",
			orbit: "orbit",
		};
		const bounds = this.exportRangeBounds(kind);
		const rangeStart = this.exportRangeStart ?? bounds?.[0] ?? 0;
		const rangeEnd = this.exportRangeEnd ?? bounds?.[1] ?? 0;
		return html`
      <span class="subgroup" data-role="animation">
        <details class="dim-popover" data-role="export-menu">
          <summary aria-label="Export animation" title="Export animation">🎬 Export</summary>
          <div class="dim-panel" role="group" aria-label="Export animation">
            <label>
              <span>Track</span>
              <select
                aria-label="Animation track"
                data-role="export-kind"
                .value=${kind}
                ?disabled=${this.recording}
                @change=${(e: Event) => {
									this.exportTrackKind = (e.target as HTMLSelectElement)
										.value as ExportTrackKind;
									this.exportRangeStart = undefined;
									this.exportRangeEnd = undefined;
								}}
              >
                ${this.availableTrackKinds().map(
									(k) =>
										html`<option value=${k} ?selected=${kind === k}>${labels[k]}</option>`,
								)}
              </select>
            </label>
            ${
							bounds
								? html`
              <label data-role="export-range">
                <span>From</span>
                <input
                  type="number"
                  aria-label="Export range start"
                  data-role="export-range-start"
                  min=${bounds[0]}
                  max=${bounds[1]}
                  .value=${String(rangeStart)}
                  ?disabled=${this.recording}
                  @change=${(e: Event) => {
										this.exportRangeStart = Math.max(
											bounds[0],
											Math.min(bounds[1], Number((e.target as HTMLInputElement).value)),
										);
									}}
                />
                <span>to</span>
                <input
                  type="number"
                  aria-label="Export range end"
                  data-role="export-range-end"
                  min=${bounds[0]}
                  max=${bounds[1]}
                  .value=${String(rangeEnd)}
                  ?disabled=${this.recording}
                  @change=${(e: Event) => {
										this.exportRangeEnd = Math.max(
											bounds[0],
											Math.min(bounds[1], Number((e.target as HTMLInputElement).value)),
										);
									}}
                />
              </label>
            `
								: ""
						}
            <label>
              <span>Format</span>
              <select
                aria-label="Export format"
                .value=${this.exportFormat}
                ?disabled=${this.recording}
                @change=${(e: Event) => {
									this.exportFormat = (e.target as HTMLSelectElement).value as
										| "apng"
										| "webm";
								}}
              >
                <option value="apng">APNG</option>
                <option value="webm">WebM</option>
              </select>
            </label>
            <button
              data-role="record"
              ?disabled=${this.recording}
              @click=${() => this.emitRecord()}
            >
              ${this.recording ? `${Math.round(this.recordProgress)}%` : "⏺ Record"}
            </button>
          </div>
        </details>
      </span>
    `;
	}

	private renderCompareGroup() {
		if (!this.meta || !this.comparisonMeta) return "";
		const links = this.links;
		const cameraP = links?.camera ?? "offset";
		const voiP = links?.voi ?? "offset";
		const plan =
			this.compareActive && links
				? planCompare(this.meta, this.comparisonMeta, links)
				: { axes: [] };

		return html`
      <div class="group" data-group="compare">
        <button
          aria-pressed=${this.compareActive}
          title="Comparison split"
          @click=${() => this.emitCompareToggle()}
        >
          ${this.compareActive ? "Compare ✕" : "Compare"}
        </button>
        ${
					this.compareActive
						? html`
              ${this.renderLockButton(
								"camera",
								cameraP,
								"Camera: pan, zoom and slice position",
								() =>
									this.emitLinkChange({
										prop: "camera",
										policy: toggleLockPolicy(cameraP),
									}),
							)}
              ${this.renderLockButton(
								"voi",
								voiP,
								"VOI: window and level (brightness/contrast)",
								() =>
									this.emitLinkChange({
										prop: "voi",
										policy: toggleLockPolicy(voiP),
									}),
							)}
              ${plan.axes.map((axis) =>
								this.renderLinkButton(
									axis.name,
									axis.policy,
									axis.linkable
										? () =>
												this.emitLinkChange({
													prop: { axis: axis.name },
													policy: cyclePolicy(axis.policy),
												})
										: undefined,
								),
							)}
              ${this.renderDualTimeSliders()}
            `
						: ""
				}
      </div>
    `;
	}

	/**
	 * Two-state lock button for camera/voi (spec §10): 🔒 locked (`offset` —
	 * maintains the diff captured when locked, zero by default) or 🔓 unlocked
	 * (`free` — independent). `description` is the richer tooltip explaining
	 * what the property covers; right-click while locked clears the diff back
	 * to zero, same as the per-axis link buttons.
	 */
	private renderLockButton(
		label: "camera" | "voi",
		policy: LinkPolicy,
		description: string,
		onClick: () => void,
	) {
		const locked = policy !== "free";
		return html`
      <button
        title=${`${description} — ${locked ? "locked" : "unlocked"}`}
        data-link=${label}
        data-policy=${policy}
        @click=${onClick}
        @contextmenu=${(e: Event) => {
					if (locked) {
						e.preventDefault();
						this.emitClearDiff(label);
					}
				}}
      >
        ${locked ? "🔒" : "🔓"}<span style="margin-left:3px">${label}</span>
      </button>
    `;
	}

	/**
	 * The `dataClient2 FrameSelector` parity control: when both series carry a
	 * `time` axis, a second slider for the comparison series plus a live
	 * `timeDiff` readout. The 🔗/↔/⊘ button for the `time` axis (rendered above)
	 * is the lock: `↔` holds the diff, `⊘` frees the two sliders entirely.
	 */
	private renderDualTimeSliders() {
		const name = this.timeAxisName();
		if (!name) return "";
		const primDim = this.meta?.extra.find((d) => d.name === name);
		const compDim = this.comparisonMeta?.extra.find((d) => d.name === name);
		if (!primDim || !compDim) return "";
		const prim = this.selection[name] ?? 0;
		const comp = this.comparisonSelection[name] ?? 0;
		const policy = this.links?.axes[name] ?? "linked";
		return html`
      <label title="Comparison series time" style="opacity:${policy === "linked" ? 0.5 : 1}">
        <span>t₂</span>
        <input
          type="range"
          aria-label="Comparison time"
          min="0"
          max=${compDim.size - 1}
          ?disabled=${policy === "linked"}
          .value=${String(comp)}
          @input=${(e: Event) =>
						this.emitComparisonSelectionChange(
							name,
							Number((e.target as HTMLInputElement).value),
						)}
        />
        <span>${comp + 1} / ${compDim.size}</span>
      </label>
      <span title="Comparison minus primary frame">Δt ${comp - prim >= 0 ? "+" : ""}${comp - prim}</span>
    `;
	}

	private renderLinkButton(
		label: string,
		policy: LinkPolicy,
		onClick: (() => void) | undefined,
	) {
		const glyph = policy === "linked" ? "🔗" : policy === "offset" ? "↔" : "⊘";
		return html`
      <button
        ?disabled=${!onClick}
        title=${`${label}: ${policy}${onClick ? "" : " (axis on one side only)"}`}
        data-link=${label}
        data-policy=${policy}
        @click=${() => onClick?.()}
        @contextmenu=${(e: Event) => {
					if (policy === "offset" && (label === "camera" || label === "voi")) {
						e.preventDefault();
						this.emitClearDiff(label as "camera" | "voi");
					}
				}}
      >
        ${glyph}<span style="margin-left:3px">${label}</span>
      </button>
    `;
	}

	private renderSignalGroup() {
		const reprs: Representation[] = [
			"magnitude",
			"real",
			"imaginary",
			"phase",
			"logMagnitude",
		];
		return html`
      <div class="group" data-group="signal">
        <select
          aria-label="Representation"
          .value=${this.representation}
          @change=${(e: Event) => this.emitRepresentationChange((e.target as HTMLSelectElement).value as Representation)}
        >
          ${reprs.map((r) => html`<option value=${r} ?selected=${r === this.representation}>${r}</option>`)}
        </select>
      </div>
    `;
	}

	/** One axis selector. Shared by the inline row and the overflow popover. */
	private renderAxisSelector(
		axis: ReturnType<typeof planDimensions>["selectors"][number],
	) {
		const value = this.selection[axis.name] ?? 0;
		const labelText = axis.labels?.[value]
			? `${axis.name} ${value} · ${axis.labels[value]}${axis.unit ? ` ${axis.unit}` : ""}`
			: axis.name;
		return html`
      <label title=${labelText} data-axis=${axis.name}>
        <span>${axis.name}</span>
        <input
          type="number"
          data-axis=${axis.name}
          aria-label=${labelText}
          aria-invalid=${this.invalidAxes.has(axis.name) ? "true" : "false"}
          min="0"
          max=${axis.size - 1}
          .value=${String(value)}
          @change=${(e: Event) => {
						const input = e.target as HTMLInputElement;
						const raw = Number(input.value);
						if (!Number.isInteger(raw) || raw < 0 || raw > axis.size - 1) {
							this.invalidAxes = new Set(this.invalidAxes).add(axis.name);
							this.requestUpdate();
							return;
						}
						if (this.invalidAxes.has(axis.name)) {
							this.invalidAxes = new Set(this.invalidAxes);
							this.invalidAxes.delete(axis.name);
						}
						this.emitSelectionChange(axis.name, raw);
					}}
        />
        <span>/ ${axis.size - 1}</span>
      </label>
    `;
	}

	/** Above this many axis selectors the Dimensions group becomes a popover. */
	private static readonly DIM_INLINE_LIMIT = 4;

	private renderDimensionsGroup(
		selectors: ReturnType<typeof planDimensions>["selectors"],
	) {
		const overflow = selectors.length > VolumeToolbar.DIM_INLINE_LIMIT;
		if (!overflow) {
			return html`
      <div class="group" data-group="dimensions">
        ${selectors.map((axis) => this.renderAxisSelector(axis))}
      </div>
    `;
		}
		const invalid = selectors.some((a) => this.invalidAxes.has(a.name));
		return html`
      <div class="group" data-group="dimensions">
        <details class="dim-popover" data-role="dimensions-popover">
          <summary
            aria-label=${`Dimensions (${selectors.length} axes)`}
            aria-invalid=${invalid ? "true" : "false"}
            title="Named axes"
          >
            ⋯ ${selectors.length} axes
          </summary>
          <div class="dim-panel" role="group" aria-label="Named axes">
            ${selectors.map((axis) => this.renderAxisSelector(axis))}
          </div>
        </details>
      </div>
    `;
	}

	private renderPlaybackGroup(
		player: NonNullable<ReturnType<typeof planDimensions>["player"]>,
	) {
		const value = this.selection[player.name] ?? 0;
		return html`
      <div class="group" data-group="playback">
        <button
          data-role="play"
          aria-label=${this.playing ? "Pause" : "Play"}
          aria-keyshortcuts=${OUTPUT_SHORTCUTS.play}
          aria-pressed=${this.playing}
          @click=${() => this.emitPlaybackToggle()}
        >${this.playing ? "⏸" : "▶"}</button>
        <input
          type="range"
          data-role="frame"
          data-axis=${player.name}
          aria-label=${`${player.name} index`}
          min="0"
          max=${player.size - 1}
          .value=${String(value)}
          @input=${(e: Event) => this.emitSelectionChange(player.name, Number((e.target as HTMLInputElement).value))}
        />
        <span>${value + 1} / ${player.size}</span>
        ${this.buffering ? html`<span data-role="buffering" title="Waiting for frames to load">⏳</span>` : ""}
        <label title="Frames per second">
          <input
            type="number"
            aria-label="Frames per second"
            min="1"
            max="60"
            .value=${String(this.fps)}
            @change=${(e: Event) => {
							const v = Math.max(
								1,
								Math.min(
									60,
									Number((e.target as HTMLInputElement).value) || 10,
								),
							);
							this.emitFpsChange(v);
						}}
          />
          <span>fps</span>
        </label>
        <select
          aria-label="Loop mode"
          .value=${this.loop}
          @change=${(e: Event) => this.emitLoopChange((e.target as HTMLSelectElement).value as LoopMode)}
        >
          <option value="wrap" ?selected=${this.loop === "wrap"}>wrap</option>
          <option value="pingpong" ?selected=${this.loop === "pingpong"}>ping-pong</option>
          <option value="once" ?selected=${this.loop === "once"}>once</option>
        </select>
      </div>
    `;
	}
}

customElements.get("volume-toolbar") ||
	customElements.define("volume-toolbar", VolumeToolbar);
