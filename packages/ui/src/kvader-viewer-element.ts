import {
	AnimationDriver,
	type AnimationTrack,
	axisTrack,
	Block,
	type CanvasLayer,
	defaultLinks,
	FrameComposer,
	findTimeAxis,
	isComplexDtype,
	isLayoutPreset,
	LABEL_PX,
	type LayoutConfig,
	type LayoutPreset,
	LinkManager,
	type LinkPair,
	type LinkPolicy,
	type Links,
	type LoopMode,
	type MotionTrack,
	type MouseToolBinding,
	orbitTrack,
	type PrimaryToolId,
	primaryToolFor,
	Renderer,
	type Representation,
	recordApng,
	recordWebm,
	resolveAxisIndex,
	type Selection,
	type SessionAnnotation,
	type Side,
	sliceTrack,
	splitTrack,
	ToolBinding,
	type ToolConfig,
	type ViewerState,
	type VOIRange,
	VolumeController,
	type VolumeSource,
	voiClose,
} from "@kvaderjs/core";
import "./toolbar/Toolbar.js";
import type { IconSet, IconSetName } from "./toolbar/icons.js";
import {
	loadOrDefaultMouseBindings,
	saveMouseBindings,
} from "./toolbar/mouseBindingsStorage.js";
import {
	type ClearDiffDetail,
	type ComparisonSelectionDetail,
	type LinkChangeDetail,
	OUTPUT_SHORTCUTS,
	PRIMARY_TOOL_SHORTCUTS,
	type RecordDetail,
	type SliceChangeDetail,
	type ToolbarExtraButton,
	type ToolbarGroupName,
	type ToolbarPosition,
	type ToolbarShape,
	type ToolbarTheme,
	type ToolbarThemeName,
	type VolumeToolbar,
} from "./toolbar/Toolbar.js";

/**
 * Detail of the `kvader-recording-complete` event this element dispatches. Declared
 * here, with the dispatcher, so the framework wrappers describe the event
 * instead of each re-declaring it.
 */
export interface RecordingCompleteDetail {
	blob: Blob;
	format: "apng" | "webm";
}

/** How the controls around the images look, and which ones there are. */
export interface ToolbarOptions {
	/** The name of a built-in theme, or your own colours. Default: `"auto"`. */
	theme?: ToolbarThemeName | ToolbarTheme;
	/** The name of a built-in icon set, or your own icons. Default: `"lucide"`. */
	icons?: IconSetName | IconSet;
	/** The corners of buttons and menus. Default: `"rounded"`. */
	shape?: ToolbarShape;
	/** `"top"` (default) and `"left"` keep clear of the images, `"floating"` lies on them. */
	position?: ToolbarPosition;
	/** Fade a floating bar until the pointer or the focus enters it. */
	autoHide?: boolean;
	/** Window values, slice numbers and orientation letters on the images. Default: true. */
	imageText?: boolean;
	/** Groups the host permits; omit a group name to remove it. */
	groups?: ToolbarGroupName[];
	/** Host-supplied buttons appended to the bar. */
	extra?: (ToolbarExtraButton & { onClick?: () => void })[];
}

/** key (lower-case) -> primary tool id, the inverse of `PRIMARY_TOOL_SHORTCUTS`. */
const KEY_TO_TOOL = new Map(
	Object.entries(PRIMARY_TOOL_SHORTCUTS).map(([id, key]) => [key, id]),
) as Map<string, PrimaryToolId>;

const isOff = (value: string | null): boolean =>
	value === null || value === "false";

/** The options that a page can also set in HTML. Removing one restores its default. */
const TOOLBAR_ATTRIBUTES: Record<
	string,
	(value: string | null) => ToolbarOptions
> = {
	"toolbar-theme": (value) => ({
		theme: (value ?? "auto") as ToolbarThemeName,
	}),
	"toolbar-icons": (value) => ({ icons: (value ?? "lucide") as IconSetName }),
	"toolbar-shape": (value) => ({ shape: (value ?? "rounded") as ToolbarShape }),
	"toolbar-position": (value) => ({
		position: (value ?? "top") as ToolbarPosition,
	}),
	"toolbar-auto-hide": (value) => ({ autoHide: !isOff(value) }),
	"toolbar-image-text": (value) => ({ imageText: value !== "false" }),
};

/** Whether a key pressed in `target` belongs to it. Sliders and checkboxes use no letters. */
const takesText = (target: HTMLElement): boolean =>
	target.isContentEditable ||
	target.matches("select, textarea, input:not([type=range], [type=checkbox])");

/**
 * `<kvader-viewer>` — the implementation, not a wrapper. The React/Vue/Angular
 * packages generate or hand-write thin adapters around this
 * element; nothing about them is duplicated here.
 *
 * Renders inside an open shadow root (cornerstone's mouse
 * interaction works unchanged there). Two instances on one page never
 * collide: each owns its own `Block`, which owns its own `Renderer`.
 *
 * `setComparisonSource` brings up a second volume in
 * a divider split, with per-property link policies driven from the toolbar.
 */
export class KvaderViewerElement extends HTMLElement {
	private readonly block = new Block();
	private readonly toolBinding = new ToolBinding(this.block.blockId);
	private controller: VolumeController | null = null;
	private readonly stage: HTMLDivElement;
	private readonly toolbar: VolumeToolbar;
	private attachPromise: Promise<unknown> | null = null;
	/** The volume to show, kept so that (re)connecting the element can load it. */
	private source: VolumeSource | null = null;
	/** Bumped per `setSource`, so a superseded load bails instead of replacing a newer one. */
	private sourceGen = 0;
	/** The same guard for representation switches. */
	private representationGen = 0;
	private layout: LayoutConfig = "single";
	private toolConfig: ToolConfig | "default" = "default";
	/** Mouse-button -> tool mapping (bindings menu), persisted to localStorage. */
	private mouseBindings: MouseToolBinding[] = loadOrDefaultMouseBindings();

	// ─── Comparison ────────────────────────────────────────────────
	private comparisonSource: VolumeSource | null = null;
	private comparisonController: VolumeController | null = null;
	/** The source `comparisonController` was built from — lets a toggle re-use it. */
	private comparisonControllerSource: VolumeSource | null = null;
	private linkManager: LinkManager | null = null;
	/** Canonical link state; survives `new LinkManager` across a compare toggle. */
	private links: Links | null = null;
	/** User intent: false after an explicit "Compare ✕", so a new primary does not re-open the split. */
	private compareEnabled = false;
	/** Bumped on every (de)activation so a superseded async build bails instead of clobbering state. */
	private comparisonGen = 0;
	/** comparison-index minus primary-index, captured when an axis switches to `offset`. */
	private readonly axisOffsets: Record<string, number> = {};

	// ─── Motion ────────────────────────────────────────────────────
	private readonly driver = new AnimationDriver();
	private recording = false;

	// ─── Undo / redo history ──────────────────────────────────────
	/**
	 * A ring of view snapshots. Every coalesced `emitState` that produces a
	 * state different from the current entry pushes onto it, discarding any
	 * redo tail. `undo()`/`redo()` walk the pointer and re-apply; capture is
	 * suppressed while they do so.
	 */
	/**
	 * Undo/redo snapshots, held as JSON text. `ViewerState` is JSON by
	 * definition (it is the StateCodec input), and storing the serialized form
	 * is both the identity check and the defensive copy — a drag records once
	 * per animation frame, so serializing the same state three times per entry
	 * (compare, clone, and again on replay) was the bulk of the cost.
	 */
	private history: string[] = [];
	private historyIndex = -1;
	private static readonly HISTORY_LIMIT = 200;

	/** Burn-in overlay on exported frames. Off by default. */
	private exportBurnIn = false;

