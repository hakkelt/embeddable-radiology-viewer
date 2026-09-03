import {
	Block,
	defaultLinks,
	type LayoutConfig,
	LinkManager,
	type LinkPolicy,
	type Links,
	type Representation,
	resolveAxisIndex,
	type Selection,
	ToolBinding,
	type ToolConfig,
	VolumeController,
	type VolumeSource,
} from "@volview/core";
import "./toolbar/Toolbar";
import type {
	ClearDiffDetail,
	LinkChangeDetail,
	VolumeToolbar,
} from "./toolbar/Toolbar";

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
		this.toolbar.addEventListener("vv-divider-change", (e) => {
			this.block.setDividerPosition((e as CustomEvent<number>).detail);
		});
		this.block.onDividerChange = (pct) => {
			this.toolbar.dividerPosition = pct;
		};
		this.toolbar.addEventListener("vv-link-change", (e) => {
			void this.onLinkChange((e as CustomEvent<LinkChangeDetail>).detail);
		});
		this.toolbar.addEventListener("vv-clear-diff", (e) => {
			this.onClearDiff((e as CustomEvent<ClearDiffDetail>).detail);
		});
	}

	connectedCallback(): void {
		this.attachPromise = this.block.attach(this.stage, this.layout);
	}

	disconnectedCallback(): void {
		this.comparisonGen++;
		this.toolBinding.destroyAllToolGroups();
		this.linkManager?.destroy();
		this.linkManager = null;
		this.block.destroy();
		this.controller?.destroy();
		this.controller = null;
		this.comparisonController?.destroy();
		this.comparisonController = null;
	}

	setLayout(layout: LayoutConfig): void {
		this.layout = layout;
		if (this.block.getCells().length > 0) this.block.setLayout(layout);
	}

	setToolConfig(config: ToolConfig | "default"): void {
		this.toolConfig = config;
		if (this.block.getCells().length > 0)
			this.toolBinding.setupToolGroups(this.block.getCells(), this.toolConfig);
	}

	/** The one entry point: hand the element a VolumeSource and it renders. */
	async setSource(source: VolumeSource): Promise<void> {
		if (this.attachPromise) await this.attachPromise;
		else this.attachPromise = this.block.attach(this.stage, this.layout);
		await this.attachPromise;

		// A new primary invalidates any existing comparison.
		this.teardownComparison();

		this.controller?.destroy();
		this.controller = await VolumeController.create(source);

		this.toolBinding.setupToolGroups(this.block.getCells(), this.toolConfig);
		await this.block.setVolume(
			this.controller.activeVolumeId,
			this.controller.voiRange,
		);
		this.block.setNearestInterpolation();

		this.toolbar.meta = this.controller.meta;
		this.toolbar.selection = this.controller.selection;
		this.toolbar.representation = this.controller.representation;

		if (this.comparisonSource && this.compareEnabled)
			await this.activateComparison();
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

			this.linkManager.setPolicy("camera", this.links.camera);
			this.linkManager.setPolicy("voi", this.links.voi);
			this.syncComparisonSelection();
			if (this.links.repr === "linked")
				await this.syncComparisonRepresentation(this.controller.representation);
			if (gen !== this.comparisonGen) return;

			this.toolbar.comparisonMeta = comparison.meta;
			this.toolbar.links = { ...this.links };
			this.toolbar.compareActive = true;
			this.toolbar.dividerPosition = this.block.getDividerPosition();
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
	}

	private async onLinkChange(detail: LinkChangeDetail): Promise<void> {
		if (!this.links || !this.controller || !this.comparisonController) return;
		const { prop, policy } = detail;

		if (prop === "camera" || prop === "voi") {
			this.links[prop] = policy;
			this.linkManager?.setPolicy(prop, policy);
		} else if (prop === "repr") {
			this.links.repr = policy === "free" ? "free" : "linked";
			if (this.links.repr === "linked")
				await this.syncComparisonRepresentation(this.controller.representation);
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
	}

	private async applyRepresentation(repr: Representation): Promise<void> {
		if (!this.controller) return;
		const volumeId = await this.controller.setRepresentation(repr);
		await this.block.setVolume(volumeId, this.controller.voiRange);
		this.block.setNearestInterpolation();
		this.toolbar.representation = repr;
		if (this.links?.repr === "linked")
			await this.syncComparisonRepresentation(repr);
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

	get currentController(): VolumeController | null {
		return this.controller;
	}

	get currentComparisonController(): VolumeController | null {
		return this.comparisonController;
	}
}

customElements.get("volume-viewer") ||
	customElements.define("volume-viewer", VolumeViewerElement);
