import {
	type AnimationTrack,
	isComplexDtype,
	LAYOUT_PRESET_LABELS,
	LAYOUT_PRESETS,
	type LayoutPreset,
	type LinkPolicy,
	type Links,
	type LoopMode,
	MANIPULATION_TOOL_IDS,
	MEASURE_TOOL_IDS,
	type MouseInput,
	type MouseToolBinding,
	PRIMARY_TOOL_LABELS,
	PRIMARY_TOOL_NAMES,
	type PrimaryToolId,
	primaryToolFor,
	REPRESENTATIONS,
	type Representation,
	type Selection,
	type SlicePosition,
	type VOIRange,
	type VolumeMeta,
} from "@kvaderjs/core";
import { html, LitElement, nothing, type PropertyValues, svg } from "lit";
import { property, state } from "lit/decorators.js";
import { type AxisSelectorSpec, planDimensions } from "./axisControls.js";
import {
	type AxisLinkRow,
	cyclePolicy,
	planCompare,
	toggleLockPolicy,
} from "./compareControls.js";
import {
	type IconName,
	type IconSet,
	type IconSetName,
	icon,
} from "./icons.js";
import {
	assignInput,
	type BindableTool,
	MOUSE_INPUT_LABELS,
	MOUSE_INPUTS,
	toBindingList,
	toInputMap,
} from "./mouseBindingsControls.js";
import { toolbarStyles } from "./styles.js";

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

/** Single-key shortcut for each primary-tool button (every control carries one). */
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

/** A host-supplied toolbar button (`toolbar.extra`). */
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
	/** Take the first volume along, so that their difference stays. */
	together?: boolean;
}

export interface SliceChangeDetail {
	cellId: string;
	index: number;
}

export type ToolbarPosition = "top" | "left" | "floating";
export type ToolbarShape = "square" | "rounded" | "round";
/** `"auto"` is light or dark with the `color-scheme` of the page. */
export type ToolbarThemeName = "auto" | "light" | "graphite" | "teal" | "stone";

/** Your own colours, as any CSS colours. */
export interface ToolbarTheme {
	/** The theme that missing colours come from. Default: `"auto"`. */
	base?: ToolbarThemeName;
	/** The bar and the strip below the images. */
	bar?: string;
	/** Menus and panels. */
	panel?: string;
	/** Borders, and the background of a button under the pointer. */
	line?: string;
	text?: string;
	/** Less important text. */
	textDim?: string;
	/** The active tool, slider handles and the focus outline. */
	accent?: string;
	/** Text and icons on top of `accent`. */
	onAccent?: string;
}

const THEME_PROPERTIES = {
	bar: "--kvader-bar",
	panel: "--kvader-panel",
	line: "--kvader-line",
	text: "--kvader-text",
	textDim: "--kvader-text-dim",
	accent: "--kvader-accent",
	onAccent: "--kvader-on-accent",
} as const satisfies Partial<Record<keyof ToolbarTheme, string>>;

/** A slice view, and where it lies on the stage in percent. */
export interface SliceView extends SlicePosition {
	box: { left: number; top: number; width: number; height: number };
}

const REPRESENTATION_NAMES: Record<
	Representation,
	{ symbol: string; label: string }
> = {
	magnitude: { symbol: "|z|", label: "Magnitude" },
	real: { symbol: "Re", label: "Real" },
	imaginary: { symbol: "Im", label: "Imaginary" },
	phase: { symbol: "φ", label: "Phase" },
	logMagnitude: { symbol: "log|z|", label: "Log magnitude" },
};

const TRACK_LABELS: Record<ExportTrackKind, string> = {
	axis: "Time",
	split: "Divider",
	slice: "Slices",
	orbit: "3D orbit",
};

const POLICY_HINTS: Record<LinkPolicy, string> = {
	linked: "same position",
	offset: "constant difference",
	free: "independent",
};

/** What the bar gives up, one step at a time, until it fits. */
const Fit = {
	full: 0,
	/** Icons without text. */
	noText: 1,
	/** The number fields of the dimensions share one button. */
	oneAxisMenu: 2,
	/** The mouse tools share one button. */
	oneTool: 3,
	/** Only the most used controls stay; the rest move into "More". */
	essentials: 4,
} as const;

/** Properties that change how much room the bar needs. */
const SIZING: (keyof VolumeToolbar)[] = [
	"meta",
	"representation",
	"layout",
	"layouts",
	"has3d",
	"comparisonMeta",
	"extra",
	"groupFilter",
	"position",
	"icons",
];

type MenuId =
	| "layout"
	| "tools"
	| "measure"
	| "signal"
	| "compare"
	| "3d"
	| "export"
	| "more"
	| "axes";

interface MenuItem {
	label: string;
	/** An icon, or the mathematical sign that stands for the item. */
	icon?: IconName;
	symbol?: string;
	key?: string;
	/** Undefined for a plain action. */
	checked?: boolean;
	tool?: PrimaryToolId;
	role?: string;
	value?: string;
	pick: () => void;
}

/** Up to four significant digits, without trailing zeros. */
const short = (value: number): string =>
	Math.abs(value) >= 1000
		? String(Math.round(value))
		: String(Number(value.toPrecision(4)));

const clamp = (value: number, low: number, high: number): number =>
	Math.max(low, Math.min(high, value));

/** What a position stands for, such as "20 ms"; empty when the data does not say. */
function positionLabel(axis: AxisSelectorSpec, index: number): string {
	const label = axis.labels?.[index];
	if (label === undefined) return "";
	return axis.unit ? `${label} ${axis.unit}` : String(label);
}

const read = (e: Event): string =>
	(e.target as HTMLInputElement | HTMLSelectElement).value;

/**
 * The controls around the images: the bar, the sliders of the extra dimensions
 * below, and the slice sliders and values on top of the images. What is shown
 * follows the data: no representation menu for a real volume, no player without
 * a `time` axis, no empty or disabled groups.
 */
export class VolumeToolbar extends LitElement {
	static styles = toolbarStyles;

	@property({ attribute: false }) meta: VolumeMeta | undefined;
	@property({ attribute: false }) selection: Selection = {};
	@property({ attribute: false }) representation: Representation = "magnitude";
	@property({ type: Boolean }) playing = false;
	/** Set by the element during playback when the shown frame's slices are not yet resident. */
	@property({ type: Boolean }) buffering = false;
	@property({ attribute: false }) mouseBindings: MouseToolBinding[] = [];
	@property({ attribute: false }) slices: SliceView[] = [];
	/** The window of the primary side. */
	@property({ attribute: false }) voi: VOIRange | undefined;

	// ─── Motion / export ────────────────────────────────────────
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
	/** Comparison-side selection, for the second slider of an axis under a split. */
	@property({ attribute: false }) comparisonSelection: Selection = {};
	/** How far the second volume is ahead on each axis held at a constant difference. */
	@property({ attribute: false }) axisOffsets: Selection = {};