	// ─── Host toolbar configuration ───────────────────────────────
	private extraButtons: (ToolbarExtraButton & { onClick?: () => void })[] = [];

	constructor() {
		super();
		const root = this.attachShadow({ mode: "open" });
		const style = document.createElement("style");
		style.textContent = `
      :host { display: block; position: relative; width: 100%; height: 100%; min-height: 200px; }
      /* The toolbar places its parts into the same grid, around the stage. */
      .frame {
        position: absolute; inset: 0; display: grid; background: #000;
        grid: "bar bar" auto "side stage" minmax(0, 1fr) "strip strip" auto / auto minmax(0, 1fr);
      }
      /* Keeps the orientation labels clear of the slice number and a floating bar. */
      .stage { grid-area: stage; position: relative; min-width: 0; min-height: 0; --kvader-label-bottom: 34px; }
      .stage:has(~ volume-toolbar[position='floating']) { --kvader-label-bottom: 94px; }
      @media (pointer: coarse) {
        .stage { --kvader-label-bottom: 46px; }
        .stage:has(~ volume-toolbar[position='floating']) { --kvader-label-bottom: 116px; }
      }
      .stage.no-text [data-edge] { display: none; }
    `;
		root.appendChild(style);

		this.stage = document.createElement("div");
		this.stage.className = "stage";

		this.toolbar = document.createElement("volume-toolbar") as VolumeToolbar;
		const frame = document.createElement("div");
		frame.className = "frame";
		frame.append(this.stage, this.toolbar);
		root.appendChild(frame);

		const on = <T>(type: string, handler: (detail: T) => void): void => {
			this.toolbar.addEventListener(type, (e) =>
				handler((e as CustomEvent<T>).detail),
			);
		};

		on<Selection>("kvader-selection-change", (sel) => {
			void this.applySelection(sel);
		});
		on<Representation>("kvader-representation-change", (repr) => {
			void this.applyRepresentation(repr);
		});
		on<boolean>("kvader-compare-toggle", (active) => {
			void this.onCompareToggle(active);
		});
		on<MouseToolBinding[]>("kvader-binding-change", (bindings) => {
			this.mouseBindings = bindings;
			saveMouseBindings(this.mouseBindings);
			this.toolBinding.setupToolGroups(
				this.block.getCells(),
				this.effectiveToolConfig(),
			);
		});
		on<SliceChangeDetail>("kvader-slice-change", ({ index, cellId }) => {
			this.activeCellId = cellId;
			this.block.setSliceIndex(index, cellId);
			this.emitState();
		});
		on<LinkChangeDetail>("kvader-link-change", (detail) => {
			this.onLinkChange(detail);
		});
		on<ClearDiffDetail>("kvader-clear-diff", (target) => {
			this.onClearDiff(target);
		});
		on<boolean>("kvader-playback-toggle", (active) => {
			this.onPlaybackToggle(active);
		});
		on<number>("kvader-fps-change", (fps) => {
			this.driver.configure({ fps });
			this.emitState();
		});
		on<LoopMode>("kvader-loop-change", (loop) => {
			this.driver.configure({ loop });
			this.emitState();
		});
		on<RecordDetail>("kvader-record", (detail) => {
			void this.runRecording(detail);
		});
		on<ComparisonSelectionDetail>(
			"kvader-comparison-selection-change",
			(detail) => {
				this.onComparisonSelectionChange(detail);
			},
		);
		on<LayoutPreset>("kvader-layout-change", (preset) => {
			this.setLayout(preset);
			this.emitState();
		});
		on<PrimaryToolId>("kvader-tool-change", (id) => {
			this.setPrimaryTool(id);
		});
		on<void>("kvader-clear-measurements", () => {
			this.clearAnnotations();
		});
		on<void>("kvader-delete-measurement", () => {
			this.deleteSelectedAnnotations();
		});
		on<void>("kvader-reset-view", () => this.resetView());
		on<void>("kvader-save-image", () => {
			void this.saveImage();
		});
		on<string>("kvader-preset-change", (name) => {
			this.setVolume3dPreset(name);
		});
		on<number>("kvader-opacity-change", (scale) => {
			this.setVolume3dOpacityScale(scale);
		});
		on<[number, number][]>("kvader-opacity-curve-change", (points) => {
			this.setVolume3dOpacityCurve(points);
		});
		on<boolean>("kvader-image-text-change", (shown) => {
			this.configureToolbar({ imageText: shown });
		});
		on<string>("kvader-extra-action", (id) => {
			this.extraButtons.find((b) => b.id === id)?.onClick?.();
		});

		this.stage.addEventListener(
			"pointerdown",
			(e) => {
				const path = e.composedPath();
				const cell = this.block
					.getCells()
					.find((c) => path.includes(c.element.parentElement as Element));
				if (cell) this.activeCellId = cell.cellId;
				// A drag may have set the window or drawn a measurement.
				const done = () => {
					window.removeEventListener("pointerup", done, true);
					window.removeEventListener("pointercancel", done, true);
					this.emitState();
				};
				window.addEventListener("pointerup", done, true);
				window.addEventListener("pointercancel", done, true);
			},
			true,
		);
		// On a page that scrolls, the browser would take a middle-button drag.
		this.stage.addEventListener(
			"mousedown",
			(e) => {
				if (e.button === 1) e.preventDefault();
			},
			true,
		);
		// cornerstone marks every key pressed on an image as handled: be first.
		this.stage.addEventListener("keydown", this.onKeydown, true);
		this.block.onSliceChange = () => this.refreshSlices();
		this.block.onVoiChange = (range) => {
			this.toolbar.voi = range;
		};
		this.block.onDividerChange = () => {
			this.emitState();
		};
		this.toolbar.mouseBindings = this.mouseBindings;
		this.chooseLeftTool(this.mouseBindings);

		// No `onFrame` handler: the driver already calls `track.seek` on every
		// frame, and the axis track's `apply` (the only track playback ever
		// loads) does the whole job — selection, toolbar, comparison, render.
		this.driver.onStop = () => {
			this.toolbar.playing = false;
		};
	}

	/** Reflected attributes — everything else is a property or a method. */
	static get observedAttributes(): string[] {
		return ["layout", ...Object.keys(TOOLBAR_ATTRIBUTES)];
	}

	attributeChangedCallback(
		name: string,
		_previous: string | null,
		value: string | null,
	): void {
		const option = TOOLBAR_ATTRIBUTES[name];
		if (option) {
			this.configureToolbar(option(value));
			return;
		}
		if (name !== "layout") return;
		if (value === null) return;
		if (isLayoutPreset(value)) {
			this.setLayout(value);
			return;
		}
		// An unusable value falls back to the documented default and
		// says so once — it never throws past the element and never renders a
		// layout the host did not ask for without a word.
		if (!this.warnedLayoutAttribute) {
			this.warnedLayoutAttribute = true;
			console.warn(
				`<kvader-viewer>: unknown layout "${value}" — falling back to "single"`,
			);
		}
		this.setLayout("single");
	}

	private warnedLayoutAttribute = false;
	private warnedClosedHost = false;

	connectedCallback(): void {
		this.warnClosedHostRoot();
		this.attachPromise = this.block.attach(this.stage, this.layout);
		window.addEventListener("keydown", this.onKeydown);
		this.offSelection = this.toolBinding.onAnnotationChange((finished) => {
			this.toolbar.measurementSelected =
				this.toolBinding.hasSelectedAnnotation();
			if (finished && this.controller) this.emitState();
		});
		if (this.source)
			this.loadSource(this.source).catch((err) =>
				console.error("<kvader-viewer>: could not load the volume", err),
			);
	}

