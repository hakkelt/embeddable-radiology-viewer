import {
	type AnimationTrack,
	isComplexDtype,
	type LinkPolicy,
	type Links,
	type LoopMode,
	type Representation,
	type Selection,
	type VolumeMeta,
} from "@volview/core";
import { css, html, LitElement } from "lit";
import { property } from "lit/decorators.js";
import { planDimensions } from "./axisControls";
import { cyclePolicy, planCompare, toggleReprPolicy } from "./compareControls";

export interface LinkChangeDetail {
	prop: "camera" | "voi" | "repr" | { axis: string };
	policy: LinkPolicy;
}
export type ClearDiffDetail = "camera" | "voi" | { axis: string };

export interface RecordDetail {
	track: AnimationTrack;
	format: "apng" | "webm";
}

export type ExportTrackKind = "axis" | "split" | "slice" | "orbit";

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
      transform: translateX(-50%);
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
    button {
      font: inherit;
      cursor: pointer;
    }
    button[aria-pressed='true'] {
      font-weight: 700;
    }
  `;

	@property({ attribute: false }) meta: VolumeMeta | undefined;
	@property({ attribute: false }) selection: Selection = {};
	@property({ attribute: false }) representation: Representation = "magnitude";
	@property({ type: Boolean }) playing = false;
	/** Set by the element during playback when the shown frame's slices are not yet resident. */
	@property({ type: Boolean }) buffering = false;

	// ─── Motion / export (phase 3) ────────────────────────────────────────
	@property({ type: Number }) fps = 10;
	@property({ attribute: false }) loop: LoopMode = "wrap";
	/** Set true by the element while a recording runs; the Record button shows progress. */
	@property({ type: Boolean }) recording = false;
	/** 0–100. */
	@property({ type: Number }) recordProgress = 0;
	@property({ attribute: false }) exportFormat: "apng" | "webm" = "apng";
	@property({ attribute: false }) exportTrackKind: ExportTrackKind = "axis";
	/** Which non-axis motion tracks the current layout can drive — set by the element. */
	@property({ attribute: false }) motionCapabilities: {
		orbit?: boolean;
		slice?: boolean;
	} = {};
	/** Comparison-side selection, for the dual time sliders under a split. */
	@property({ attribute: false }) comparisonSelection: Selection = {};

	// ─── Comparison (phase 2) ──────────────────────────────────────────────
	/** Set by the element once a comparison source is attached; absent means "no compare available". */
	@property({ attribute: false }) comparisonMeta: VolumeMeta | undefined;
	@property({ attribute: false }) links: Links | undefined;
	@property({ type: Boolean }) compareActive = false;

	/**
	 * Divider position (percent). Deliberately *not* a reactive property: a
	 * divider drag emits ~60 updates/second and a full toolbar re-render each
	 * time is wasteful (the drag itself does zero cornerstone work). The setter
	 * pushes the value straight to the slider element instead; the next render
	 * from any other cause picks up the field.
	 */
	private _dividerPosition = 50;
	set dividerPosition(pct: number) {
		this._dividerPosition = pct;
		const input = this.renderRoot?.querySelector<HTMLInputElement>(
			'input[data-role="divider"]',
		);
		if (input && input.value !== String(pct)) input.value = String(pct);
	}
	get dividerPosition(): number {
		return this._dividerPosition;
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
	private emitDividerChange(pct: number): void {
		this.dispatchEvent(
			new CustomEvent<number>("vv-divider-change", {
				detail: pct,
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

	private emitRecord(): void {
		const kind = this.effectiveTrackKind();
		const track: AnimationTrack =
			kind === "split"
				? { kind: "split" }
				: kind === "slice"
					? { kind: "slice" }
					: kind === "orbit"
						? { kind: "orbit" }
						: { kind: "axis", name: this.timeAxisName() ?? "time" };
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
		const hasAnyGroup =
			showSignal ||
			plan.selectors.length > 0 ||
			!!plan.player ||
			showCompare ||
			showExport;

		// `extra: []` (and a real dtype) must render as nothing — no empty
		// pill, no disabled controls. Toggle the host itself, not just its
		// children, or the container's own padding/background still shows.
		this.style.display = hasAnyGroup ? "" : "none";
		if (!hasAnyGroup) return html``;

		return html`
      ${showSignal ? this.renderSignalGroup() : ""}
      ${plan.selectors.length > 0 ? this.renderDimensionsGroup(plan.selectors) : ""}
      ${plan.player ? this.renderPlaybackGroup(plan.player) : ""}
      ${showCompare ? this.renderCompareGroup() : ""}
      ${showExport ? this.renderExportGroup() : ""}
    `;
	}

	private renderExportGroup() {
		const kind = this.effectiveTrackKind();
		const labels: Record<ExportTrackKind, string> = {
			axis: "time",
			split: "divider",
			slice: "slice",
			orbit: "orbit",
		};
		return html`
      <div class="group" data-group="export">
        <span>Export</span>
        <select
          aria-label="Animation track"
          .value=${kind}
          ?disabled=${this.recording}
          @change=${(e: Event) => {
						this.exportTrackKind = (e.target as HTMLSelectElement)
							.value as ExportTrackKind;
					}}
        >
          ${this.availableTrackKinds().map(
						(k) =>
							html`<option value=${k} ?selected=${kind === k}>${labels[k]}</option>`,
					)}
        </select>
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
        <button
          data-role="record"
          ?disabled=${this.recording}
          @click=${() => this.emitRecord()}
        >
          ${this.recording ? `${Math.round(this.recordProgress)}%` : "⏺ Record"}
        </button>
      </div>
    `;
	}

	private renderCompareGroup() {
		if (!this.meta || !this.comparisonMeta) return "";
		const links = this.links;
		const cameraP = links?.camera ?? "linked";
		const voiP = links?.voi ?? "linked";
		const reprP = links?.repr ?? "linked";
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
              <input
                type="range"
                aria-label="Divider position"
                data-role="divider"
                min="5"
                max="95"
                .value=${String(this._dividerPosition)}
                @input=${(e: Event) => this.emitDividerChange(Number((e.target as HTMLInputElement).value))}
              />
              ${this.renderLinkButton("camera", cameraP, () => this.emitLinkChange({ prop: "camera", policy: cyclePolicy(cameraP) }))}
              ${this.renderLinkButton("voi", voiP, () => this.emitLinkChange({ prop: "voi", policy: cyclePolicy(voiP) }))}
              ${this.renderLinkButton("repr", reprP, () => this.emitLinkChange({ prop: "repr", policy: toggleReprPolicy(reprP) }))}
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

	private renderDimensionsGroup(
		selectors: ReturnType<typeof planDimensions>["selectors"],
	) {
		return html`
      <div class="group" data-group="dimensions">
        ${selectors.map((axis) => {
					const value = this.selection[axis.name] ?? 0;
					const labelText = axis.labels?.[value]
						? `${axis.name} ${value} · ${axis.labels[value]}${axis.unit ? ` ${axis.unit}` : ""}`
						: axis.name;
					return html`
            <label title=${labelText}>
              <span>${axis.name}</span>
              <input
                type="number"
                min="0"
                max=${axis.size - 1}
                .value=${String(value)}
                @change=${(e: Event) => {
									const v = Math.max(
										0,
										Math.min(
											axis.size - 1,
											Number((e.target as HTMLInputElement).value),
										),
									);
									this.emitSelectionChange(axis.name, v);
								}}
              />
              <span>/ ${axis.size - 1}</span>
            </label>
          `;
				})}
      </div>
    `;
	}

	private renderPlaybackGroup(
		player: NonNullable<ReturnType<typeof planDimensions>["player"]>,
	) {
		const value = this.selection[player.name] ?? 0;
		return html`
      <div class="group" data-group="playback">
        <button aria-pressed=${this.playing} @click=${() => this.emitPlaybackToggle()}>${this.playing ? "⏸" : "▶"}</button>
        <input
          type="range"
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