	// ─── Host-facing configuration (`configureToolbar`) ─────────
	@property({ reflect: true }) position: ToolbarPosition = "top";
	@property({ attribute: false }) theme: ToolbarThemeName | ToolbarTheme =
		"auto";
	@property({ reflect: true }) shape: ToolbarShape = "rounded";
	@property({ attribute: false }) icons: IconSetName | IconSet = "lucide";
	/** A floating bar fades until the pointer or the focus enters it. */
	@property({ type: Boolean, reflect: true, attribute: "auto-hide" })
	autoHide = false;
	/** Window values, slice numbers and orientation letters on the images. */
	@property({ attribute: false }) imageText = true;
	/**
	 * Allow-list of groups the host permits. `null` means every group; otherwise
	 * a group is rendered only when it is in the set *and* its data condition
	 * holds. Set from `<kvader-viewer>.configureToolbar({ groups })`.
	 */
	@property({ attribute: false }) groupFilter: Set<ToolbarGroupName> | null =
		null;
	/** Host-supplied buttons appended to the bar; a click emits `kvader-extra-action`. */
	@property({ attribute: false }) extra: ToolbarExtraButton[] = [];

	/** Whether a group passes the host's `groups` filter. */
	private allow(name: ToolbarGroupName): boolean {
		return !this.groupFilter || this.groupFilter.has(name);
	}

	// ─── Layout / tools / 3D ────────────────────────────────────
	/** Layout presets the host permits. One entry hides the Layout menu entirely. */
	@property({ attribute: false }) layouts: LayoutPreset[] = [...LAYOUT_PRESETS];
	@property({ attribute: false }) layout: LayoutPreset = "single";
	/** Which tool owns the primary mouse button. */
	@property({ attribute: false }) primaryTool: PrimaryToolId = "wwwc";
	/** Set by the element: a measurement is selected, and can be deleted. */
	@property({ attribute: false }) measurementSelected = false;
	/** Set by the element: true when the current layout contains a 3D cell. */
	@property({ type: Boolean }) has3d = false;
	@property({ attribute: false }) presets3d: string[] = [];
	@property({ attribute: false }) preset3d: string | null = null;
	@property({ type: Number }) opacity3d = 1;
	/** Opacity transfer graph control points, `[x, y]` in [0, 1], sorted by x. */
	@property({ attribute: false }) opacityCurve3d: [number, number][] = [
		[0, 0],
		[1, 1],
	];

	// ─── Comparison ──────────────────────────────────────────────
	/** Set by the element once a comparison source is attached; absent means "no compare available". */
	@property({ attribute: false }) comparisonMeta: VolumeMeta | undefined;
	@property({ attribute: false }) links: Links | undefined;
	@property({ type: Boolean }) compareActive = false;

	// ─── Own state ───────────────────────────────────────────────
	@state() private fit: number = Fit.full;
	@state() private openMenu: MenuId | null = null;
	private sizeObserver: ResizeObserver | null = null;

	connectedCallback(): void {
		super.connectedCallback();
		this.sizeObserver = new ResizeObserver(() => {
			this.fit = Fit.full;
		});
		// This element has no box of its own; the one around it has.
		if (this.parentElement) this.sizeObserver.observe(this.parentElement);
		window.addEventListener("scroll", this.placeOpenPanel, true);
		window.addEventListener("resize", this.placeOpenPanel);
	}

	disconnectedCallback(): void {
		super.disconnectedCallback();
		this.sizeObserver?.disconnect();
		window.removeEventListener("scroll", this.placeOpenPanel, true);
		window.removeEventListener("resize", this.placeOpenPanel);
	}

	protected willUpdate(changed: PropertyValues): void {
		if (SIZING.some((name) => changed.has(name))) this.fit = Fit.full;
		if (changed.has("theme")) this.applyTheme();
	}

	private applyTheme(): void {
		const { theme } = this;
		const own: ToolbarTheme =
			typeof theme === "string" ? { base: theme } : theme;
		this.setAttribute("theme", own.base ?? "auto");
		for (const [key, name] of Object.entries(THEME_PROPERTIES)) {
			const color = own[key as keyof typeof THEME_PROPERTIES];
			if (color) this.style.setProperty(name, color);
			else this.style.removeProperty(name);
		}
	}

	protected updated(): void {
		const bar = this.renderRoot.querySelector<HTMLElement>(".bar");
		if (!bar) return;
		const tooLong =
			this.position === "left"
				? bar.scrollHeight > bar.clientHeight + 1
				: bar.scrollWidth > bar.clientWidth + 1;
		if (tooLong && this.fit < Fit.essentials) this.fit++;
		// One stop for the Tab key; the arrow keys move within the bar.
		const buttons = this.barButtons();
		const current = buttons.find((b) => b.tabIndex === 0) ?? buttons[0];
		for (const b of buttons) b.tabIndex = b === current ? 0 : -1;
	}

	private barButtons(): HTMLButtonElement[] {
		return [
			...this.renderRoot.querySelectorAll<HTMLButtonElement>(".bar .button"),
		].filter((b) => !b.disabled && !b.closest(".panel"));
	}

	/**
	 * Every control on the bar reports through this one dispatcher: same
	 * `bubbles`/`composed` shape for all of them, so a control's handler is the
	 * event name plus its detail and nothing else. The three properties the bar
	 * owns locally (bindings, fps, loop) write themselves before emitting — that
	 * echo is the only reason a control needs more than a bare `emit`.
	 */
	private emit<T>(type: string, detail: T): void {
		this.dispatchEvent(
			new CustomEvent<T>(type, { detail, bubbles: true, composed: true }),
		);
	}

	private emitBindingChange(bindings: MouseToolBinding[]): void {
		this.mouseBindings = bindings;
		this.emit<MouseToolBinding[]>("kvader-binding-change", bindings);
	}

	private emitFpsChange(fps: number): void {
		this.fps = fps;
		this.emit<number>("kvader-fps-change", fps);
	}

	private emitLoopChange(loop: LoopMode): void {
		this.loop = loop;
		this.emit<LoopMode>("kvader-loop-change", loop);
	}

	/** One axis index changed: the event carries the whole selection, not a delta. */
	private emitSelection(name: string, value: number): void {
		this.emit<Selection>("kvader-selection-change", {
			...this.selection,
			[name]: value,
		});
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
		this.emit<RecordDetail>("kvader-record", {
			track,
			format: this.exportFormat,
		});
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
		if (!this.meta) return nothing;
		return html`
      <div
        class="bar"
        data-role="bar"
        role="toolbar"
        aria-label="Viewer tools"
        aria-orientation=${this.position === "left" ? "vertical" : "horizontal"}
        @keydown=${this.onBarKeydown}
      >
        ${this.renderBar(this.meta)}
      </div>
      ${this.slices.map((s, i) => this.renderSlice(s, i === 0))}
      ${this.renderStrip(this.meta)}
    `;
	}