	/**
	 * Every control carries a single-key shortcut. Bound while the
	 * viewer (or anything in its shadow tree) holds focus, so two viewers on one
	 * page never both react and a key never fires while the host is typing
	 * elsewhere. A shortcut is ignored when focus is in a text field.
	 */
	private readonly onKeydown = (event: KeyboardEvent): void => {
		if (event.defaultPrevented) return;
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (!this.matches(":focus-within")) return;
		const target = event.composedPath()[0] as HTMLElement | undefined;
		if (target && takesText(target)) return;

		if (this.stepWithArrows(event, target)) return;
		if (this.deleteWithKey(event)) return;

		const key = event.key.toLowerCase();
		const tool = KEY_TO_TOOL.get(key);
		if (tool) {
			this.setPrimaryTool(tool);
			event.preventDefault();
			return;
		}
		if (key === OUTPUT_SHORTCUTS.reset) {
			this.resetView();
			event.preventDefault();
			return;
		}
		if (key === OUTPUT_SHORTCUTS["save-image"]) {
			void this.saveImage();
			event.preventDefault();
			return;
		}
		if (key === OUTPUT_SHORTCUTS.play) {
			this.onPlaybackToggle(!this.toolbar.playing);
			event.preventDefault();
			return;
		}
		const extra = this.extraButtons.find((b) => b.key?.toLowerCase() === key);
		if (extra) {
			extra.onClick?.();
			event.preventDefault();
		}
	};

	private deleteWithKey(event: KeyboardEvent): boolean {
		if (event.key !== "Delete" && event.key !== "Backspace") return false;
		if (this.deleteSelectedAnnotations()) event.preventDefault();
		return true;
	}

	/** The slice view that the arrow keys move: the one last pressed. */
	private activeCellId: string | null = null;

	/** Up and down move one slice, except in the bar and its menus. */
	private stepWithArrows(
		event: KeyboardEvent,
		target: HTMLElement | undefined,
	): boolean {
		const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
		if (!by || target?.closest("input, .bar, .panel, [role='separator']"))
			return false;
		const slices = this.block.getSlices();
		const cell =
			slices.find((s) => s.cellId === this.activeCellId) ?? slices[0];
		if (!cell) return false;
		this.toolbar.stepSlice(cell.cellId, by);
		event.preventDefault();
		return true;
	}

	/**
	 * A host that nests `<kvader-viewer>` inside its own *closed* shadow root
	 * is documented as unsupported: nothing outside that root — devtools,
	 * analytics, this library's own harness — has a way in. The element itself
	 * still renders fine (its own shadow root is open, unaffected by an
	 * ancestor's), but it says so once, loudly, since the host otherwise has
	 * no signal that they've boxed their own tooling out.
	 */
	private warnClosedHostRoot(): void {
		if (this.warnedClosedHost) return;
		const root = this.getRootNode();
		if (!(root instanceof ShadowRoot) || root.mode !== "closed") return;
		this.warnedClosedHost = true;
		console.error(
			"<kvader-viewer>: mounted inside a closed shadow root — unsupported. " +
				"External tooling cannot reach an element nested this way; host it " +
				"in an open shadow root (or the light DOM) instead.",
		);
	}

	private offSelection: (() => void) | null = null;

	disconnectedCallback(): void {
		window.removeEventListener("keydown", this.onKeydown);
		this.offSelection?.();
		this.sourceGen++;
		this.representationGen++;
		this.comparisonGen++;
		if (this.statePending) cancelAnimationFrame(this.statePending);
		this.statePending = 0;
		this.driver.pause();
		this.toolBinding.destroyAllToolGroups();
		this.linkManager?.destroy();
		this.linkManager = null;
		this.block.destroy();
		this.attachPromise = null;
		this.controller?.destroy();
		this.controller = null;
		this.comparisonController?.destroy();
		this.comparisonController = null;
	}

	/**
	 * Restrict the Layout menu. One entry hides the menu entirely (* "hidden when only one layout is permitted").
	 */
	setLayouts(layouts: LayoutPreset[]): void {
		this.toolbar.layouts = layouts.length > 0 ? layouts : ["single"];
	}

	/**
	 * Change how the controls look and which ones there are. Each option is
	 * independent: one that is not given stays as it is.
	 */
	configureToolbar(options: ToolbarOptions): void {
		if (options.theme !== undefined) this.toolbar.theme = options.theme;
		if (options.icons !== undefined) this.toolbar.icons = options.icons;
		if (options.shape !== undefined) this.toolbar.shape = options.shape;
		if (options.imageText !== undefined) {
			this.toolbar.imageText = options.imageText;
			this.stage.classList.toggle("no-text", !options.imageText);
		}
		if (options.position !== undefined)
			this.toolbar.position = options.position;
		if (options.autoHide !== undefined)
			this.toolbar.autoHide = options.autoHide;
		if (options.groups !== undefined)
			this.toolbar.groupFilter = new Set(options.groups);
		if (options.extra !== undefined) {
			this.extraButtons = options.extra;
			this.toolbar.extra = options.extra.map(({ id, label, title, key }) => ({
				id,
				label,
				title,
				key,
			}));
		}
	}

	setLayout(layout: LayoutConfig): void {
		const previous = this.layout;
		this.layout = layout;
		if (isLayoutPreset(layout)) this.toolbar.layout = layout;
		const apply = () => {
			// Nothing to rebuild; an object may have been changed in place.
			if (this.controller && previous === layout && isLayoutPreset(layout))
				return;
			this.teardownComparison();
			this.block.setLayout(layout);
			this.afterLayoutChange();
			this.updateMotionCapabilities();
			this.refreshSliceInfo();
		};
		if (this.block.getCells().length > 0) {
			apply();
		} else if (this.attachPromise) {
			// Called before the initial attach resolved — attach captured the old
			// layout, so re-apply once it is up (unless another layout won in the
			// meantime).
			const attaching = this.attachPromise;
			void attaching.then(() => {
				if (this.attachPromise === attaching && this.layout === layout) apply();
			});
		}
	}

	/**
	 * A layout change rebuilds every cell. The block puts its own volumes and
	 * window back (`restoreVolumes`); what is left here is what only the element
	 * knows — tool groups, and bringing the comparison split back up.
	 */
	private afterLayoutChange(): void {
		if (!this.controller) {
			this.refreshToolbar3d();
			return;
		}
		this.toolBinding.setupToolGroups(
			this.block.getCells(),
			this.effectiveToolConfig(),
		);
		this.layoutPending = (async () => {
			await this.block.restoreVolumes();
			this.refreshToolbar3d();
			if (this.comparisonSource && this.compareEnabled)
				await this.activateComparison();
			this.updateMotionCapabilities();
			this.refreshSliceInfo();
		})();
		void this.layoutPending;
	}

	/**
	 * The tail of the last layout change. Re-establishing the volume and the
	 * comparison split is asynchronous, so anything that reads or writes those
	 * right after a layout change — `applyState` in particular — has to wait for
	 * it, or it writes a divider position onto a split that is not up yet.
	 */
	private layoutPending: Promise<void> | null = null;

	/** Push 3D-group state (presence, preset list, current values) to the toolbar. */
	private refreshToolbar3d(): void {
		const has3d = this.block.getCells().some((c) => c.viewportType === "3d");
		this.toolbar.has3d = has3d;
		if (!has3d) return;
		if (this.toolbar.presets3d.length === 0)
			this.toolbar.presets3d = Renderer.presetNames();
		this.toolbar.preset3d = this.block.getVolume3dPreset();
		this.toolbar.opacity3d = this.block.getVolume3dOpacityScale();
		this.syncOpacityCurve();
	}

	/** Tell the toolbar what the images show: the slice of each view, and the window. */
	private refreshSliceInfo(): void {
		this.refreshSlices();
		this.toolbar.voi = this.block.getPrimaryVoi();
	}

