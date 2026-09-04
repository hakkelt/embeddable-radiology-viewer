import {
	AnimationDriver,
	type AnimationTrack,
	axisTrack,
	Block,
	type CanvasLayer,
	defaultLinks,
	FrameComposer,
	findTimeAxis,
	isLayoutPreset,
	type LayoutConfig,
	type LayoutPreset,
	LinkManager,
	type LinkPolicy,
	type Links,
	type LoopMode,
	type MotionTrack,
	type MouseToolBinding,
	orbitTrack,
	type PrimaryToolId,
	type Representation,
	recordApng,
	recordWebm,
	resolveAxisIndex,
	type Selection,
	type SessionAnnotation,
	sliceTrack,
	splitTrack,
	ToolBinding,
	type ToolConfig,
	type ViewerState,
	VolumeController,
	type VolumeSource,
} from "@volview/core";
import "./toolbar/Toolbar";
import { loadOrDefaultMouseBindings, saveMouseBindings } from "./toolbar/mouseBindingsStorage";
import {
	type ClearDiffDetail,
	type ComparisonSelectionDetail,
	type LinkChangeDetail,
	OUTPUT_SHORTCUTS,
	PRIMARY_TOOL_SHORTCUTS,
	type RecordDetail,
	type ToolbarExtraButton,
	type ToolbarGroupName,
	type VolumeToolbar,
} from "./toolbar/Toolbar";

/** Host options for the floating toolbar (spec §10 `toolbar: {...}`). */
export interface ToolbarOptions {
	position?: "top" | "bottom";
	autoHide?: boolean;
	/** Groups the host permits; omit a group name to remove it. */
	groups?: ToolbarGroupName[];
	/** Host-supplied buttons appended to the bar. */
	extra?: (ToolbarExtraButton & { onClick?: () => void })[];
}

/** key (lower-case) -> primary tool id, the inverse of `PRIMARY_TOOL_SHORTCUTS`. */
const KEY_TO_TOOL = new Map(
	Object.entries(PRIMARY_TOOL_SHORTCUTS).map(([id, key]) => [key, id]),
) as Map<string, PrimaryToolId>;

/**
 * `<volume-viewer>` — the implementation, not a wrapper. The React/Vue/Angular
 * packages (phase 4) generate or hand-write thin adapters around this
 * element; nothing about them is duplicated here.
 *
 * Renders inside an open shadow root (the `shadow-dom` spike found trusted
 * mouse interaction works unchanged there). Two instances on one page never
 * collide: each owns its own `Block`, which owns its own cornerstone
 * `RenderingEngine` — the fix for structural change 1.
 *
 * Phase 2 adds comparison: `setComparisonSource` brings up a second volume in
 * a divider split, with per-property link policies driven from the toolbar.
 */
export class VolumeViewerElement extends HTMLElement {
	private readonly block = new Block();
	private readonly toolBinding = new ToolBinding();
	private controller: VolumeController | null = null;
	private readonly stage: HTMLDivElement;
	private readonly toolbar: VolumeToolbar;
	private attachPromise: Promise<unknown> | null = null;
	private layout: LayoutConfig = "single";
	private toolConfig: ToolConfig | "default" = "default";
	/** Mouse-button -> tool mapping (spec §10 bindings menu), persisted to localStorage. */
	private mouseBindings: MouseToolBinding[] = loadOrDefaultMouseBindings();

	// ─── Comparison (phase 2) ────────────────────────────────────────────────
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

	// ─── Motion (phase 3) ────────────────────────────────────────────────────
	private readonly driver = new AnimationDriver();
	private recording = false;

	// ─── Undo / redo history (spec §14) ──────────────────────────────────────
	/**
	 * A ring of view snapshots. Every coalesced `emitState` that produces a
	 * state different from the current entry pushes onto it, discarding any
	 * redo tail. `undo()`/`redo()` walk the pointer and re-apply; capture is
	 * suppressed while they do so.
	 */
	private history: ViewerState[] = [];
	private historyIndex = -1;
	private static readonly HISTORY_LIMIT = 200;

