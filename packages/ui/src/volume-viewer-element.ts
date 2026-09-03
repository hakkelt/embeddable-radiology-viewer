import {
  Block,
  ToolBinding,
  VolumeController,
  type LayoutConfig,
  type Representation,
  type Selection,
  type ToolConfig,
  type VolumeSource,
} from '@volview/core';
import './toolbar/Toolbar';
import type { VolumeToolbar } from './toolbar/Toolbar';

/**
 * `<volume-viewer>` — the implementation, not a wrapper. The React/Vue/Angular
 * packages (phase 4) generate or hand-write thin adapters around this
 * element; nothing about them is duplicated here.
 *
 * Renders inside an open shadow root (the `shadow-dom` spike found trusted
 * mouse interaction works unchanged there). Two instances on one page never
 * collide: each owns its own `Block`, which owns its own cornerstone
 * `RenderingEngine` — the fix for structural change 1.
 */
export class VolumeViewerElement extends HTMLElement {
  private readonly block = new Block();
  private readonly toolBinding = new ToolBinding();
  private controller: VolumeController | null = null;
  private readonly stage: HTMLDivElement;
  private readonly toolbar: VolumeToolbar;
  private attachPromise: Promise<unknown> | null = null;
  private layout: LayoutConfig = 'single';
  private toolConfig: ToolConfig | 'default' = 'default';

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { display: block; position: relative; width: 100%; height: 100%; min-height: 200px; }
      .stage { position: absolute; inset: 0; }
    `;
    root.appendChild(style);

    this.stage = document.createElement('div');
    this.stage.className = 'stage';
    root.appendChild(this.stage);

    this.toolbar = document.createElement('volume-toolbar') as VolumeToolbar;
    root.appendChild(this.toolbar);

    this.toolbar.addEventListener('vv-selection-change', (e) => {
      void this.applySelection((e as CustomEvent<Selection>).detail);
    });
    this.toolbar.addEventListener('vv-representation-change', (e) => {
      void this.applyRepresentation((e as CustomEvent<Representation>).detail);
    });
  }

  connectedCallback(): void {
    this.attachPromise = this.block.attach(this.stage, this.layout);
  }

  disconnectedCallback(): void {
    this.toolBinding.destroyAllToolGroups();
    this.block.destroy();
    this.controller?.destroy();
    this.controller = null;
  }

  setLayout(layout: LayoutConfig): void {
    this.layout = layout;
    if (this.block.getCells().length > 0) this.block.setLayout(layout);
  }

  setToolConfig(config: ToolConfig | 'default'): void {
    this.toolConfig = config;
    if (this.block.getCells().length > 0) this.toolBinding.setupToolGroups(this.block.getCells(), this.toolConfig);
  }

  /** The one entry point: hand the element a VolumeSource and it renders. */
  async setSource(source: VolumeSource): Promise<void> {
    if (this.attachPromise) await this.attachPromise;
    else this.attachPromise = this.block.attach(this.stage, this.layout);
    await this.attachPromise;

    this.controller?.destroy();
    this.controller = await VolumeController.create(source);

    this.toolBinding.setupToolGroups(this.block.getCells(), this.toolConfig);
    await this.block.setVolume(this.controller.activeVolumeId, this.controller.voiRange);
    this.block.setNearestInterpolation();

    this.toolbar.meta = this.controller.meta;
    this.toolbar.selection = this.controller.selection;
    this.toolbar.representation = this.controller.representation;
  }

  private async applySelection(sel: Selection): Promise<void> {
    if (!this.controller?.isDynamic) return;
    this.controller.setSelection(sel);
    this.toolbar.selection = { ...sel };
    this.block.getRenderingEngine().render();
  }

  private async applyRepresentation(repr: Representation): Promise<void> {
    if (!this.controller) return;
    const volumeId = await this.controller.setRepresentation(repr);
    await this.block.setVolume(volumeId, this.controller.voiRange);
    this.block.setNearestInterpolation();
    this.toolbar.representation = repr;
  }

  get currentController(): VolumeController | null {
    return this.controller;
  }
}

customElements.get('volume-viewer') || customElements.define('volume-viewer', VolumeViewerElement);