	private refreshSlices(): void {
		const stage = this.stage.getBoundingClientRect();
		const percent = (part: number, whole: number) =>
			whole > 0 ? (100 * part) / whole : 0;
		this.toolbar.slices = this.block.getSlices().map((slice) => {
			const cell = this.block.getCell(slice.cellId)?.element.parentElement;
			const r = cell?.getBoundingClientRect() ?? stage;
			return {
				...slice,
				box: {
					left: percent(r.left - stage.left, stage.width),
					top: percent(r.top - stage.top, stage.height),
					width: percent(r.width, stage.width),
					height: percent(r.height, stage.height),
				},
			};
		});
	}

	// ─── Manipulation / Measure / 3D / Output actions ────────────

	/** Give the primary mouse button to one tool — Manipulation and Measure are one radio set. */
	setPrimaryTool(id: PrimaryToolId): void {
		this.toolBinding.setPrimaryTool(id);
		this.toolbar.primaryTool = id;
	}

	/** Start with the tool that the bindings put on the left button. */
	private chooseLeftTool(bindings: readonly MouseToolBinding[]): void {
		const left = bindings.find((b) => b.mouseButton === "left");
		if (left) this.setPrimaryTool(primaryToolFor(left.toolName));
	}

	getPrimaryTool(): PrimaryToolId {
		return this.toolBinding.getPrimaryTool();
	}

	/** The measurements, with their values. */
	getAnnotations(): SessionAnnotation[] {
		return this.toolBinding.getAnnotations();
	}

	setAnnotations(annotations: SessionAnnotation[]): void {
		this.toolBinding.setAnnotations(annotations);
		this.block.render();
		this.emitState();
	}

	clearAnnotations(): void {
		this.toolBinding.clearAnnotations();
		this.block.render();
		this.emitState();
	}

	/** Delete the measurement clicked or drawn last. Returns whether there was one. */
	deleteSelectedAnnotations(): boolean {
		if (!this.toolBinding.deleteSelectedAnnotations()) return false;
		this.block.render();
		this.emitState();
		return true;
	}

	/** `null` fades the volume in over its own range of values. */
	setVolume3dPreset(name: string | null): void {
		this.block.setVolume3dPreset(name);
		this.refreshToolbar3d();
		this.emitState();
	}

	/**
	 * Push the active opacity curve to the toolbar: the user's override if one
	 * is set, otherwise the *actual* preset shape — not a flat placeholder.
	 * Call this any time the preset or the override could have changed.
	 */
	private syncOpacityCurve(): void {
		this.toolbar.opacityCurve3d = this.block.getVolume3dOpacityCurve() ??
			this.block.getVolume3dOpacityBaselineCurve() ?? [
				[0, 0],
				[1, 1],
			];
	}

	/** The draggable opacity transfer graph's control points. */
	setVolume3dOpacityCurve(points: [number, number][] | null): void {
		this.block.setVolume3dOpacityCurve(points);
		this.syncOpacityCurve();
		this.emitState();
	}

	setVolume3dOpacityScale(scale: number): void {
		this.block.setVolume3dOpacityScale(scale);
		this.toolbar.opacity3d = this.block.getVolume3dOpacityScale();
		this.emitState();
	}

	/**
	 * Reset view: cameras back to their default framing and the window back to
	 * the value range of the representation *currently* shown — reading the
	 * live representation's range is the whole point (reset after a
	 * representation change must not land on a blank image). The second volume
	 * goes back to where the first one is.
	 */
	resetView(): void {
		this.block.resetCameras();
		if (this.controller) this.block.setPrimaryVoi(this.controller.voiRange);
		this.linkManager?.clearDiff("camera");
		this.linkManager?.clearDiff("voi");
		this.block.render();
		this.emitState();
	}

	/**
	 * Save the composed frame — every viewport canvas, clipped by the divider,
	 * exactly as the recorder composes an animation frame. Downloaded as a PNG.
	 */
	async saveImage(): Promise<Blob | null> {
		const composer = this.composeFrame();
		if (!composer) return null;
		const blob = await composer.toBlob("image/png");
		if (blob) this.downloadBlob(blob, `kvader-${Date.now()}.png`);
		return blob;
	}

	/** Host control over what an export contains beyond the pixels. */
	configureExport(opts: { burnIn?: boolean }): void {
		if (typeof opts.burnIn === "boolean") this.exportBurnIn = opts.burnIn;
	}

	/**
	 * The burn-in string for a given export frame: the swept axis position (or
	 * the track kind), plus the representation when the volume is complex.
	 * `undefined` when there is nothing worth stamping.
	 */
	private burnInText(
		frame?: number,
		track?: AnimationTrack,
	): string | undefined {
		const parts: string[] = [];
		if (track?.kind === "axis") {
			const dim = this.controller?.meta.extra.find(
				(d) => d.name === track.name,
			);
			parts.push(
				dim
					? `${track.name} ${(frame ?? 0) + 1}/${dim.size}`
					: `frame ${(frame ?? 0) + 1}`,
			);
		} else if (track) {
			parts.push(track.kind);
		} else if (this.controller?.isDynamic) {
			const sel = this.controller.selection;
			const name = Object.keys(sel)[0];
			if (name) parts.push(`${name} ${(sel[name] ?? 0) + 1}`);
		}
		if (this.controller && isComplexDtype(this.controller.meta.dtype))
			parts.push(this.controller.representation);
		return parts.length ? parts.join("  ·  ") : "Kvader";
	}

	/**
	 * A freshly composed frame's RGBA — every viewport canvas, clipped by the
	 * divider, exactly as an export composes it. `overlay` (or the configured
	 * burn-in) is stamped in. Host-facing: lets an embedder grab the pixels
	 * without going through a download.
	 */
	getComposedFrame(opts: { overlay?: string } = {}): {
		width: number;
		height: number;
		data: Uint8Array;
	} | null {
		const composer = this.composeFrame(opts.overlay);
		if (!composer) return null;
		return {
			width: composer.width,
			height: composer.height,
			data: composer.rgba(),
		};
	}

	setToolConfig(config: ToolConfig | "default"): void {
		this.toolConfig = config;
		if (config !== "default") {
			// A measurement the host names takes the left button, whatever was there.
			if (config.activeAnnotations?.length) this.setPrimaryTool("wwwc");
			else this.chooseLeftTool(config.bindings ?? []);
		}
		if (this.block.getCells().length > 0)
			this.toolBinding.setupToolGroups(
				this.block.getCells(),
				this.effectiveToolConfig(),
			);
	}

	/**
	 * The `ToolConfig` actually handed to `ToolBinding`: the host's explicit
	 * `bindings` (via `setToolConfig`) win when given; otherwise the toolbar's
	 * bindings menu / persisted `localStorage` mapping applies.
	 */
	private effectiveToolConfig(): ToolConfig | "default" {
		const hostBindings =
			this.toolConfig !== "default" ? this.toolConfig.bindings : undefined;
		const hostAnnotations =
			this.toolConfig !== "default"
				? this.toolConfig.activeAnnotations
				: undefined;
		return {
			bindings: hostBindings ?? this.mouseBindings,
			activeAnnotations: hostAnnotations,
		};
	}

	/**
	 * The one entry point: hand the element a VolumeSource and it renders. When
	 * calls overlap the latest one wins; a superseded call resolves without effect.
	 *
	 * Before the element is in the document there is nothing to draw on: the call
	 * only records the source and resolves, and the volume loads on connection.
	 */
	async setSource(source: VolumeSource): Promise<void> {
		this.source = source;
		if (this.isConnected) await this.loadSource(source);
	}