	private renderBar(meta: VolumeMeta) {
		const roomy = this.fit < Fit.essentials;
		const { selectors } = planDimensions(meta);
		const show = (
			name: ToolbarGroupName,
			applies: boolean,
			draw: () => unknown,
		): unknown =>
			applies && this.allow(name)
				? html`<div class="group" data-group=${name}>${draw()}</div>`
				: nothing;
		return html`
      ${show("layout", this.layouts.length > 1, () => this.renderLayoutMenu())}
      ${show("manipulation", true, () => this.renderManipulation())}
      ${show("measure", true, () => this.renderMeasureMenu())}
      ${show("signal", isComplexDtype(meta.dtype), () => this.renderSignalMenu())}
      ${show("dimensions", selectors.length > 0, () => this.renderAxes(selectors))}
      ${roomy ? this.renderOptionalMenus(show) : nothing}
      <span class="spacer"></span>
      ${roomy ? show("extra", this.extra.length > 0, () => this.renderExtra()) : nothing}
      ${show("output", true, () => html`${roomy ? this.renderReset() : nothing}${this.renderExportMenu()}`)}
      ${this.hasMore(roomy) ? this.renderMoreMenu(roomy) : nothing}
    `;
	}

	private renderOptionalMenus(
		show: (
			name: ToolbarGroupName,
			applies: boolean,
			draw: () => unknown,
		) => unknown,
	) {
		return html`
      ${show("compare", !!this.comparisonMeta, () =>
				this.renderMenu({
					id: "compare",
					icon: "compare",
					label: "Compare",
					text: "Compare",
					pressed: this.compareActive,
					content: this.renderCompareSection(),
				}),
			)}
      ${show("3d", this.has3d, () =>
				this.renderMenu({
					id: "3d",
					icon: "cube",
					label: "3D display",
					text: "3D",
					content: this.render3dSection(),
				}),
			)}
    `;
	}

	// ─── Buttons and menus ───────────────────────────────────────

	private icon(name: IconName, size?: number) {
		return icon(this.icons, name, size);
	}

	/**
	 * A button that opens a panel: a list of `items` (an ARIA menu) or any other
	 * `content` (a dialog). The browser's popover does the rest: it is drawn
	 * above everything, and closes on Escape or a click elsewhere.
	 */
	private renderMenu(menu: {
		id: MenuId;
		icon?: IconName;
		symbol?: string;
		label: string;
		/** Shown beside the icon while there is room. */
		text?: string;
		pressed?: boolean;
		items?: MenuItem[];
		content?: unknown;
	}) {
		const { id, label, items } = menu;
		const open = this.openMenu === id;
		const text = this.fit === Fit.full && this.position !== "left" && menu.text;
		return html`
      <button
        type="button"
        class="button ${this.position === "left" ? "" : "wide"}"
        data-menu=${id}
        popovertarget=${`menu-${id}`}
        aria-haspopup=${items ? "menu" : "dialog"}
        aria-expanded=${open}
        aria-label=${label}
        aria-pressed=${menu.pressed ?? nothing}
        title=${label}
        ?data-open=${open}
      >
        ${menu.symbol ? html`<span class="symbol" data-symbol=${menu.symbol}></span>` : nothing}
        ${menu.icon ? this.icon(menu.icon) : nothing}
        ${text ? html`<span>${text}</span>` : nothing}
        ${this.position === "left" || this.fit >= Fit.oneTool ? nothing : this.icon("down", 12)}
      </button>
      <div
        popover
        class="panel"
        id=${`menu-${id}`}
        data-role=${`${id}-menu`}
        role=${items ? "menu" : "dialog"}
        aria-label=${label}
        @beforetoggle=${(e: ToggleEvent) => {
					const panel = e.currentTarget as HTMLElement;
					if (e.newState !== "open") {
						this.returnFocus(panel);
						return;
					}
					// Open, and still not painted, by the next frame.
					requestAnimationFrame(() => {
						this.placePanel(panel);
						panel
							.querySelector<HTMLElement>(
								'[aria-checked="true"], [role="menuitem"]',
							)
							?.focus();
					});
				}}
        @toggle=${(e: ToggleEvent) => {
					if (e.newState === "open") this.openMenu = id;
					else if (this.openMenu === id) this.openMenu = null;
				}}
        @keydown=${items ? this.onMenuKeydown : nothing}
      >
        ${items ? items.map((item) => this.renderItem(item)) : menu.content}
      </div>
    `;
	}

	private renderItem(item: MenuItem) {
		const radio = item.checked !== undefined;
		return html`
      <button
        type="button"
        class="item"
        role=${radio ? "menuitemradio" : "menuitem"}
        tabindex="-1"
        aria-checked=${item.checked ?? nothing}
        aria-keyshortcuts=${item.key ?? nothing}
        data-tool=${item.tool ?? nothing}
        data-role=${item.role ?? nothing}
        data-value=${item.value ?? nothing}
        @click=${() => {
					this.closeMenu();
					item.pick();
				}}
      >
        ${item.symbol ? html`<span class="symbol" data-symbol=${item.symbol}></span>` : nothing}
        ${item.icon ? this.icon(item.icon) : nothing}
        <span class="name">${item.label}</span>
        ${item.key ? html`<kbd aria-hidden="true">${item.key}</kbd>` : nothing}
        ${radio ? html`<span class="mark">${item.checked ? this.icon("check", 16) : nothing}</span>` : nothing}
      </button>
    `;
	}

	private readonly closeMenu = (): void => {
		this.renderRoot
			.querySelector<HTMLElement>(".panel:popover-open")
			?.hidePopover();
	};

	/** The focus goes back to the button, not lost with the closing panel. */
	private returnFocus(panel: HTMLElement): void {
		if (!panel.contains(this.shadowRoot?.activeElement ?? null)) return;
		this.renderRoot
			.querySelector<HTMLElement>(`[popovertarget="${panel.id}"]`)
			?.focus();
	}

	private readonly placeOpenPanel = (): void => {
		const panel = this.renderRoot.querySelector<HTMLElement>(
			".panel:popover-open",
		);
		if (panel) this.placePanel(panel);
	};

	/** Beside its button, on the side with room, and never outside the window. */
	private placePanel(panel: HTMLElement): void {
		const button = this.renderRoot.querySelector(
			`[popovertarget="${panel.id}"]`,
		);
		if (!button || !panel.matches(":popover-open")) return;
		const b = button.getBoundingClientRect();
		const p = panel.getBoundingClientRect();
		const beside = this.position === "left";
		const below = beside ? b.top : b.bottom + 6;
		const top =
			below + p.height + 8 > window.innerHeight && !beside
				? b.top - 6 - p.height
				: below;
		const left = beside ? b.right + 10 : b.left;
		panel.style.top = `${clamp(top, 8, Math.max(8, window.innerHeight - p.height - 8))}px`;
		panel.style.left = `${clamp(left, 8, Math.max(8, window.innerWidth - p.width - 8))}px`;
	}