	/** Burn-in overlay on exported frames (spec §9). Off by default. */
	private exportBurnIn = false;

	// ─── Host toolbar configuration (spec §10) ───────────────────────────────
	private extraButtons: (ToolbarExtraButton & { onClick?: () => void })[] = [];

	constructor() {
		super();
		const root = this.attachShadow({ mode: "open" });
		const style = document.createElement("style");
		style.textContent = `
      :host { display: block; position: relative; width: 100%; height: 100%; min-height: 200px; }
      .stage { position: absolute; inset: 0; }
    `;
		root.appendChild(style);

		this.stage = document.createElement("div");
		this.stage.className = "stage";
		root.appendChild(this.stage);

		this.toolbar = document.createElement("volume-toolbar") as VolumeToolbar;
		root.appendChild(this.toolbar);

		this.toolbar.addEventListener("vv-selection-change", (e) => {
			void this.applySelection((e as CustomEvent<Selection>).detail);
		});
		this.toolbar.addEventListener("vv-representation-change", (e) => {
			void this.applyRepresentation((e as CustomEvent<Representation>).detail);
		});
		this.toolbar.addEventListener("vv-compare-toggle", (e) => {
			void this.onCompareToggle((e as CustomEvent<boolean>).detail);
		});
		this.toolbar.addEventListener("vv-binding-change", (e) => {
			this.mouseBindings = (e as CustomEvent<MouseToolBinding[]>).detail;
			saveMouseBindings(this.mouseBindings);
			this.toolBinding.setupToolGroups(this.block.getCells(), this.effectiveToolConfig());
		});
		this.toolbar.addEventListener("vv-slice-change", (e) => {
			this.block.setSliceIndex((e as CustomEvent<number>).detail);
			this.emitState();
		});
		this.block.onSliceIndexChange = (index) => {
			this.toolbar.sliceIndex = index;
		};
		this.block.onDividerChange = () => {
			this.emitState();
		};
		this.toolbar.mouseBindings = this.mouseBindings;
		this.toolbar.addEventListener("vv-link-change", (e) => {
			void this.onLinkChange((e as CustomEvent<LinkChangeDetail>).detail);
		});
		this.toolbar.addEventListener("vv-clear-diff", (e) => {
			this.onClearDiff((e as CustomEvent<ClearDiffDetail>).detail);
		});
		this.toolbar.addEventListener("vv-playback-toggle", (e) => {
			this.onPlaybackToggle((e as CustomEvent<boolean>).detail);
		});
		this.toolbar.addEventListener("vv-fps-change", (e) => {
			this.driver.configure({ fps: (e as CustomEvent<number>).detail });
			this.emitState();
		});
		this.toolbar.addEventListener("vv-loop-change", (e) => {
			this.driver.configure({ loop: (e as CustomEvent<LoopMode>).detail });
			this.emitState();
		});
		this.toolbar.addEventListener("vv-record", (e) => {
			void this.runRecording((e as CustomEvent<RecordDetail>).detail);
		});
		this.toolbar.addEventListener("vv-comparison-selection-change", (e) => {
			this.onComparisonSelectionChange(
				(e as CustomEvent<ComparisonSelectionDetail>).detail,
			);
		});
		this.toolbar.addEventListener("vv-layout-change", (e) => {
			this.setLayout((e as CustomEvent<LayoutPreset>).detail);
			this.emitState();
		});
		this.toolbar.addEventListener("vv-tool-change", (e) => {
			this.setPrimaryTool((e as CustomEvent<PrimaryToolId>).detail);
		});
		this.toolbar.addEventListener("vv-clear-measurements", () => {
			this.toolBinding.clearAnnotations();
			this.block.getRenderingEngine().render();
		});
		this.toolbar.addEventListener("vv-reset-view", () => this.resetView());
		this.toolbar.addEventListener("vv-save-image", () => {
			void this.saveImage();
		});
		this.toolbar.addEventListener("vv-preset-change", (e) => {
			this.setVolume3dPreset((e as CustomEvent<string>).detail);
		});
		this.toolbar.addEventListener("vv-opacity-change", (e) => {
			this.setVolume3dOpacityScale((e as CustomEvent<number>).detail);
		});
		this.toolbar.addEventListener("vv-opacity-curve-change", (e) => {
			this.setVolume3dOpacityCurve(
				(e as CustomEvent<[number, number][]>).detail,
			);
		});
		this.toolbar.addEventListener("vv-extra-action", (e) => {
			const id = (e as CustomEvent<string>).detail;
			this.extraButtons.find((b) => b.id === id)?.onClick?.();
		});

		this.driver.onFrame = (frame) => this.onDriverFrame(frame);
		this.driver.onStop = () => {
			this.toolbar.playing = false;
		};
	}

