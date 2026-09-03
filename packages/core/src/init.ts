import { init as csRenderInit, metaData, RenderingEngine, utilities } from '@cornerstonejs/core';
import { init as csToolsInit } from '@cornerstonejs/tools';
import * as cornerstoneTools from '@cornerstonejs/tools';

const {
  PanTool,
  WindowLevelTool,
  StackScrollTool,
  ZoomTool,
  TrackballRotateTool,
  LengthTool,
  HeightTool,
  AngleTool,
  CobbAngleTool,
  ProbeTool,
  DragProbeTool,
  RectangleROITool,
  EllipticalROITool,
  CircleROITool,
  BidirectionalTool,
  ArrowAnnotateTool,
  PlanarFreehandROITool,
  SplineROITool,
} = cornerstoneTools;

enum LoadingState {
  NOT_LOADED,
  LOADING,
  LOADED,
}

let loadingState = LoadingState.NOT_LOADED;
let initPromise: Promise<void> | null = null;
let toolsRegistered = false;

function registerAllTools(): void {
  if (toolsRegistered) return;
  toolsRegistered = true;

  cornerstoneTools.addTool(PanTool);
  cornerstoneTools.addTool(WindowLevelTool);
  cornerstoneTools.addTool(StackScrollTool);
  cornerstoneTools.addTool(ZoomTool);
  cornerstoneTools.addTool(TrackballRotateTool);

  cornerstoneTools.addTool(LengthTool);
  cornerstoneTools.addTool(HeightTool);
  cornerstoneTools.addTool(AngleTool);
  cornerstoneTools.addTool(CobbAngleTool);
  cornerstoneTools.addTool(ProbeTool);
  cornerstoneTools.addTool(DragProbeTool);
  cornerstoneTools.addTool(RectangleROITool);
  cornerstoneTools.addTool(EllipticalROITool);
  cornerstoneTools.addTool(CircleROITool);
  cornerstoneTools.addTool(BidirectionalTool);
  cornerstoneTools.addTool(ArrowAnnotateTool);
  cornerstoneTools.addTool(PlanarFreehandROITool);
  cornerstoneTools.addTool(SplineROITool);
}

/**
 * cornerstone `init()` stays process-global and idempotent — correct as-is
 * from the earlier prototype, kept unchanged. What changes (structural
 * change 1 in the implementation plan) is that this no longer also builds a
 * shared `RenderingEngine`: [src/core/init.ts] held a module singleton with
 * a fixed id, so two viewers on one page collided. Each `Block` now
 * constructs its own `RenderingEngine` with a generated id — see
 * `createRenderingEngine` below — and destroys it on teardown.
 */
export async function ensureCornerstoneInitialized(): Promise<void> {
  if (loadingState === LoadingState.LOADED) return;
  if (loadingState === LoadingState.LOADING) return initPromise!;

  loadingState = LoadingState.LOADING;
  initPromise = (async () => {
    const { calibratedPixelSpacingMetadataProvider } = utilities;
    metaData.addProvider(calibratedPixelSpacingMetadataProvider.get.bind(calibratedPixelSpacingMetadataProvider));

    await csRenderInit();
    csToolsInit();
    registerAllTools();
    loadingState = LoadingState.LOADED;
  })();
  return initPromise;
}

let engineSeq = 0;

/** One per Block instance. Caller owns its lifetime and must call `.destroy()` on teardown. */
export function createRenderingEngine(prefix = 'volview'): RenderingEngine {
  const id = `${prefix}-${++engineSeq}-${Math.random().toString(36).slice(2, 8)}`;
  return new RenderingEngine(id);
}

/** Test-only: reset process-global init state so a fresh init can be exercised. */
export function __resetForTests(): void {
  loadingState = LoadingState.NOT_LOADED;
  initPromise = null;
}