	/** Move the focus along `buttons` with the arrow keys, Home and End. */
	private moveFocus(buttons: HTMLElement[], e: KeyboardEvent): void {
		const at = buttons.indexOf(e.target as HTMLElement);
		if (at < 0) return;
		const last = buttons.length - 1;
		const to = {
			ArrowRight: at === last ? 0 : at + 1,
			ArrowDown: at === last ? 0 : at + 1,
			ArrowLeft: at === 0 ? last : at - 1,
			ArrowUp: at === 0 ? last : at - 1,
			Home: 0,
			End: last,
		}[e.key];
		if (to === undefined) return;
		e.preventDefault();
		buttons[to]?.focus();
	}

	private onBarKeydown(e: KeyboardEvent): void {
		const buttons = this.barButtons();
		this.moveFocus(buttons, e);
		const focused = this.shadowRoot?.activeElement;
		if (!buttons.includes(focused as HTMLButtonElement)) return;
		for (const b of buttons) b.tabIndex = b === focused ? 0 : -1;
	}

	private onMenuKeydown(e: KeyboardEvent): void {
		const menu = e.currentTarget as HTMLElement;
		this.moveFocus([...menu.querySelectorAll<HTMLElement>(".item")], e);
	}

	// ─── The bar ─────────────────────────────────────────────────

	private renderLayoutMenu() {
		return this.renderMenu({
			id: "layout",
			icon: "layout",
			label: `Layout: ${LAYOUT_PRESET_LABELS[this.layout]}`,
			text: LAYOUT_PRESET_LABELS[this.layout],
			items: this.layouts.map((l) => ({
				label: LAYOUT_PRESET_LABELS[l],
				checked: l === this.layout,
				value: l,
				pick: () => this.emit<LayoutPreset>("kvader-layout-change", l),
			})),
		});
	}

	private toolItem(id: PrimaryToolId): MenuItem {
		return {
			label: PRIMARY_TOOL_LABELS[id],
			icon: id,
			key: PRIMARY_TOOL_SHORTCUTS[id],
			checked: this.primaryTool === id,
			tool: id,
			pick: () => this.emit<PrimaryToolId>("kvader-tool-change", id),
		};
	}

	private renderManipulation() {
		const ids: readonly PrimaryToolId[] = MANIPULATION_TOOL_IDS;
		if (this.fit >= Fit.oneTool) {
			const active = ids.find((id) => id === this.primaryTool);
			return this.renderMenu({
				id: "tools",
				icon: active ?? "wwwc",
				label: active ? `Mouse: ${PRIMARY_TOOL_LABELS[active]}` : "Mouse",
				pressed: !!active,
				items: ids.map((id) => this.toolItem(id)),
			});
		}
		return ids.map((id) => {
			const key = PRIMARY_TOOL_SHORTCUTS[id];
			return this.renderButton({
				icon: id,
				label: PRIMARY_TOOL_LABELS[id],
				key,
				tool: id,
				pressed: this.primaryTool === id,
				pick: () => this.emit<PrimaryToolId>("kvader-tool-change", id),
			});
		});
	}

	private renderButton(button: {
		icon: IconName;
		label: string;
		key?: string;
		tool?: PrimaryToolId;
		role?: string;
		pressed?: boolean;
		pick: () => void;
	}) {
		const { label, key } = button;
		return html`
      <button
        type="button"
        class="button"
        data-tool=${button.tool ?? nothing}
        data-role=${button.role ?? nothing}
        aria-label=${label}
        aria-pressed=${button.pressed ?? nothing}
        aria-keyshortcuts=${key ?? nothing}
        title=${key ? `${label} (${key.toUpperCase()})` : label}
        @click=${button.pick}
      >
        ${this.icon(button.icon)}
      </button>
    `;
	}

	/** The measuring tool used last, which the button keeps showing. */
	private lastMeasure: PrimaryToolId = MEASURE_TOOL_IDS[0];

	private renderMeasureMenu() {
		const ids: readonly PrimaryToolId[] = MEASURE_TOOL_IDS;
		const active = ids.includes(this.primaryTool);
		if (active) this.lastMeasure = this.primaryTool;
		return this.renderMenu({
			id: "measure",
			icon: this.lastMeasure,
			label: active
				? `Measure: ${PRIMARY_TOOL_LABELS[this.primaryTool]}`
				: "Measure",
			pressed: active,
			items: [
				...ids.map((id) => this.toolItem(id)),
				...(this.measurementSelected
					? [
							{
								label: "Delete selected measurement",
								icon: "delete" as const,
								key: "Del",
								role: "delete-measurement",
								pick: () =>
									this.emit<void>("kvader-delete-measurement", undefined),
							},
						]
					: []),
				{
					label: "Delete all measurements",
					icon: "delete",
					role: "clear-measurements",
					pick: () => this.emit<void>("kvader-clear-measurements", undefined),
				},
			],
		});
	}

	private renderSignalMenu() {
		const { symbol, label } = REPRESENTATION_NAMES[this.representation];
		return this.renderMenu({
			id: "signal",
			symbol,
			label: `Representation: ${label}`,
			text: label,
			items: REPRESENTATIONS.map((r) => ({
				...REPRESENTATION_NAMES[r],
				checked: r === this.representation,
				value: r,
				pick: () =>
					this.emit<Representation>("kvader-representation-change", r),
			})),
		});
	}

	private renderReset() {
		return this.renderButton({
			icon: "reset",
			label: "Reset view",
			key: OUTPUT_SHORTCUTS.reset,
			role: "reset",
			pick: () => this.emit<void>("kvader-reset-view", undefined),
		});
	}

	/**
	 * Host-supplied buttons (`toolbar.extra`): a viewer embedded in a
	 * larger product extends the one control surface rather than rebuilding it.
	 */
	private renderExtra(className = "button wide") {
		return this.extra.map(
			(b) => html`
        <button
          type="button"
          class=${className}
          data-role=${b.id}
          data-extra=${b.id}
          title=${b.title ?? b.label}${b.key ? ` (${b.key.toUpperCase()})` : ""}
          aria-label=${b.label}
          aria-keyshortcuts=${b.key ?? nothing}
          @click=${() => this.emit<string>("kvader-extra-action", b.id)}
        >${b.label}</button>
      `,
		);
	}

	/** A host that asks for a few groups only gets no menu that belongs to none of them. */
	private hasMore(roomy: boolean): boolean {
		if (!this.groupFilter || this.allow("bindings")) return true;
		return !roomy && (this.allow("output") || this.allow("extra"));
	}