	/** Reflected attributes — everything else is a property or a method. */
	static get observedAttributes(): string[] {
		return ["layout", "toolbar-position", "toolbar-auto-hide"];
	}

	attributeChangedCallback(
		name: string,
		_previous: string | null,
		value: string | null,
	): void {
		if (name === "toolbar-position") {
			this.toolbar.position = value === "top" ? "top" : "bottom";
			return;
		}
		if (name === "toolbar-auto-hide") {
			this.toolbar.autoHide = value !== null && value !== "false";
			return;
		}
		if (name !== "layout") return;
		if (value === null) return;
		if (isLayoutPreset(value)) {
			this.setLayout(value);
			return;
		}
		// Spec §10: an unusable value falls back to the documented default and
		// says so once — it never throws past the element and never renders a
		// layout the host did not ask for without a word.
		if (!this.warnedLayoutAttribute) {
			this.warnedLayoutAttribute = true;
			console.warn(
				`<volume-viewer>: unknown layout "${value}" — falling back to "single"`,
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
	}

	/**
	 * Spec §10: every control carries a single-key shortcut. Bound while the
	 * viewer (or anything in its shadow tree) holds focus, so two viewers on one
	 * page never both react and a key never fires while the host is typing
	 * elsewhere. A shortcut is ignored when focus is in a text field.
	 */
	private readonly onKeydown = (event: KeyboardEvent): void => {
		if (event.defaultPrevented) return;
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (!this.matches(":focus-within")) return;
		const target = event.composedPath()[0] as HTMLElement | undefined;
		if (target && /^(input|select|textarea)$/i.test(target.tagName)) return;
		if (target?.isContentEditable) return;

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

	/**
	 * A host that nests `<volume-viewer>` inside its own *closed* shadow root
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
			"<volume-viewer>: mounted inside a closed shadow root — unsupported. " +
				"External tooling cannot reach an element nested this way; host it " +
				"in an open shadow root (or the light DOM) instead.",
		);
	}

	disconnectedCallback(): void {
		window.removeEventListener("keydown", this.onKeydown);
		this.comparisonGen++;
		if (this.statePending) cancelAnimationFrame(this.statePending);
		this.statePending = 0;
		this.driver.pause();
		this.toolBinding.destroyAllToolGroups();
		this.linkManager?.destroy();
		this.linkManager = null;
		this.block.destroy();
		this.controller?.destroy();
		this.controller = null;
		this.comparisonController?.destroy();
		this.comparisonController = null;
	}

	/**
	 * Restrict the Layout menu. One entry hides the menu entirely (spec §10:
	 * "hidden when only one layout is permitted").
	 */
	setLayouts(layouts: LayoutPreset[]): void {
		this.toolbar.layouts = layouts.length > 0 ? layouts : ["single"];
	}

	/**
	 * Host-facing toolbar surface (spec §10 `toolbar: {...}`): where the bar
	 * floats, whether it rests at reduced opacity, which groups are permitted,
	 * and any extra buttons the host adds. Each field is independent — passing
	 * `{ groups }` alone leaves position and auto-hide untouched.
	 */
	configureToolbar(options: ToolbarOptions): void {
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
		if (this.block.getCells().length > 0) {
			this.block.setLayout(layout);
			this.afterLayoutChange(previous);
			this.updateMotionCapabilities();
			this.refreshSliceInfo();
		} else if (this.attachPromise) {
			// Called before the initial attach resolved — attach captured the old
			// layout, so re-apply once it is up.
			void this.attachPromise.then(() => {
				if (this.layout === layout) {
					this.block.setLayout(layout);
					this.afterLayoutChange(previous);
					this.updateMotionCapabilities();
					this.refreshSliceInfo();
				}
			});
		}
	}

	/**
	 * A layout change rebuilds every cell, so the volume, tool groups, VOI and
	 * comparison have to be re-established on the new viewports — otherwise
	 * switching from `single` to `mpr+3d` yields three empty panes.
	 */
	private afterLayoutChange(previous: LayoutConfig): void {
		if (previous === this.layout || !this.controller) {
			this.refreshToolbar3d();
			return;
		}
		const controller = this.controller;
		this.toolBinding.setupToolGroups(this.block.getCells(), this.effectiveToolConfig());
		this.layoutPending = (async () => {
			await this.block.setVolume(
				controller.activeVolumeId,
				this.block.getPrimaryVoi() ?? controller.voiRange,
			);
			this.block.setNearestInterpolation();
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
			this.toolbar.presets3d = Block.volume3dPresetNames();
		this.toolbar.preset3d =
			this.block.getVolume3dPreset() ?? this.toolbar.presets3d[0] ?? null;
		this.toolbar.opacity3d = this.block.getVolume3dOpacityScale();
		this.syncOpacityCurve();
	}

	/** Push the single-layout slice index/count to the toolbar (spec §10 "single" slice field). */
	private refreshSliceInfo(): void {
		if (this.layout !== "single") return;
		this.toolbar.sliceCount = this.block.getSliceCount();
		this.toolbar.sliceIndex = this.block.getSliceIndex();
	}

	// ─── Manipulation / Measure / 3D / Output actions (spec §10) ────────────

	/** Give the primary mouse button to one tool — Manipulation and Measure are one radio set. */
	setPrimaryTool(id: PrimaryToolId): void {
		this.toolBinding.setPrimaryTool(id);
		this.toolbar.primaryTool = id;
	}

	getPrimaryTool(): PrimaryToolId {
		return this.toolBinding.getPrimaryTool();
	}

	/** Session annotations: readable and writable, never persisted (spec §1). */
	getAnnotations(): SessionAnnotation[] {
		return this.toolBinding.getAnnotations();
	}

	setAnnotations(annotations: SessionAnnotation[]): void {
		this.toolBinding.setAnnotations(annotations);
		this.block.getRenderingEngine().render();
	}

	clearAnnotations(): void {
		this.toolBinding.clearAnnotations();
		this.block.getRenderingEngine().render();
	}

	setVolume3dPreset(name: string): void {
		this.block.setVolume3dPreset(name);
		this.toolbar.preset3d = name;
		this.syncOpacityCurve();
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

	/** Spec §10: the draggable opacity transfer graph's control points. */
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
	 * live representation's range is the whole point (spec §5: reset after a
	 * representation change must not land on a blank image).
	 */
	resetView(): void {
		this.block.resetCameras();
		if (this.controller) this.block.setPrimaryVoi(this.controller.voiRange);
		this.block.getRenderingEngine().render();
		this.emitState();
	}

	/**
	 * Save the composed frame — every viewport canvas, clipped by the divider,
	 * exactly as the recorder composes an animation frame. Downloaded as a PNG.
	 */
	async saveImage(): Promise<Blob | null> {
		if (!this.controller) return null;
		const stageRect = this.stage.getBoundingClientRect();
		const scale = window.devicePixelRatio || 1;
		const composer = new FrameComposer(
			stageRect.width * scale,
			stageRect.height * scale,
		);
		composer.compose(
			this.composeLayers(stageRect, scale),
			this.exportBurnIn ? this.burnInText() : undefined,
		);
		const blob = await composer.toBlob("image/png");
		if (blob) this.downloadBlob(blob, `volview-${Date.now()}.png`);
		return blob;
	}

	/** Host control over what an export contains beyond the pixels (spec §9). */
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
		if (this.controller?.meta.dtype.startsWith("complex"))
			parts.push(this.controller.representation);
		return parts.length ? parts.join("  ·  ") : "VolView";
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
		if (!this.controller) return null;
		const stageRect = this.stage.getBoundingClientRect();
		const scale = window.devicePixelRatio || 1;
		const composer = new FrameComposer(
			stageRect.width * scale,
			stageRect.height * scale,
		);
		const overlay =
			opts.overlay ?? (this.exportBurnIn ? this.burnInText() : undefined);
		composer.compose(this.composeLayers(stageRect, scale), overlay);
		return {
			width: composer.width,
			height: composer.height,
			data: composer.rgba(),
		};
	}

	setToolConfig(config: ToolConfig | "default"): void {
		this.toolConfig = config;
		if (this.block.getCells().length > 0)
			this.toolBinding.setupToolGroups(this.block.getCells(), this.effectiveToolConfig());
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
			this.toolConfig !== "default" ? this.toolConfig.activeAnnotations : undefined;
		return {
			bindings: hostBindings ?? this.mouseBindings,
			activeAnnotations: hostAnnotations,
		};
	}

	/** The one entry point: hand the element a VolumeSource and it renders. */
	async setSource(source: VolumeSource): Promise<void> {
		if (this.attachPromise) await this.attachPromise;
		else this.attachPromise = this.block.attach(this.stage, this.layout);
		await this.attachPromise;

		// A new primary invalidates any existing comparison and stops playback.
		this.driver.pause();
		this.toolbar.playing = false;
		this.teardownComparison();

		this.controller?.destroy();
		this.controller = await VolumeController.create(source);
		// Progressive load (spec §13): when the controller paints a coarse
		// pyramid level first, re-point the viewport at the full-resolution
		// build once it lands.
		this.controller.onVolumeRefined = (volumeId) => {
			const voi = this.controller?.voiRange;
			if (!voi) return;
			void this.block.setVolume(volumeId, voi).then(() => {
				this.block.setNearestInterpolation();
				this.block.getRenderingEngine().render();
			});
		};

		this.toolBinding.setupToolGroups(this.block.getCells(), this.effectiveToolConfig());
		await this.block.setVolume(
			this.controller.activeVolumeId,
			this.controller.voiRange,
		);
		this.block.setNearestInterpolation();

		this.toolbar.meta = this.controller.meta;
		this.toolbar.selection = this.controller.selection;
		this.toolbar.representation = this.controller.representation;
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
		let built = false;
		if (
			!this.comparisonController ||
			this.comparisonControllerSource !== this.comparisonSource
		) {
			const next = await VolumeController.create(this.comparisonSource);
			if (gen !== this.comparisonGen) {
				next.destroy();
				return;
			}
			this.comparisonController?.destroy();
			this.comparisonController = next;
			this.comparisonControllerSource = this.comparisonSource;
			built = true;
		}
		const comparison = this.comparisonController;

		try {
			const pairs = this.block.enableComparison();
			this.toolBinding.addComparisonViewports(
				this.block.getCells(),
				this.block.getRenderingEngine().id,
			);
			await this.block.setComparisonVolume(
				comparison.activeVolumeId,
				comparison.voiRange,
			);
			if (gen !== this.comparisonGen) return;
			this.block.setNearestInterpolation();

			this.linkManager = new LinkManager(this.block.getRenderingEngine());
			this.linkManager.setPairs(pairs);

			// Fresh volume -> derive defaults; a re-show keeps the user's choices.
			if (built || !this.links) {
				this.links = defaultLinks(this.controller.meta, comparison.meta);
				for (const k of Object.keys(this.axisOffsets))
					delete this.axisOffsets[k];
			}

			this.linkManager.initPolicy("camera", this.links.camera);
			this.linkManager.initPolicy("voi", this.links.voi);
			this.syncComparisonSelection();
			// Representation is not a link property — it is always synced while a
			// comparison is active, unconditionally.
			await this.syncComparisonRepresentation(this.controller.representation);
			if (gen !== this.comparisonGen) return;

			this.toolbar.comparisonSelection = comparison.isDynamic
				? { ...comparison.selection }
				: {};
			this.toolbar.comparisonMeta = comparison.meta;
			this.toolbar.links = { ...this.links };
			this.toolbar.compareActive = true;
		} catch (err) {
			if (gen === this.comparisonGen) {
				this.teardownComparison();
				this.toolbar.compareActive = false;
			}
			throw err;
		}
	}

	private teardownComparison(): void {
		if (!this.block.comparisonEnabled && !this.linkManager) return;
		this.linkManager?.destroy();
		this.linkManager = null;
		if (this.block.comparisonEnabled) {
			this.toolBinding.removeComparisonViewports(
				this.block.getCells(),
				this.block.getRenderingEngine().id,
			);
			this.block.disableComparison();
		}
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
	}

	private async applySelection(sel: Selection): Promise<void> {
		if (!this.controller?.isDynamic) return;
		this.controller.setSelection(sel);
		this.toolbar.selection = { ...sel };
		this.syncComparisonSelection();
		this.block.getRenderingEngine().render();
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
			this.block.getRenderingEngine().render();
		}
		this.toolbar.comparisonSelection = {
			...this.comparisonController.selection,
		};
	}

	private async applyRepresentation(repr: Representation): Promise<void> {
		if (!this.controller) return;
		const volumeId = await this.controller.setRepresentation(repr);
		await this.block.setVolume(volumeId, this.controller.voiRange);
		this.block.setNearestInterpolation();
		this.toolbar.representation = repr;
		// Representation is always synced while a comparison is active — it is
		// not a link property (see `activateComparison`).
		if (this.block.comparisonEnabled) await this.syncComparisonRepresentation(repr);
		this.emitState();
	}

	private async syncComparisonRepresentation(
		repr: Representation,
	): Promise<void> {
		if (!this.comparisonController) return;
		const id = await this.comparisonController.setRepresentation(repr);
		await this.block.setComparisonVolume(
			id,
			this.comparisonController.voiRange,
		);
		this.block.setNearestInterpolation();
	}

	// ─── Motion (phase 3) ────────────────────────────────────────────────────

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
			// Stall-don't-skip (spec §9): the clock may not step onto a frame whose
			// slices are not resident yet. It holds instead, and we warm that frame.
			this.driver.canAdvanceTo = (frame) => {
				const c = this.controller;
				if (!c?.isDynamic) return true;
				return c.isSelectionResident({ ...c.selection, [axisName]: frame });
			};
			this.driver.onStall = (frame) => {
				this.toolbar.buffering = true;
				const c = this.controller;
				if (c?.isDynamic)
					c.prefetchSelections([{ ...c.selection, [axisName]: frame }]);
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

	private onDriverFrame(frame: number): void {
		if (!this.controller?.isDynamic) return;
		const timeAxis = findTimeAxis(this.controller.meta.extra);
		if (!timeAxis) return;
		const sel: Selection = {
			...this.controller.selection,
			[timeAxis.name]: frame,
		};
		this.controller.setSelection(sel);
		this.toolbar.selection = sel;
		this.toolbar.buffering = !this.controller.isSelectionResident(sel);
		this.syncComparisonSelection();
		this.block.getRenderingEngine().render();
	}

	/** An axis track whose `seek` drives the primary selection and re-renders. */
	private buildAxisTrack(name: string, range?: [number, number]): MotionTrack {
		const dim = this.controller?.meta.extra.find((d) => d.name === name);
		return axisTrack(name, {
			size: dim?.size ?? 1,
			range,
			apply: (index) => {
				if (!this.controller?.isDynamic) return;
				const sel: Selection = { ...this.controller.selection, [name]: index };
				this.controller.setSelection(sel);
				this.toolbar.selection = sel;
				this.toolbar.buffering = !this.controller.isSelectionResident(sel);
				this.syncComparisonSelection();
				this.block.getRenderingEngine().render();
			},
			// Playback ↔ Prefetcher: on every frame the driver hands us the next
			// N positions in the sweep direction; warm them at tier 2 so the step
			// after this one is already resident.
			prefetch: (indices) => {
				const c = this.controller;
				if (!c?.isDynamic) return;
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
		this.toolbar.comparisonSelection = next;
		// Keep a manual nudge sticky: if the axis is held at a fixed offset,
		// re-capture that offset from the value the user just set.
		if (this.links?.axes[detail.name] === "offset") {
			const prim = this.controller.selection[detail.name] ?? 0;
			this.axisOffsets[detail.name] = detail.value - prim;
		}
		this.block.getRenderingEngine().render();
		this.emitState();
	}

	/** Cornerstone viewport canvases, positioned within the composed frame. */
	private composeLayers(stageRect: DOMRect, scale: number): CanvasLayer[] {
		const engine = this.block.getRenderingEngine();
		const layers: CanvasLayer[] = [];
		for (const cell of this.block.getCells()) {
			const dividerFrac = this.block.comparisonEnabled
				? this.block.getDividerPosition(cell.cellId) / 100
				: 1;
			const primary = engine.getViewport(cell.primaryViewportId)?.getCanvas?.();
			if (primary) {
				const r = primary.getBoundingClientRect();
				const dx = (r.left - stageRect.left) * scale;
				const dy = (r.top - stageRect.top) * scale;
				const dw = r.width * scale;
				const dh = r.height * scale;
				layers.push(
					this.block.comparisonEnabled
						? {
								canvas: primary,
								dx,
								dy,
								dw,
								dh,
								clip: { x: dx, y: dy, w: dw * dividerFrac, h: dh },
							}
						: { canvas: primary, dx, dy, dw, dh },
				);
			}
			if (this.block.comparisonEnabled) {
				const comparison = engine
					.getViewport(cell.comparisonViewportId)
					?.getCanvas?.();
				if (comparison) {
					const r = comparison.getBoundingClientRect();
					const dx = (r.left - stageRect.left) * scale;
					const dy = (r.top - stageRect.top) * scale;
					const dw = r.width * scale;
					const dh = r.height * scale;
					layers.push({
						canvas: comparison,
						dx,
						dy,
						dw,
						dh,
						clip: {
							x: dx + dw * dividerFrac,
							y: dy,
							w: dw * (1 - dividerFrac),
							h: dh,
						},
					});
				}
			}
		}
		return layers;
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

		const savedSelection = this.controller.isDynamic
			? { ...this.controller.selection }
			: null;
		const savedDividers = this.block.comparisonEnabled
			? new Map(
					this.block
						.getCells()
						.map((c) => [c.cellId, this.block.getDividerPosition(c.cellId)]),
				)
			: null;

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
				overlayFor: this.exportBurnIn
					? (frame: number) => this.burnInText(frame, detail.track)
					: undefined,
			};

			let blob: Blob;
			let ext: string;
			if (detail.format === "webm") {
				blob = await recordWebm(track, composer, layersFor, opts);
				ext = "webm";
			} else {
				const bytes = await recordApng(track, composer, layersFor, opts);
				blob = new Blob([bytes as BlobPart], { type: "image/png" });
				ext = "png";
			}

			this.downloadBlob(
				blob,
				`volview-${detail.track.kind}-${Date.now()}.${ext}`,
			);
			this.dispatchEvent(
				new CustomEvent("vv-recording-complete", {
					detail: { blob, format: detail.format },
					bubbles: true,
					composed: true,
				}),
			);
		} finally {
			this.recording = false;
			this.toolbar.recording = false;
			if (detail.track.kind === "orbit") this.block.endOrbit();
			if (savedSelection && this.controller?.isDynamic) {
				this.controller.setSelection(savedSelection);
				this.toolbar.selection = savedSelection;
				this.syncComparisonSelection();
			}
			if (savedDividers) {
				for (const [cellId, pct] of savedDividers)
					this.block.setDividerPosition(cellId, pct);
			}
			this.block.getRenderingEngine().render();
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

	// ─── State snapshot / restore (phase 5) ─────────────────────────────────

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
			if (this.comparisonController?.isDynamic)
				state.comparisonSelection = { ...this.comparisonController.selection };
		}
		state.playback = { fps: this.toolbar.fps, loop: this.toolbar.loop };
		const curve = this.block.getVolume3dOpacityCurve();
		if (curve) state.opacityCurve = curve;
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
		if (this.controller?.isDynamic && state.selection)
			await this.applySelection(state.selection);
		if (state.voi && this.controller) this.block.setPrimaryVoi(state.voi);
		this.block.setVolume3dOpacityCurve(state.opacityCurve ?? null);
		this.syncOpacityCurve();
		if (this.block.comparisonEnabled) {
			if (state.divider) {
				for (const [cellId, pct] of Object.entries(state.divider))
					this.block.setDividerPosition(cellId, pct);
			}
			if (state.links && this.links) {
				const next: Links = structuredClone(state.links);
				this.links = next;
				this.linkManager?.initPolicy("camera", next.camera);
				this.linkManager?.initPolicy("voi", next.voi);
				this.toolbar.links = { ...next };
			}
			if (state.comparisonSelection && this.comparisonController?.isDynamic) {
				this.comparisonController.setSelection(state.comparisonSelection);
				this.toolbar.comparisonSelection = { ...state.comparisonSelection };
				this.block.getRenderingEngine().render();
			}
		}
		if (opts?.silent) {
			this.dispatchEvent(
				new CustomEvent<ViewerState>("vv-state-change", {
					detail: this.getState(),
					bubbles: true,
					composed: true,
				}),
			);
		} else {
			this.emitState();
		}
	}

	private statePending = 0;

	/**
	 * Fired after any state-affecting interaction; the widget bridges it to the
	 * kernel. Coalesced to one event per frame so a slider drag (per-pointermove
	 * `@input`) does not snapshot + serialize on every frame.
	 */
	private emitState(): void {
		if (this.statePending) return;
		this.statePending = requestAnimationFrame(() => {
			this.statePending = 0;
			const state = this.getState();
			this.recordHistory(state);
			this.dispatchEvent(
				new CustomEvent<ViewerState>("vv-state-change", {
					detail: state,
					bubbles: true,
					composed: true,
				}),
			);
		});
	}

	/** Push a snapshot unless it matches the current entry; drops the redo tail. */
	private recordHistory(state: ViewerState): void {
		const current = this.history[this.historyIndex];
		if (current && JSON.stringify(current) === JSON.stringify(state)) return;
		this.history.splice(this.historyIndex + 1);
		// A plain JSON clone: ViewerState is JSON by definition (it is the
		// StateCodec input), and it survives a caller that hands us reactive
		// proxies (Vue) or other non-structured-cloneable wrappers.
		this.history.push(JSON.parse(JSON.stringify(state)) as ViewerState);
		if (this.history.length > VolumeViewerElement.HISTORY_LIMIT)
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
		if (!this.canUndo) return;
		this.historyIndex -= 1;
		await this.replayHistory();
	}

	/** Step forward one recorded view. No-op at the end of history. */
	async redo(): Promise<void> {
		if (!this.canRedo) return;
		this.historyIndex += 1;
		await this.replayHistory();
	}

	private async replayHistory(): Promise<void> {
		const target = this.history[this.historyIndex];
		if (!target) return;
		await this.applyState(JSON.parse(JSON.stringify(target)) as ViewerState, {
			silent: true,
		});
	}

	get currentController(): VolumeController | null {
		return this.controller;
	}

	get currentComparisonController(): VolumeController | null {
		return this.comparisonController;
	}
}

customElements.get("volume-viewer") ||
	customElements.define("volume-viewer", VolumeViewerElement);