	private async loadSource(source: VolumeSource): Promise<void> {
		const gen = ++this.sourceGen;
		await this.attachPromise;
		if (gen !== this.sourceGen) return;

		// A new primary invalidates any existing comparison and stops playback.
		this.representationGen++;
		this.comparisonGen++;
		this.driver.pause();
		this.toolbar.playing = false;
		this.teardownComparison();
		this.comparisonView = null;

		// Freed before the new one loads, so two volumes are never resident at once.
		this.controller?.destroy();
		this.controller = null;
		const controller = await VolumeController.create(source);
		if (gen !== this.sourceGen) {
			controller.destroy();
			return;
		}
		this.controller = controller;
		// Progressive load: when the controller paints a coarse
		// pyramid level first, re-point the viewport at the full-resolution
		// build once it lands.
		controller.onVolumeRefined = () => {
			if (this.controller === controller)
				void this.sharpen("primary", controller);
		};

		this.toolBinding.setupToolGroups(
			this.block.getCells(),
			this.effectiveToolConfig(),
		);
		await this.block.setVolume(controller.shown);
		if (gen !== this.sourceGen) return;

		this.toolbar.meta = controller.meta;
		this.toolbar.selection = controller.selection;
		this.toolbar.representation = controller.representation;
		// A layout chosen before the first source (the `layout` attribute, or
		// `setLayout` on a not-yet-connected element) never went through
		// `afterLayoutChange`, so the 3D group would otherwise stay hidden on a
		// `mpr+3d` viewer until something else changed the layout.
		this.refreshToolbar3d();
		this.updateMotionCapabilities();
		this.refreshSliceInfo();

		if (this.comparisonSource && this.compareEnabled)
			await this.activateComparison();
		this.emitState();
	}

	/**
	 * Replace one side's source by a better copy of the same volume, such as the
	 * full-resolution one behind a preview. The old copy stays on screen until
	 * the new one is ready, and for good if loading fails; the view does not
	 * change. Without effect if another source is set in the meantime.
	 */
	async upgradeSource(
		source: VolumeSource,
		side: Side = "primary",
	): Promise<void> {
		const primary = side === "primary";
		const current = () =>
			primary ? this.controller : this.comparisonController;
		const old = current();
		if (!old) throw new Error("upgradeSource: there is no volume to upgrade");
		const next = await VolumeController.create(source, old);
		try {
			// The user may have moved on while it was loading.
			while (current() === old && next.representation !== old.representation)
				await next.setRepresentation(old.representation);
		} catch (err) {
			next.destroy();
			throw err;
		}
		if (current() !== old) {
			next.destroy();
			return;
		}
		next.setSelection(old.selection);
		next.onVolumeRefined = () => {
			if (current() === next) void this.sharpen(side, next);
		};
		// A representation switch still waiting for the old copy is now moot.
		this.representationGen++;
		if (primary) {
			this.source = source;
			this.controller = next;
			this.toolbar.meta = next.meta;
			this.toolbar.representation = next.representation;
		} else {
			this.comparisonSource = source;
			this.comparisonControllerSource = source;
			this.comparisonController = next;
			this.toolbar.comparisonMeta = next.meta;
		}
		await this.sharpen(side, next, old.voiRange);
		old.destroy();
	}

	/** Show a sharper copy of what `side` shows, keeping camera, slice and window. */
	private async sharpen(
		side: Side,
		controller: VolumeController,
		oldRange = controller.voiRange,
	): Promise<void> {
		if (side === "comparison" && !this.block.comparisonEnabled) return;
		const live = this.block.getVoi(side);
		const untouched = !live || voiClose(live, oldRange);
		await this.block.replaceVolume(
			side,
			controller.shown,
			untouched ? controller.voiRange : live,
		);
		this.block.render();
		if (side === "primary") this.refreshSliceInfo();
	}

	/**
	 * Attach (or replace) the volume shown on the comparison side of the split.
	 * Brings up the divider if it is not already active.
	 */
	async setComparisonSource(source: VolumeSource): Promise<void> {
		this.comparisonSource = source;
		this.compareEnabled = true;
		if (!this.controller) return; // deferred until the primary is set
		await this.activateComparison();
	}

	/** Remove the comparison split entirely. */
	clearComparison(): void {
		this.comparisonGen++;
		this.comparisonSource = null;
		this.comparisonControllerSource = null;
		this.compareEnabled = false;
		this.links = null;
		this.teardownComparison();
		this.comparisonView = null;
		this.comparisonController?.destroy();
		this.comparisonController = null;
		this.toolbar.comparisonMeta = undefined;
		this.toolbar.compareActive = false;
	}

	private async activateComparison(): Promise<void> {
		if (!this.controller || !this.comparisonSource || !this.compareEnabled)
			return;
		const gen = ++this.comparisonGen;
		this.teardownComparison();

		// Re-use the existing comparison volume when the source has not changed
		// (a toggle off/on, or a new primary) — rebuilding it means another full
		// decode + projection + GPU upload for no reason.
		const reusable =
			this.comparisonControllerSource === this.comparisonSource
				? this.comparisonController
				: null;
		const comparison =
			reusable ??
			(await this.buildComparisonController(this.comparisonSource, gen));
		if (!comparison) return;
		// What the second volume looked like, if it was there before.
		const before = reusable ? this.comparisonView : null;

		try {
			// Representation is not a link property — it is always the same on both
			// sides.
			const { representation } = this.controller;
			await comparison.setRepresentation(representation);
			if (gen !== this.comparisonGen) return;

			const pairs = this.block.enableComparison();
			this.toolBinding.addComparisonViewports(
				this.block.getCells(),
				this.block.getRenderer().id,
			);
			await this.block.setVolume(comparison.shown, "comparison");
			if (gen !== this.comparisonGen) return;

			this.linkSides(pairs, comparison, !reusable, before);
			this.syncComparisonSelection();

			this.showComparisonSelection();
			this.toolbar.comparisonMeta = comparison.meta;
			if (this.links) this.toolbar.links = { ...this.links };
			this.toolbar.compareActive = true;
			this.comparisonReady = true;
			this.addComparisonToHistory();
		} catch (err) {
			if (gen === this.comparisonGen) {
				this.teardownComparison();
				this.toolbar.compareActive = false;
			}
			throw err;
		}
	}

	/** Link the two sides, with the differences they had if they were linked before. */
	private linkSides(
		pairs: LinkPair[],
		comparison: VolumeController,
		fresh: boolean,
		before: typeof this.comparisonView,
	): void {
		if (!this.controller) return;
		// A fresh volume gets the defaults; a re-show keeps the user's choices.
		if (fresh || !this.links) {
			this.links = defaultLinks(this.controller.meta, comparison.meta);
			for (const k of Object.keys(this.axisOffsets)) delete this.axisOffsets[k];
		}
		const { camera, voi } = this.links;
		if (!before || !this.linkManager) {
			this.linkManager?.destroy();
			this.linkManager = new LinkManager(this.block.getRenderer());
		}
		this.linkManager.setPairs(pairs);
		this.linkManager.initPolicy("camera", camera);
		this.linkManager.initPolicy("voi", voi);
		if (!before) return;
		if (camera === "free") this.block.restoreSlices("comparison");
		if (voi === "free" && before.representation === comparison.representation)
			this.linkManager.setComparisonVoi(before.voi);
	}

	/** Null when a newer activation overtook this one while the volume loaded. */
	private async buildComparisonController(
		source: VolumeSource,
		gen: number,
	): Promise<VolumeController | null> {
		const next = await VolumeController.create(source);
		if (gen !== this.comparisonGen) {
			next.destroy();
			return null;
		}
		this.comparisonController?.destroy();
		this.comparisonController = next;
		this.comparisonControllerSource = source;
		next.onVolumeRefined = () => {
			if (this.comparisonController === next && this.block.comparisonEnabled)
				void this.sharpen("comparison", next);
		};
		return next;
	}