	/** Settings that are rarely touched, and whatever did not fit on the bar. */
	private renderMoreMenu(roomy: boolean) {
		const section = (
			name: ToolbarGroupName,
			applies: boolean,
			draw: () => unknown,
		): unknown =>
			applies && this.allow(name)
				? html`<div data-group=${name}>${draw()}</div>`
				: nothing;
		const player = this.meta && planDimensions(this.meta).player;
		return this.renderMenu({
			id: "more",
			icon: "more",
			label: "More",
			content: html`
        ${
					roomy
						? nothing
						: html`
              ${this.allow("output") ? html`<div class="section"><button type="button" class="action" data-role="reset" @click=${() => this.emit<void>("kvader-reset-view", undefined)}>Reset view</button></div>` : nothing}
              ${section("extra", this.extra.length > 0, () => html`<div class="section">${this.renderExtra("action")}</div>`)}
              ${section("compare", !!this.comparisonMeta, () => this.renderCompareSection())}
              ${section("3d", this.has3d, () => this.render3dSection())}
            `
				}
        ${player && this.allow("playback") ? this.renderPlaybackSection() : nothing}
        ${section("bindings", true, () => this.renderBindingsSection())}
        <div class="section">
          <label class="field start">
            <input
              type="checkbox"
              data-role="image-text"
              .checked=${this.imageText}
              @change=${(e: Event) => this.emit<boolean>("kvader-image-text-change", (e.target as HTMLInputElement).checked)}
            />
            <span>Show text on the images</span>
          </label>
          ${this.renderShortcuts()}
        </div>
      `,
		});
	}

	private renderShortcuts() {
		const rows: [string, string][] = [
			...Object.entries(PRIMARY_TOOL_SHORTCUTS).map(
				([id, key]): [string, string] => [
					PRIMARY_TOOL_LABELS[id as PrimaryToolId],
					key,
				],
			),
			["Previous slice", "↑"],
			["Next slice", "↓"],
			["Delete the selected measurement", "Del"],
			["Reset view", OUTPUT_SHORTCUTS.reset],
			["Save image", OUTPUT_SHORTCUTS["save-image"]],
			["Play or pause", OUTPUT_SHORTCUTS.play],
			...this.extra.flatMap((b): [string, string][] =>
				b.key ? [[b.label, b.key]] : [],
			),
		];
		return html`
      <details>
        <summary>Keyboard shortcuts</summary>
        <dl>
          ${rows.map(([label, key]) => html`<dt>${label}</dt><dd><kbd>${key}</kbd></dd>`)}
        </dl>
      </details>
    `;
	}

	private renderPlaybackSection() {
		return html`
      <div class="section">
        <h3>Playback</h3>
        <label class="field">
          <span>Frames per second</span>
          <input
            type="number"
            aria-label="Frames per second"
            min="1"
            max="60"
            .value=${String(this.fps)}
            @change=${(e: Event) => this.emitFpsChange(clamp(Number(read(e)) || 10, 1, 60))}
          />
        </label>
        <label class="field">
          <span>At the end</span>
          <select
            aria-label="Loop mode"
            .value=${this.loop}
            @change=${(e: Event) => this.emitLoopChange(read(e) as LoopMode)}
          >
            <option value="wrap" ?selected=${this.loop === "wrap"}>Start again</option>
            <option value="pingpong" ?selected=${this.loop === "pingpong"}>Go back and forth</option>
            <option value="once" ?selected=${this.loop === "once"}>Stop</option>
          </select>
        </label>
      </div>
    `;
	}

	private renderBindingsSection() {
		const map = toInputMap(this.mouseBindings);
		return html`
      <div class="section">
        <h3>Mouse</h3>
        ${MOUSE_INPUTS.map((input: MouseInput) => this.renderBinding(map, input))}
      </div>
    `;
	}

	/** The left button always carries the chosen tool, which can be a measurement. */
	private renderBinding(map: ReturnType<typeof toInputMap>, input: MouseInput) {
		const left = input === "left";
		const chosen = left ? this.primaryTool : primaryToolFor(map[input]);
		const ids: PrimaryToolId[] = [...MANIPULATION_TOOL_IDS];
		if (!ids.includes(chosen)) ids.push(chosen);
		return html`
      <label class="field" data-input=${input}>
        <span>${MOUSE_INPUT_LABELS[input]}</span>
        <select
          aria-label=${`${MOUSE_INPUT_LABELS[input]} tool`}
          .value=${chosen}
          @change=${(e: Event) => {
						const id = read(e) as PrimaryToolId;
						const tool = PRIMARY_TOOL_NAMES[id] as BindableTool;
						this.emitBindingChange(
							toBindingList(assignInput(map, input, tool)),
						);
						if (left) this.emit<PrimaryToolId>("kvader-tool-change", id);
					}}
        >
          ${ids.map(
						(id) =>
							html`<option value=${id} ?selected=${id === chosen}>${PRIMARY_TOOL_LABELS[id]}</option>`,
					)}
        </select>
      </label>
    `;
	}

	// ─── Comparison ──────────────────────────────────────────────

	private renderCompareSection() {
		return html`
      <div class="section">
        <label class="field start">
          <input
            type="checkbox"
            data-role="compare"
            .checked=${this.compareActive}
            @change=${() => this.emit<boolean>("kvader-compare-toggle", !this.compareActive)}
          />
          <span>Show both volumes</span>
        </label>
        ${
					this.compareActive
						? html`
              ${this.renderLock("camera", "Move together", "Pan, zoom and slice position")}
              ${this.renderLock("voi", "Same window changes", "Window and level")}
              ${this.axisLinks().map((link) => this.renderAxisLink(link))}
            `
						: nothing
				}
      </div>
    `;
	}

	/**
	 * Camera and window are linked or not. A link keeps the difference there was
	 * when it was made, and "Align" removes that difference.
	 */
	private renderLock(prop: "camera" | "voi", label: string, hint: string) {
		const policy = this.links?.[prop] ?? "offset";
		const linked = policy !== "free";
		return html`
      <div class="field">
        <label class="field start grow" title=${hint}>
          <input
            type="checkbox"
            data-link=${prop}
            data-policy=${policy}
            .checked=${linked}
            @change=${() =>
							this.emit<LinkChangeDetail>("kvader-link-change", {
								prop,
								policy: toggleLockPolicy(policy),
							})}
          />
          <span>${label}</span>
        </label>
        <button
          type="button"
          class="action"
          data-align=${prop}
          title="Remove the difference between the two sides"
          ?disabled=${!linked}
          @click=${() => this.emit<ClearDiffDetail>("kvader-clear-diff", prop)}
        >Align</button>
      </div>
    `;
	}

	// ─── Time, slices and values ────────────────────────

	/** A slim track with a flat handle that carries the position, counted from 1. */
	private renderTrack(track: {
		label: string;
		role: string;
		index: number;
		count: number;
		/** What the position stands for, such as "20 ms". */
		named?: string;
		pick: (index: number) => void;
	}) {
		const { index, count, named } = track;
		return html`
      <div
        class="track"
        style=${`--at:${count > 1 ? index / (count - 1) : 0}`}
      >
        <input
          type="range"
          data-role=${track.role}
          aria-label=${track.label}
          aria-valuetext=${`${index + 1} of ${count}${named ? `, ${named}` : ""}`}
          min="0"
          max=${count - 1}
          .value=${String(index)}
          @input=${(e: Event) => track.pick(Number(read(e)))}
        />
        <span class="handle" aria-hidden="true">${index + 1}</span>
      </div>
    `;
	}

