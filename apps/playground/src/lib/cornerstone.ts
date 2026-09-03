import { init as csInit, RenderingEngine } from '@cornerstonejs/core';
import {
  init as csToolsInit,
  addTool,
  PanTool,
  WindowLevelTool,
  ZoomTool,
  StackScrollTool,
  LengthTool,
  TrackballRotateTool,
} from '@cornerstonejs/tools';

let initialized: Promise<void> | null = null;

/**
 * Process-global, idempotent. Note the deliberate absence of a module-level
 * RenderingEngine: every caller makes its own (this is structural change 1).
 */
export function ensureCornerstone(): Promise<void> {
  if (!initialized) {
    initialized = (async () => {
      await csInit();
      csToolsInit();
      for (const tool of [
        PanTool,
        WindowLevelTool,
        ZoomTool,
        StackScrollTool,
        LengthTool,
        TrackballRotateTool,
      ]) {
        addTool(tool);
      }
    })();
  }
  return initialized;
}

let engineSeq = 0;

export function newEngine(prefix = 'spike'): RenderingEngine {
  return new RenderingEngine(`${prefix}-${engineSeq++}-${Math.random().toString(36).slice(2, 8)}`);
}