	/** False while the split is still being built, and its window not yet the user's. */
	private comparisonReady = false;
	/** The second volume as it was when the split was last taken down. */
	private comparisonView: {
		voi: VOIRange;
		representation: Representation;
	} | null = null;

	private teardownComparison(): void {
		if (!this.block.comparisonEnabled) return;
		const voi = this.block.getVoi("comparison");
		const representation = this.comparisonController?.representation;
		if (voi && representation && this.comparisonReady)
			this.comparisonView = { voi, representation };
		this.comparisonReady = false;
		// The link manager stays: it knows the differences between the sides.
		this.linkManager?.setPairs([]);
		this.toolBinding.removeComparisonViewports(
			this.block.getCells(),
			this.block.getRenderer().id,
		);
		this.block.disableComparison();
	}

	private async onCompareToggle(active: boolean): Promise<void> {
		if (active) {
			this.compareEnabled = true;
			if (this.comparisonController || this.comparisonSource)
				await this.activateComparison();
			return;
		}
		this.comparisonGen++;
		this.compareEnabled = false;
		this.teardownComparison();
		this.toolbar.compareActive = false;
		this.emitState();
	}

	private onLinkChange(detail: LinkChangeDetail): void {
		if (!this.links || !this.controller || !this.comparisonController) return;
		const { prop, policy } = detail;

		if (prop === "camera" || prop === "voi") {
			this.links[prop] = policy;
			this.linkManager?.setPolicy(prop, policy);
		} else {
			const axis = prop.axis;
			if (policy === "offset") {
				const prim = this.controller.selection[axis] ?? 0;
				const comp = this.comparisonController.selection[axis] ?? 0;
				this.axisOffsets[axis] = comp - prim;
			}
			this.links.axes[axis] = policy;
			this.syncComparisonSelection();
		}
		this.toolbar.links = { ...this.links };
		this.emitState();
	}

	private onClearDiff(target: ClearDiffDetail): void {
		if (typeof target === "string") {
			this.linkManager?.clearDiff(target);
		} else {
			this.axisOffsets[target.axis] = 0;
			this.syncComparisonSelection();
		}
		this.emitState();
	}

	private async applySelection(sel: Selection): Promise<void> {
		if (!this.controller?.isDynamic) return;
		this.controller.setSelection(sel);
		this.toolbar.selection = { ...sel };
		this.syncComparisonSelection();
		this.block.render();
		this.emitState();
	}

	private syncComparisonSelection(): void {
		if (
			!this.controller ||
			!this.comparisonController?.isDynamic ||
			!this.links
		)
			return;
		const primSel = this.controller.selection;
		const next: Selection = { ...this.comparisonController.selection };
		let changed = false;
		for (const dim of this.comparisonController.meta.extra) {
			const primIdx = primSel[dim.name];
			if (primIdx === undefined) continue; // axis absent on the primary -> free
			const policy: LinkPolicy = this.links.axes[dim.name] ?? "free";
			const resolved = resolveAxisIndex(
				policy,
				primIdx,
				this.axisOffsets[dim.name] ?? 0,
				dim.size,
			);
			if (resolved !== undefined && resolved !== next[dim.name]) {
				next[dim.name] = resolved;
				changed = true;
			}
		}
		if (changed) {
			this.comparisonController.setSelection(next);
			this.block.render();
		}
		this.showComparisonSelection();
	}

	/** Tell the toolbar where the second volume stands, and what is held constant. */
	private showComparisonSelection(): void {
		const comparison = this.comparisonController;
		this.toolbar.comparisonSelection = comparison?.isDynamic
			? { ...comparison.selection }
			: {};
		this.toolbar.axisOffsets = { ...this.axisOffsets };
	}

	private async applyRepresentation(repr: Representation): Promise<void> {
		const controller = this.controller;
		if (!controller) return;
		const gen = ++this.representationGen;
		await controller.setRepresentation(repr);
		// A slow build must not land on top of a representation chosen after it.
		if (gen !== this.representationGen) return;
		await this.block.replaceVolume("primary", controller.shown);
		if (gen !== this.representationGen) return;
		this.toolbar.representation = repr;
		// Representation is always synced while a comparison is active — it is
		// not a link property (see `activateComparison`).
		if (this.block.comparisonEnabled)
			await this.syncComparisonRepresentation(repr);
		this.emitState();
	}

	private async syncComparisonRepresentation(
		repr: Representation,
	): Promise<void> {
		const comparison = this.comparisonController;
		if (!comparison) return;
		const gen = this.representationGen;
		await comparison.setRepresentation(repr);
		if (
			gen !== this.representationGen ||
			comparison !== this.comparisonController
		)
			return;
		if (this.links?.voi === "free") {
			await this.block.replaceVolume("comparison", comparison.shown);
			return;
		}
		// A difference between two windows means nothing for other values.
		this.linkManager?.clearDiff("voi");
		await this.block.replaceVolume(
			"comparison",
			comparison.shown,
			this.block.getPrimaryVoi(),
		);
	}

	// ─── Motion ────────────────────────────────────────────────────

	/**
	 * Play/pause the `time` axis. The player UI only appears for a `time`-named
	 * axis (see the toolbar), but the underlying driver accepts any axis track —
	 * a swept `echo` exported as an APNG goes through the same `axisTrack` path
	 * in `runRecording`.
	 */
	private onPlaybackToggle(active: boolean): void {
		if (!this.controller?.isDynamic) {
			this.toolbar.playing = false;
			return;
		}
		const timeAxis = findTimeAxis(this.controller.meta.extra);
		if (!timeAxis) {
			this.toolbar.playing = false;
			return;
		}
		if (active) {
			const axisName = timeAxis.name;
			// Stall-don't-skip: the clock may not step onto a frame whose
			// slices are not resident yet. It holds instead, and we warm that frame.
			this.driver.canAdvanceTo = (frame) => {
				const c = this.controller;
				if (!c) return true;
				return c.isSelectionResident({ ...c.selection, [axisName]: frame });
			};
			this.driver.onStall = (frame) => {
				this.toolbar.buffering = true;
				this.controller?.prefetchSelections([
					{ ...this.controller.selection, [axisName]: frame },
				]);
			};
			this.driver.load(this.buildAxisTrack(axisName), {
				fps: this.toolbar.fps,
				loop: this.toolbar.loop,
			});
			this.driver.seek(this.controller.selection[axisName] ?? 0);
			this.driver.play();
		} else {
			this.driver.pause();
			this.driver.canAdvanceTo = null;
			this.driver.onStall = null;
			this.toolbar.buffering = false;
		}
		this.toolbar.playing = this.driver.playing;
	}

	/** An axis track whose `seek` drives the primary selection and re-renders. */
	private buildAxisTrack(name: string, range?: [number, number]): MotionTrack {
		const dim = this.controller?.meta.extra.find((d) => d.name === name);
		return axisTrack({
			size: dim?.size ?? 1,
			range,
			apply: (index) => {
				if (!this.controller) return;
				const sel: Selection = { ...this.controller.selection, [name]: index };
				this.controller.setSelection(sel);
				this.toolbar.selection = sel;
				this.toolbar.buffering = !this.controller.isSelectionResident(sel);
				this.syncComparisonSelection();
				this.block.render();
			},
			// Playback ↔ Prefetcher: on every frame the driver hands us the next
			// N positions in the sweep direction; warm them at tier 2 so the step
			// after this one is already resident.
			prefetch: (indices) => {
				const c = this.controller;
				if (!c) return;
				c.prefetchSelections(
					indices.map((i) => ({ ...c.selection, [name]: i })),
				);
			},
		});
	}