	/** Names the slice of one view, with buttons for whoever has no mouse wheel. */
	private renderSlice(slice: SliceView, first: boolean) {
		const { box, index, count, view } = slice;
		return html`
      <div
        class="over"
        data-view=${view}
        style=${`left:${box.left}%;top:${box.top}%;width:${box.width}%;height:${box.height}%`}
      >
        ${first && this.voi && this.imageText ? this.renderWindow(this.voi) : nothing}
        <div class="slice">
          ${this.imageText ? html`<span data-role="slice">${view} ${index + 1} / ${count}</span>` : nothing}
          ${
						count > 1 && this.allow("dimensions")
							? html`
                ${this.renderStep(slice, -1)}
                ${this.renderStep(slice, 1)}
              `
							: nothing
					}
        </div>
      </div>
    `;
	}

	/** Down is the next slice, as it is for the mouse wheel and the arrow keys. */
	private renderStep(slice: SliceView, by: 1 | -1) {
		const { cellId, view, index, count } = slice;
		const label = `${by > 0 ? "Next" : "Previous"} ${view} slice`;
		const atEnd = index === (by > 0 ? count - 1 : 0);
		return html`
      <button
        type="button"
        class="step ${by > 0 ? "" : "up"}"
        aria-label=${label}
        aria-disabled=${atEnd}
        title=${label}
        @pointerdown=${(e: PointerEvent) => {
					if (e.button === 0) this.holdStep(cellId, by);
				}}
        @click=${(e: MouseEvent) => {
					// A press of the pointer has already been handled.
					if (e.detail === 0) this.stepSlice(cellId, by);
				}}
      >
        ${this.icon("down", 14)}
      </button>
    `;
	}

	/** Move one view by a number of slices, stopping at the ends. */
	stepSlice(cellId: string, by: number): void {
		const slice = this.slices.find((s) => s.cellId === cellId);
		if (!slice) return;
		const index = clamp(slice.index + by, 0, slice.count - 1);
		if (index === slice.index) return;
		this.emit<SliceChangeDetail>("kvader-slice-change", { cellId, index });
	}

	/** Step once, and keep stepping while the button is held down. */
	private holdStep(cellId: string, by: number): void {
		this.stepSlice(cellId, by);
		let timer = setTimeout(() => {
			timer = setInterval(() => this.stepSlice(cellId, by), 80);
		}, 400);
		const stop = () => {
			clearInterval(timer);
			window.removeEventListener("pointerup", stop, true);
			window.removeEventListener("pointercancel", stop, true);
			window.removeEventListener("blur", stop);
		};
		window.addEventListener("pointerup", stop, true);
		window.addEventListener("pointercancel", stop, true);
		window.addEventListener("blur", stop);
	}

	private renderWindow({ lower, upper }: VOIRange) {
		return html`
      <div class="window" data-role="window">
        W ${short(upper - lower)} &nbsp;L ${short((upper + lower) / 2)}
      </div>
    `;
	}

	// ─── The extra dimensions ────────────────────────────────────

	/** Time, along the lower edge of the images. */
	private renderStrip(meta: VolumeMeta) {
		const { player } = planDimensions(meta);
		if (!player || !this.allow("playback")) return nothing;
		const { name } = player;
		const link = this.axisLinks().find((l) => l.name === name);
		const second = this.comparisonAxis(link);
		const row = (
			axis: AxisSelectorSpec,
			role: string,
			label: string,
			index: number,
			pick: (index: number) => void,
		) =>
			this.renderTrack({
				label,
				role,
				index,
				count: axis.size,
				named: positionLabel(axis, index),
				pick,
			});
		const index = this.selection[name] ?? 0;
		return html`
      <div class="strip" data-group="playback">
        ${this.renderPlayButton()}
        <div class="tracks">
          <span>${second ? `${name} A` : name}</span>
          ${row(player, "frame", `${name} index`, index, (to) => this.emitSelection(name, to))}
          <span class="value">${positionLabel(player, index) || `/ ${player.size}`}</span>
          ${
						second
							? html`
                <span>${name} B</span>
                ${row(second, "comparison-frame", `Comparison ${name}`, this.comparisonSelection[name] ?? 0, (to) => this.emitComparison(name, to, link?.policy === "offset"))}
                <span class="value">${positionLabel(second, this.comparisonSelection[name] ?? 0) || `/ ${second.size}`}</span>
              `
							: nothing
					}
        </div>
        ${
					this.buffering
						? html`<span class="buffering" data-role="buffering" role="img" aria-label="Loading" title="Waiting for frames to load"></span>`
						: nothing
				}
      </div>
    `;
	}

	private renderPlayButton() {
		return this.renderButton({
			icon: this.playing ? "pause" : "play",
			label: this.playing ? "Pause" : "Play",
			key: OUTPUT_SHORTCUTS.play,
			role: "play",
			pick: () => this.emit<boolean>("kvader-playback-toggle", !this.playing),
		});
	}

	/** Every other dimension: a number field on the bar, or in a menu when there are too many. */
	private renderAxes(axes: AxisSelectorSpec[]) {
		const fields = axes.map((axis) =>
			this.renderAxisField({
				axis,
				label: `${axis.name} index`,
				index: this.selection[axis.name] ?? 0,
				pick: (index) => this.emitSelection(axis.name, index),
			}),
		);
		if (this.position !== "left" && this.fit < Fit.oneAxisMenu) return fields;
		const summary = axes
			.map((a) => `${a.name} ${(this.selection[a.name] ?? 0) + 1}`)
			.join(", ");
		return this.renderMenu({
			id: "axes",
			icon: "axes",
			label: `Dimensions: ${summary}`,
			content: html`<div class="section">${fields}</div>`,
		});
	}

	private renderAxisField(field: {
		axis: AxisSelectorSpec;
		label: string;
		index: number;
		comparison?: boolean;
		pick: (index: number) => void;
	}) {
		const { axis, index, comparison } = field;
		const named = positionLabel(axis, index);
		return html`
      <label class="field axis" title=${named || nothing}>
        <span>${comparison ? "B" : axis.name}</span>
        ${this.renderNumber({
					label: named ? `${field.label}, ${named}` : field.label,
					role: comparison ? "comparison-axis" : "axis",
					axis: axis.name,
					index,
					count: axis.size,
					pick: field.pick,
				})}
      </label>
    `;
	}

	/** A position, counted from 1. */
	private renderNumber(field: {
		label: string;
		role: string;
		axis?: string;
		index: number;
		count: number;
		pick: (index: number) => void;
	}) {
		const { index, count, pick, ...rest } = field;
		return this.renderInteger({
			...rest,
			value: index + 1,
			min: 1,
			max: count,
			of: count,
			pick: (position) => pick(position - 1),
		});
	}

