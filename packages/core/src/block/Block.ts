import { Enums, RenderingEngine, type Types } from '@cornerstonejs/core';
import { createRenderingEngine, ensureCornerstoneInitialized } from '../init';
import type { CustomLayout, LayoutConfig, LayoutPreset, Point3, VOIRange, ViewportType } from '../model/types';

const { ViewportType: CSViewportType, OrientationAxis } = Enums;

/** Hard ceiling of four cells per block — see the implementation plan, phase 1e. */
export const MAX_CELLS = 4;

export interface Cell {
  cellId: string;
  element: HTMLDivElement;
  viewportType: ViewportType;
  /** Cornerstone viewport id for the primary (always-created) viewport. */
  primaryViewportId: string;
  /**
   * Id reserved for the comparison viewport up front, so enabling comparison
   * (phase 2) is not a re-layout — but the cornerstone viewport itself is
   * only created lazily, by `Block.enableComparison(cellId)`.
   */
  comparisonViewportId: string;
  comparisonElement: HTMLDivElement | null;
}

function resolvePreset(preset: LayoutPreset): CustomLayout {
  switch (preset) {
    case 'single':
      return { rows: [{ viewports: ['axial'] }] };
    case 'mpr':
      return { rows: [{ viewports: ['axial', 'coronal', 'sagittal'] }] };
    case 'mpr+3d':
      return { rows: [{ viewports: ['axial', 'coronal', 'sagittal', '3d'] }] };
    default:
      return { rows: [{ viewports: ['axial'] }] };
  }
}

function isPreset(layout: LayoutConfig): layout is LayoutPreset {
  return typeof layout === 'string';
}

export function mapViewportType(vt: ViewportType): Enums.ViewportType {
  return vt === '3d' ? CSViewportType.VOLUME_3D : CSViewportType.ORTHOGRAPHIC;
}

export function mapOrientation(vt: ViewportType): Enums.OrientationAxis {
  switch (vt) {
    case 'axial':
      return OrientationAxis.AXIAL;
    case 'coronal':
      return OrientationAxis.CORONAL;
    case 'sagittal':
      return OrientationAxis.SAGITTAL;
    default:
      return OrientationAxis.AXIAL;
  }
}

let blockSeq = 0;

/**
 * One block per viewer: a DOM layout of up to four cells sharing one
 * cornerstone `RenderingEngine` (a per-instance engine — see init.ts,
 * structural change 1 — so two blocks on one page never collide) and one
 * toolbar. Descends from the earlier `ViewportManager`; `resolvePreset`,
 * `mapViewportType`, `mapOrientation` carry over near verbatim.
 */
export class Block {
  readonly blockId = `block-${++blockSeq}`;
  private renderingEngine: RenderingEngine | null = null;
  private cells: Cell[] = [];
  private gridElement: HTMLDivElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private container: HTMLElement | null = null;

  async attach(container: HTMLElement, layout: LayoutConfig, background: Point3 = [0, 0, 0]): Promise<Cell[]> {
    await ensureCornerstoneInitialized();
    this.container = container;
    this.renderingEngine = createRenderingEngine(this.blockId);
    return this.setLayout(layout, background);
  }