	private buildTrack(t: AnimationTrack): MotionTrack | null {
		if (t.kind === "axis") return this.buildAxisTrack(t.name, t.range);
		if (t.kind === "split") {
			if (!this.block.comparisonEnabled) return null;
			// The export sweep deliberately moves every visible divider together
			// for a clean video — user dragging never goes through this path.
			return splitTrack({
				apply: (pct) => this.block.setAllDividerPositions(pct),
			});
		}
		if (t.kind === "orbit") {
			if (this.block.volume3dViewportIds.length === 0) return null;
			return orbitTrack({ apply: (deg) => this.block.orbitTo(deg) });
		}
		if (t.kind === "slice") {
			if (this.block.orthoViewportIds.length === 0) return null;
			return sliceTrack({
				count: this.block.getSliceCount(),
				range: t.range,
				apply: (i) => this.block.setSliceIndex(i),
			});
		}
		return null;
	}

	/** Non-axis motion tracks the current layout supports — feeds the Export menu. */
	private updateMotionCapabilities(): void {
		this.toolbar.motionCapabilities = {
			orbit: this.block.volume3dViewportIds.length > 0,
			slice:
				this.block.orthoViewportIds.length > 0 &&
				this.block.getSliceCount() > 1,
		};
	}

	/** Drag of the comparison-side time slider under a split (dual time sliders). */
	private onComparisonSelectionChange(detail: ComparisonSelectionDetail): void {
		const comp = this.comparisonController;
		if (!comp?.isDynamic || !this.controller) return;
		const next: Selection = { ...comp.selection, [detail.name]: detail.value };
		comp.setSelection(next);
		const { name } = detail;
		const size = this.controller.meta.extra.find((d) => d.name === name)?.size;
		if (detail.together && size) {
			// A waits at its first or last position where B goes further.
			const index = detail.value - (this.axisOffsets[name] ?? 0);
			this.controller.setSelection({
				...this.controller.selection,
				[name]: Math.max(0, Math.min(size - 1, index)),
			});
			this.toolbar.selection = { ...this.controller.selection };
		} else if (this.links?.axes[name] === "offset") {
			this.axisOffsets[name] =
				detail.value - (this.controller.selection[name] ?? 0);
		}
		this.showComparisonSelection();
		this.block.render();
		this.emitState();
	}

	/**
	 * One composed still of what is on screen, at device-pixel resolution: the
	 * shared body of `saveImage` (which encodes it) and `getComposedFrame` (which
	 * hands back the pixels). `null` before a volume is set. `overlay` overrides
	 * the configured burn-in text.
	 */
	private composeFrame(overlay?: string): FrameComposer | null {
		if (!this.controller) return null;
		const stageRect = this.stage.getBoundingClientRect();
		const scale = window.devicePixelRatio || 1;
		const composer = new FrameComposer(
			stageRect.width * scale,
			stageRect.height * scale,
		);
		composer.compose(
			this.composeLayers(stageRect, scale),
			overlay ?? (this.exportBurnIn ? this.burnInText() : undefined),
		);
		return composer;
	}

	/** Cornerstone viewport canvases, positioned within the composed frame. */
	private composeLayers(stageRect: DOMRect, scale: number): CanvasLayer[] {
		const renderer = this.block.getRenderer();
		const split = this.block.comparisonEnabled;
		const layers: CanvasLayer[] = [];

		/** Place one viewport canvas; `side` decides which half of the split it keeps. */
		const push = (
			viewportId: string,
			side: "primary" | "comparison",
			frac: number,
			labels?: CanvasLayer["labels"],
		): void => {
			const canvas = renderer.canvas(viewportId);
			if (!canvas) return;
			const r = canvas.getBoundingClientRect();
			const dx = (r.left - stageRect.left) * scale;
			const dy = (r.top - stageRect.top) * scale;
			const dw = r.width * scale;
			const dh = r.height * scale;
			if (!split) {
				layers.push({ canvas, dx, dy, dw, dh, labels });
				return;
			}
			const clip =
				side === "primary"
					? { x: dx, y: dy, w: dw * frac, h: dh }
					: { x: dx + dw * frac, y: dy, w: dw * (1 - frac), h: dh };
			layers.push({ canvas, dx, dy, dw, dh, clip, labels });
		};

		for (const cell of this.block.getCells()) {
			const frac = split ? this.block.getDividerPosition(cell.cellId) / 100 : 1;
			const labels = this.block
				.getOrientationLabels(cell)
				.map(({ text, rect }) => ({
					text,
					x: (rect.left + rect.width / 2 - stageRect.left) * scale,
					y: (rect.top + rect.height / 2 - stageRect.top) * scale,
					px: LABEL_PX * scale,
				}));
			push(cell.primaryViewportId, "primary", frac, labels);
			if (split) push(cell.comparisonViewportId, "comparison", frac);
		}
		return layers;
	}

	/** Remember what a recording moves; the returned function puts it back. */
	private captureView(): () => void {
		const selection = this.controller?.isDynamic
			? { ...this.controller.selection }
			: null;
		const dividers = this.block.comparisonEnabled
			? this.block
					.getCells()
					.map(
						(c) => [c.cellId, this.block.getDividerPosition(c.cellId)] as const,
					)
			: [];
		const slices = this.block.getSlices();
		return () => {
			for (const { cellId, index } of slices)
				this.block.setSliceIndex(index, cellId);
			if (selection && this.controller?.isDynamic) {
				this.controller.setSelection(selection);
				this.toolbar.selection = selection;
				this.syncComparisonSelection();
			}
			for (const [cellId, pct] of dividers)
				this.block.setDividerPosition(cellId, pct);
		};
	}

	private async runRecording(detail: RecordDetail): Promise<void> {
		if (!this.controller || this.recording) return;
		const wasPlaying = this.driver.playing;
		this.driver.pause();
		this.toolbar.playing = false;

		const track = this.buildTrack(detail.track);
		if (!track) return;

		if (detail.track.kind === "orbit") this.block.beginOrbit();

		this.recording = true;
		this.toolbar.recording = true;
		this.toolbar.recordProgress = 0;

		const restoreView = this.captureView();

		try {
			const stageRect = this.stage.getBoundingClientRect();
			const scale = window.devicePixelRatio || 1;
			const composer = new FrameComposer(
				stageRect.width * scale,
				stageRect.height * scale,
			);
			const layersFor = () => this.composeLayers(stageRect, scale);
			const opts = {
				fps: this.toolbar.fps,
				// The divider's back-and-forth motion is already baked into the frame
				// sequence itself (`splitTrack` wraps in `pingpongTrack`), so this only
				// controls once-vs-loop playback — the user's own toolbar setting,
				// same as every other track kind.
				loop: this.toolbar.loop,
				onProgress: (done: number, total: number) => {
					this.toolbar.recordProgress = (done / total) * 100;
				},
				// The block knows when its viewports actually painted; without this
				// the recorder can only wait a couple of animation frames and hope.
				waitForRender: () => this.block.whenRendered(),
				overlayFor: this.exportBurnIn
					? (frame: number) => this.burnInText(frame, detail.track)
					: undefined,
			};

			const webm = detail.format === "webm";
			const blob = webm
				? await recordWebm(track, composer, layersFor, opts)
				: new Blob(
						[(await recordApng(track, composer, layersFor, opts)) as BlobPart],
						{ type: "image/png" },
					);
			const ext = webm ? "webm" : "png";

			this.downloadBlob(
				blob,
				`kvader-${detail.track.kind}-${Date.now()}.${ext}`,
			);
			this.dispatchEvent(
				new CustomEvent<RecordingCompleteDetail>("kvader-recording-complete", {
					detail: { blob, format: detail.format },
					bubbles: true,
					composed: true,
				}),
			);
		} finally {
			this.recording = false;
			this.toolbar.recording = false;
			if (detail.track.kind === "orbit") this.block.endOrbit();
			restoreView();
			this.block.render();
			if (wasPlaying) this.onPlaybackToggle(true);
		}
	}