	/** A number out of range is marked, and gone when the field loses the focus. */
	private renderInteger(field: {
		label: string;
		role: string;
		axis?: string;
		value: number;
		min: number;
		max: number;
		of?: number;
		pick: (value: number) => void;
	}) {
		const { value, min, max, of } = field;
		return html`
      <span class="number">
        <input
          type="number"
          data-role=${field.role}
          data-axis=${field.axis ?? nothing}
          aria-label=${field.label}
          min=${min}
          max=${max}
          .value=${String(value)}
          @change=${(e: Event) => {
						const input = e.target as HTMLInputElement;
						const next = input.valueAsNumber;
						const valid = Number.isInteger(next) && next >= min && next <= max;
						input.ariaInvalid = valid ? null : "true";
						if (valid) field.pick(next);
					}}
          @blur=${(e: Event) => {
						const input = e.target as HTMLInputElement;
						if (!input.ariaInvalid) return;
						input.ariaInvalid = null;
						input.value = String(value);
					}}
        />
        ${of === undefined ? nothing : html`<span class="of">/ ${of}</span>`}
      </span>
    `;
	}

	/** How each axis of the two volumes is linked; empty without a comparison. */
	private axisLinks(): AxisLinkRow[] {
		if (!this.compareActive || !this.meta || !this.comparisonMeta) return [];
		if (!this.links || !this.allow("compare")) return [];
		return planCompare(this.meta, this.comparisonMeta, this.links).axes;
	}

	/** The axis of the second volume, unless it only repeats the first. */
	private comparisonAxis(
		link: AxisLinkRow | undefined,
	): AxisSelectorSpec | undefined {
		if (!link || link.policy === "linked") return undefined;
		return this.comparisonMeta?.extra.find((d) => d.name === link.name);
	}

	/** One axis in the Compare panel: how B follows A, and where B stands. */
	private renderAxisLink(link: AxisLinkRow) {
		const { name, policy, linkable } = link;
		const axis = this.comparisonAxis(link);
		const difference = this.axisOffsets[name] ?? 0;
		const hint = linkable
			? `B follows A in ${name}: ${POLICY_HINTS[policy]}`
			: `${name} is on one side only`;
		return html`
      <div class="field">
        <button
          type="button"
          class="button wide"
          data-link=${name}
          data-policy=${policy}
          aria-label=${hint}
          title=${hint}
          ?disabled=${!linkable}
          @click=${() =>
						this.emit<LinkChangeDetail>("kvader-link-change", {
							prop: { axis: name },
							policy: cyclePolicy(policy),
						})}
        >
          ${this.icon(policy === "free" ? "unlink" : "link")}
          <span>${name}: ${linkable ? POLICY_HINTS[policy] : "one side only"}</span>
        </button>
        ${
					axis && policy === "offset"
						? this.renderDifference(axis, difference)
						: nothing
				}
        ${
					axis && policy === "free"
						? this.renderAxisField({
								axis,
								label: `Comparison ${name} index`,
								index: this.comparisonSelection[name] ?? 0,
								comparison: true,
								pick: (index) => this.emitComparison(name, index),
							})
						: nothing
				}
        <button
          type="button"
          class="action"
          data-align=${name}
          title="Remove the difference between the two sides"
          ?disabled=${!linkable || policy !== "offset" || difference === 0}
          @click=${() => this.emit<ClearDiffDetail>("kvader-clear-diff", { axis: name })}
        >Align</button>
      </div>
    `;
	}

	/** The constant difference itself. B can only go where it has a position. */
	private renderDifference(axis: AxisSelectorSpec, difference: number) {
		const { name, size } = axis;
		const at = this.selection[name] ?? 0;
		const label = `${name} difference, B minus A`;
		return html`
      <label class="field axis" title=${label}>
        <span>B − A</span>
        ${this.renderInteger({
					label,
					role: "comparison-offset",
					axis: name,
					value: difference,
					min: -at,
					max: size - 1 - at,
					pick: (by) => this.emitComparison(name, at + by),
				})}
      </label>
    `;
	}

	private emitComparison(name: string, value: number, together = false): void {
		this.emit<ComparisonSelectionDetail>("kvader-comparison-selection-change", {
			name,
			value,
			together,
		});
	}

	// ─── 3D ──────────────────────────────────────────────────────

	/** log10-scaled position for the opacity slider: p in [-2, log10(2)] maps to opacity in [0.01, 2]. */
	private static readonly ALPHA_LOG_MIN = -2;
	private static readonly ALPHA_LOG_MAX = Math.log10(2);

	private render3dSection() {
		return html`
      <div class="section">
        <label class="field">
          <span>Preset</span>
          <select
            aria-label="3D preset"
            data-role="preset"
            .value=${this.preset3d ?? ""}
            @change=${(e: Event) => this.emit<string>("kvader-preset-change", read(e))}
          >
            ${this.preset3d === null ? html`<option value="" selected>Automatic</option>` : nothing}
            ${this.presets3d.map(
							(p) =>
								html`<option value=${p} ?selected=${p === this.preset3d}>${p}</option>`,
						)}
          </select>
        </label>
        <label class="field">
          <span>Opacity</span>
          <input
            type="range"
            aria-label="3D opacity"
            aria-valuetext=${this.opacity3d.toFixed(2)}
            data-role="opacity"
            min=${VolumeToolbar.ALPHA_LOG_MIN}
            max=${VolumeToolbar.ALPHA_LOG_MAX}
            step="0.01"
            .value=${String(Math.log10(Math.max(0.01, this.opacity3d)))}
            @input=${(e: Event) => this.emit<number>("kvader-opacity-change", 10 ** Number(read(e)))}
          />
          <span class="value">${this.opacity3d.toFixed(2)}</span>
        </label>
        ${this.renderOpacityGraph()}
      </div>
    `;
	}

	private draggedPoint: number | null = null;
	/** When a click last added a point, so that its double-click keeps it. */
	private pointAdded = 0;

	private setCurve(points: [number, number][]): void {
		this.opacityCurve3d = points;
		this.emit<[number, number][]>("kvader-opacity-curve-change", points);
	}

	/** Move one point of the opacity graph. The ends keep their x, and points never pass each other. */
	private movePoint(i: number, x: number, y: number): void {
		const points = this.opacityCurve3d;
		const [before, after] = [points[i - 1], points[i + 1]];
		const gap = 0.002;
		const moved: [number, number] = [
			before && after
				? clamp(x, before[0] + gap, after[0] - gap)
				: points[i][0],
			clamp(y, 0, 1),
		];
		this.setCurve(points.map((p, j) => (j === i ? moved : p)));
	}

	/** Returns where the new point is in the list: always between the two ends. */
	private addPoint(x: number, y: number): number {
		const points = [...this.opacityCurve3d];
		const after = points.findIndex(([px]) => px > x);
		const i = after < 0 ? points.length - 1 : Math.max(1, after);
		points.splice(i, 0, [x, y]);
		this.opacityCurve3d = points;
		this.movePoint(i, x, y);
		return i;
	}

	private removePoint(i: number): void {
		const points = this.opacityCurve3d;
		if (i > 0 && i < points.length - 1)
			this.setCurve(points.filter((_, j) => j !== i));
	}