  setLayout(layout: LayoutConfig, background: Point3 = [0, 0, 0]): Cell[] {
    if (!this.renderingEngine || !this.container) {
      throw new Error('Block.attach() must be called before setLayout()');
    }
    this.destroyLayout();

    const resolved = isPreset(layout) ? resolvePreset(layout) : layout;
    const cellCount = resolved.rows.reduce((n, row) => n + row.viewports.length, 0);
    if (cellCount > MAX_CELLS) {
      throw new Error(`Layout requests ${cellCount} cells; a Block holds at most ${MAX_CELLS}.`);
    }

    const grid = document.createElement('div');
    grid.style.cssText = 'display:flex;flex-direction:column;width:100%;height:100%;overflow:hidden;';
    this.gridElement = grid;

    let cellIndex = 0;
    const viewportInputs: Types.PublicViewportInput[] = [];

    for (const row of resolved.rows) {
      const rowEl = document.createElement('div');
      rowEl.style.cssText = 'display:flex;flex-direction:row;flex:1;min-height:0;overflow:hidden;';

      for (const vpType of row.viewports) {
        const cellEl = document.createElement('div');
        cellEl.style.cssText = 'flex:1;min-width:0;position:relative;overflow:hidden;';

        const primaryEl = document.createElement('div');
        primaryEl.style.cssText = 'width:100%;height:100%;';
        primaryEl.oncontextmenu = (e) => e.preventDefault();
        cellEl.appendChild(primaryEl);
        rowEl.appendChild(cellEl);

        const cellId = `${this.blockId}_cell_${cellIndex}`;
        const primaryViewportId = `${cellId}_primary`;
        const comparisonViewportId = `${cellId}_comparison`;
        cellIndex++;

        this.cells.push({
          cellId,
          element: primaryEl,
          viewportType: vpType,
          primaryViewportId,
          comparisonViewportId,
          comparisonElement: null,
        });

        viewportInputs.push({
          viewportId: primaryViewportId,
          element: primaryEl,
          type: mapViewportType(vpType),
          defaultOptions: { orientation: mapOrientation(vpType), background },
        });
      }

      grid.appendChild(rowEl);
    }

    this.container.appendChild(grid);
    this.renderingEngine.setViewports(viewportInputs);

    this.resizeObserver = new ResizeObserver(() => this.renderingEngine?.resize());
    this.resizeObserver.observe(this.container);

    return [...this.cells];
  }

  /** Set nearest-neighbour interpolation on every viewport actor — quantitative images should never have voxel values invented. */
  setNearestInterpolation(): void {
    if (!this.renderingEngine) return;
    for (const cell of this.cells) {
      const viewport = this.renderingEngine.getViewport(cell.primaryViewportId) as Types.IVolumeViewport | undefined;
      const actor = viewport?.getDefaultActor?.()?.actor as Types.VolumeActor | undefined;
      actor?.getProperty().setInterpolationType(Enums.InterpolationType.NEAREST);
    }
  }

  /**
   * `voiRange`, when given, is set explicitly on every viewport after the
   * volume is attached. cornerstone's own default-VOI inference does not
   * reliably pick up the per-volume metadata this package writes (observed:
   * a magnitude volume with values in [0, 1] initializing to the generic
   * [0, 1024] default and rendering black) — exactly the "reset-window
   * reads the wrong range" failure the data model's `valueRanges` exists to
   * prevent (see model/types.ts). Never rely on inference for this.
   */
  async setVolume(volumeId: string, voiRange?: VOIRange): Promise<void> {
    if (!this.renderingEngine) return;
    for (const cell of this.cells) {
      const viewport = this.renderingEngine.getViewport(cell.primaryViewportId);
      if (viewport && 'setVolumes' in viewport) {
        await (viewport as Types.IVolumeViewport).setVolumes([{ volumeId }]);
        if (voiRange) (viewport as Types.IVolumeViewport).setProperties({ voiRange });
        viewport.render();
      }
    }
  }

  getCells(): Cell[] {
    return [...this.cells];
  }

  getCell(cellId: string): Cell | undefined {
    return this.cells.find((c) => c.cellId === cellId);
  }

  getRenderingEngine(): RenderingEngine {
    if (!this.renderingEngine) throw new Error('Block is not attached');
    return this.renderingEngine;
  }

  private destroyLayout(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    if (this.renderingEngine) {
      for (const cell of this.cells) {
        try {
          this.renderingEngine.disableElement(cell.primaryViewportId);
        } catch {
          // already destroyed
        }
      }
    }
    this.cells = [];

    if (this.gridElement?.parentElement) this.gridElement.parentElement.removeChild(this.gridElement);
    this.gridElement = null;
  }

  destroy(): void {
    this.destroyLayout();
    this.renderingEngine?.destroy();
    this.renderingEngine = null;
    this.container = null;
  }
}