	private downloadBlob(blob: Blob, filename: string): void {
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = filename;
		a.rel = "noopener";
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}

	// ─── State snapshot / restore ─────────────────────────────────

	/**
	 * A portable snapshot of what is on screen — the input to `StateCodec` and
	 * the thing that lets an exported notebook page reopen on the same slice,
	 * window and divider. Camera pose is deliberately omitted (see ViewerState).
	 */
	getState(): ViewerState {
		const state: ViewerState = {
			version: 1,
			layout: this.layout,
			selection: this.controller?.isDynamic
				? { ...this.controller.selection }
				: {},
			representation: this.controller?.representation ?? "magnitude",
		};
		// The live window/level the user set with the WindowLevel tool, falling
		// back to the representation's default range only before the viewport exists.
		if (this.controller)
			state.voi = this.block.getPrimaryVoi() ?? { ...this.controller.voiRange };
		if (this.block.comparisonEnabled) {
			state.divider = Object.fromEntries(
				this.block
					.getCells()
					.map((c) => [c.cellId, this.block.getDividerPosition(c.cellId)]),
			);
			if (this.links) state.links = structuredClone(this.links);
			state.comparisonVoi = this.block.getVoi("comparison");
			if (this.comparisonController?.isDynamic)
				state.comparisonSelection = { ...this.comparisonController.selection };
		}
		state.playback = { fps: this.toolbar.fps, loop: this.toolbar.loop };
		const curve = this.block.getVolume3dOpacityCurve();
		if (curve) state.opacityCurve = curve;
		const preset = this.block.getVolume3dPreset();
		if (preset) state.preset3d = preset;
		const opacity = this.block.getVolume3dOpacityScale();
		if (opacity !== 1) state.opacity3d = opacity;
		state.annotations = this.toolBinding.getSavedAnnotations();
		return state;
	}

	/** Best-effort restore. Missing pieces (no comparison, no time axis) are skipped. */
	async applyState(
		state: ViewerState,
		opts?: { silent?: boolean },
	): Promise<void> {
		if (state.layout !== this.layout) {
			this.setLayout(state.layout);
			// The rebuild re-attaches the volume and the comparison split; without
			// waiting, the divider and link policies below land on a split that
			// does not exist yet and are silently dropped.
			await this.layoutPending;
		}
		if (state.playback) {
			this.toolbar.fps = state.playback.fps;
			this.toolbar.loop = state.playback.loop;
			this.driver.configure(state.playback);
		}
		if (
			this.controller &&
			state.representation !== this.controller.representation
		)
			await this.applyRepresentation(state.representation);
		// A host may name only some of the axes (`view(select=...)`, or none at
		// all): the others stay where they are.
		if (this.controller?.isDynamic && state.selection)
			await this.applySelection({
				...this.controller.selection,
				...state.selection,
			});
		if (state.voi && this.controller) this.block.setPrimaryVoi(state.voi);
		this.apply3dState(state);
		if (this.block.comparisonEnabled) this.applyComparisonState(state);
		if (state.annotations) {
			this.toolBinding.setAnnotations(state.annotations);
			this.block.render();
		}
		if (opts?.silent) this.dispatchState(this.getState());
		else this.emitState();
	}

	private apply3dState(state: ViewerState): void {
		const preset = state.preset3d ?? null;
		if (preset !== this.block.getVolume3dPreset())
			this.block.setVolume3dPreset(preset);
		this.block.setVolume3dOpacityScale(state.opacity3d ?? 1);
		this.block.setVolume3dOpacityCurve(state.opacityCurve ?? null);
		this.refreshToolbar3d();
	}

	private applyLinkState(state: ViewerState): void {
		if (state.links && this.links) {
			const next: Links = structuredClone(state.links);
			for (const prop of ["camera", "voi"] as const)
				if (next[prop] !== this.links[prop])
					this.linkManager?.setPolicy(prop, next[prop]);
			this.links = next;
			this.toolbar.links = { ...next };
		}
		if (state.comparisonVoi)
			this.linkManager?.setComparisonVoi(state.comparisonVoi);
	}

	private applyComparisonState(state: ViewerState): void {
		if (typeof state.divider === "number") {
			this.block.setAllDividerPositions(state.divider);
		} else {
			for (const [cellId, pct] of Object.entries(state.divider ?? {}))
				this.block.setDividerPosition(cellId, pct);
		}
		this.applyLinkState(state);
		if (state.comparisonSelection && this.comparisonController?.isDynamic) {
			const selection = {
				...this.comparisonController.selection,
				...state.comparisonSelection,
			};
			this.comparisonController.setSelection(selection);
			// The differences are not part of the state; they follow from it.
			for (const [axis, index] of Object.entries(selection))
				this.axisOffsets[axis] =
					index - (this.controller?.selection[axis] ?? 0);
			this.showComparisonSelection();
			this.block.render();
		}
	}

	private dispatchState(detail: ViewerState): void {
		this.dispatchEvent(
			new CustomEvent<ViewerState>("kvader-state-change", {
				detail,
				bubbles: true,
				composed: true,
			}),
		);
	}

	private statePending = 0;

	/**
	 * Fired after any state-affecting interaction; the widget bridges it to the
	 * kernel. Coalesced to one event per frame so a slider drag (per-pointermove
	 * `@input`) does not snapshot + serialize on every frame.
	 */
	private emitState(): void {
		if (this.statePending) return;
		this.statePending = requestAnimationFrame(() => this.flushState());
	}

	/** Record and report a change that is still waiting for the next frame. */
	private flushState(): void {
		if (!this.statePending) return;
		cancelAnimationFrame(this.statePending);
		this.statePending = 0;
		const state = this.getState();
		this.recordHistory(state);
		this.dispatchState(state);
	}

	/** A view recorded before the comparison came up says nothing about the links. */
	private addComparisonToHistory(): void {
		const current = this.history[this.historyIndex];
		if (!current || (JSON.parse(current) as ViewerState).links) return;
		const state = this.getState();
		this.history[this.historyIndex] = JSON.stringify(state);
		this.dispatchState(state);
	}

	/** Push a snapshot unless it matches the current entry; drops the redo tail. */
	private recordHistory(state: ViewerState): void {
		// Serializing also flattens a caller's reactive proxies (Vue) and other
		// non-structured-cloneable wrappers, which is why this is JSON and not
		// structuredClone.
		const json = JSON.stringify(state);
		if (this.history[this.historyIndex] === json) return;
		this.history.splice(this.historyIndex + 1);
		this.history.push(json);
		if (this.history.length > KvaderViewerElement.HISTORY_LIMIT)
			this.history.shift();
		this.historyIndex = this.history.length - 1;
	}

	get canUndo(): boolean {
		return this.historyIndex > 0;
	}

	get canRedo(): boolean {
		return this.historyIndex < this.history.length - 1;
	}

	/** Step back one recorded view. No-op at the start of history. */
	async undo(): Promise<void> {
		this.flushState();
		if (!this.canUndo) return;
		this.historyIndex -= 1;
		await this.replayHistory();
	}

	/** Step forward one recorded view. No-op at the end of history. */
	async redo(): Promise<void> {
		this.flushState();
		if (!this.canRedo) return;
		this.historyIndex += 1;
		await this.replayHistory();
	}

	private async replayHistory(): Promise<void> {
		const target = this.history[this.historyIndex];
		if (!target) return;
		await this.applyState(JSON.parse(target) as ViewerState, { silent: true });
	}

	get currentController(): VolumeController | null {
		return this.controller;
	}

	get currentComparisonController(): VolumeController | null {
		return this.comparisonController;
	}
}

customElements.get("kvader-viewer") ||
	customElements.define("kvader-viewer", KvaderViewerElement);