	/**
	 * Opacity over intensity. Points are dragged, or moved with the arrow keys; a
	 * click or Insert adds one, a double-click or Delete removes one.
	 */
	private renderOpacityGraph() {
		const W = 220;
		const H = 80;
		const M = 8; // keeps the end points inside the box
		const px = (x: number) => M + x * (W - 2 * M);
		const py = (y: number) => H - M - y * (H - 2 * M);
		const points = this.opacityCurve3d;
		const at = (e: MouseEvent): [number, number] => {
			const r = (e.currentTarget as SVGElement).getBoundingClientRect();
			const sx = ((e.clientX - r.left) / r.width) * W;
			const sy = ((e.clientY - r.top) / r.height) * H;
			return [(sx - M) / (W - 2 * M), (H - M - sy) / (H - 2 * M)];
		};
		const grab = (e: PointerEvent) => {
			const dot = (e.target as Element).closest<SVGElement>(
				"[data-point-index]",
			);
			if (dot) this.draggedPoint = Number(dot.dataset.pointIndex);
			else {
				this.draggedPoint = this.addPoint(...at(e));
				this.pointAdded = e.timeStamp;
			}
			try {
				(e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
			} catch {
				// A synthetic event has no pointer to capture.
			}
		};
		const drag = (e: PointerEvent) => {
			if (this.draggedPoint !== null)
				this.movePoint(this.draggedPoint, ...at(e));
		};
		const release = () => {
			this.draggedPoint = null;
		};
		// The pointer was captured, so the event names the graph and not the point.
		const remove = (e: MouseEvent) => {
			if (e.timeStamp - this.pointAdded < 600) return;
			const [x, y] = at(e);
			const near = points.findIndex(
				([qx, qy]) => Math.hypot(px(qx) - px(x), py(qy) - py(y)) < 9,
			);
			this.removePoint(near);
		};
		const key = (e: KeyboardEvent, i: number) => {
			const [x, y] = points[i];
			const step = {
				ArrowUp: [0, 0.05],
				ArrowDown: [0, -0.05],
				ArrowLeft: [-0.02, 0],
				ArrowRight: [0.02, 0],
			}[e.key];
			const next = points[i + 1];
			if (step) this.movePoint(i, x + step[0], y + step[1]);
			else if (e.key === "Delete" || e.key === "Backspace") this.removePoint(i);
			else if (e.key === "Insert" && next)
				this.addPoint((x + next[0]) / 2, (y + next[1]) / 2);
			else return;
			e.preventDefault();
		};
		return html`
      <svg
        class="graph"
        data-role="opacity-graph"
        role="group"
        aria-label="Opacity over intensity"
        width=${W}
        height=${H}
        viewBox=${`0 0 ${W} ${H}`}
        @pointerdown=${grab}
        @pointermove=${drag}
        @pointerup=${release}
        @pointercancel=${release}
        @dblclick=${remove}
      >
        <polyline
          points=${points.map(([x, y]) => `${px(x)},${py(y)}`).join(" ")}
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        />
        ${points.map(
					([x, y], i) => svg`
            <circle
              data-role="opacity-point"
              data-point-index=${i}
              role="slider"
              tabindex="0"
              aria-label=${`Opacity point ${i + 1}`}
              aria-valuemin="0"
              aria-valuemax="1"
              aria-valuenow=${y.toFixed(2)}
              cx=${px(x)}
              cy=${py(y)}
              r="6"
              @keydown=${(e: KeyboardEvent) => key(e, i)}
            />
          `,
				)}
      </svg>
      <p class="note">Click to add a point, double-click to remove one.</p>
    `;
	}

	// ─── Export ──────────────────────────────────────────────────

	private renderExportMenu() {
		return this.renderMenu({
			id: "export",
			icon: "export",
			label: "Export",
			content: html`
        <div class="section">
          <button
            type="button"
            class="action main"
            data-role="save-image"
            aria-keyshortcuts=${OUTPUT_SHORTCUTS["save-image"]}
            title=${`Save image (${OUTPUT_SHORTCUTS["save-image"].toUpperCase()})`}
            @click=${() => {
							this.closeMenu();
							this.emit<void>("kvader-save-image", undefined);
						}}
          >Save image</button>
        </div>
        ${this.availableTrackKinds().length > 0 ? this.renderAnimationSection() : nothing}
      `,
		});
	}

	/** The full range for the current export track kind; null when it has no frames to choose from. */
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

	/** Slices in the first view, which is the one a slice animation counts by. */
	private get sliceCount(): number {
		return this.slices[0]?.count ?? 1;
	}

	private renderAnimationSection() {
		const kind = this.effectiveTrackKind();
		const bounds = this.exportRangeBounds(kind);
		return html`
      <div class="section" data-role="animation">
        <h3>Animation</h3>
        <label class="field">
          <span>Moves along</span>
          <select
            aria-label="Animation track"
            data-role="export-kind"
            .value=${kind}
            ?disabled=${this.recording}
            @change=${(e: Event) => {
							this.exportTrackKind = read(e) as ExportTrackKind;
							this.exportRangeStart = undefined;
							this.exportRangeEnd = undefined;
						}}
          >
            ${this.availableTrackKinds().map(
							(k) =>
								html`<option value=${k} ?selected=${kind === k}>${TRACK_LABELS[k]}</option>`,
						)}
          </select>
        </label>
        ${bounds ? this.renderExportRange(bounds) : nothing}
        <label class="field">
          <span>Format</span>
          <select
            aria-label="Export format"
            .value=${this.exportFormat}
            ?disabled=${this.recording}
            @change=${(e: Event) => {
							this.exportFormat = read(e) as "apng" | "webm";
						}}
          >
            <option value="apng">APNG</option>
            <option value="webm">WebM</option>
          </select>
        </label>
        <button
          type="button"
          class="action main"
          data-role="record"
          ?disabled=${this.recording}
          @click=${() => this.emitRecord()}
        >
          ${this.recording ? `Recording ${Math.round(this.recordProgress)}%` : "Save animation"}
        </button>
      </div>
    `;
	}

	/** Counts from 1, like every number on screen. */
	private renderExportRange([first, last]: [number, number]) {
		const input = (
			end: "start" | "end",
			value: number,
			set: (index: number) => void,
		) => html`
      <input
        type="number"
        aria-label=${`Export range ${end}`}
        data-role=${`export-range-${end}`}
        min=${first + 1}
        max=${last + 1}
        .value=${String(value + 1)}
        ?disabled=${this.recording}
        @change=${(e: Event) => set(clamp(Number(read(e)) - 1, first, last))}
      />
    `;
		return html`
      <div class="field" data-role="export-range">
        <span class="grow">From</span>
        ${input("start", this.exportRangeStart ?? first, (i) => {
					this.exportRangeStart = i;
				})}
        <span>to</span>
        ${input("end", this.exportRangeEnd ?? last, (i) => {
					this.exportRangeEnd = i;
				})}
      </div>
    `;
	}
}

customElements.get("volume-toolbar") ||
	customElements.define("volume-toolbar", VolumeToolbar);
