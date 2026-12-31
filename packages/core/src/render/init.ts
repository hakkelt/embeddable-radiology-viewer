import {
	init as csRenderInit,
	metaData,
	RenderingEngine,
	utilities,
} from "@cornerstonejs/core";
import {
	AngleTool,
	ArrowAnnotateTool,
	addTool,
	BidirectionalTool,
	CircleROITool,
	CobbAngleTool,
	init as csToolsInit,
	DragProbeTool,
	EllipticalROITool,
	HeightTool,
	LengthTool,
	PanTool,
	PlanarFreehandROITool,
	ProbeTool,
	RectangleROITool,
	SplineROITool,
	StackScrollTool,
	TrackballRotateTool,
	WindowLevelTool,
	ZoomTool,
} from "@cornerstonejs/tools";

let initPromise: Promise<void> | null = null;
let toolsRegistered = false;

function registerAllTools(): void {
	if (toolsRegistered) return;
	toolsRegistered = true;

	addTool(PanTool);
	addTool(WindowLevelTool);
	addTool(StackScrollTool);
	addTool(ZoomTool);
	addTool(TrackballRotateTool);

	addTool(LengthTool);
	addTool(HeightTool);
	addTool(AngleTool);
	addTool(CobbAngleTool);
	addTool(ProbeTool);
	addTool(DragProbeTool);
	addTool(RectangleROITool);
	addTool(EllipticalROITool);
	addTool(CircleROITool);
	addTool(BidirectionalTool);
	addTool(ArrowAnnotateTool);
	addTool(PlanarFreehandROITool);
	addTool(SplineROITool);
}

/**
 * cornerstone's `init()` is process-global, so this is idempotent and shared
 * by every viewer on the page. The `RenderingEngine` is not shared: each
 * `Renderer` makes its own with a generated id (see `createRenderingEngine`)
 * and destroys it on teardown, so two viewers never collide.
 */
export async function ensureCornerstoneInitialized(): Promise<void> {
	initPromise ??= (async () => {
		const { calibratedPixelSpacingMetadataProvider } = utilities;
		metaData.addProvider(
			calibratedPixelSpacingMetadataProvider.get.bind(
				calibratedPixelSpacingMetadataProvider,
			),
		);

		// Each viewer has its own engine, and volume viewports only ever draw with
		// the first context of its pool. Browsers allow about 16 WebGL contexts per
		// page and drop the oldest beyond that, so the default pool of 7 froze the
		// first viewer as soon as a page held three.
		await csRenderInit({
			rendering: { webGlContextCount: 1 },
			// Merged over cornerstone's defaults, though its type asks for all fields.
		} as Parameters<typeof csRenderInit>[0]);
		csToolsInit();
		registerAllTools();
	})();
	return initPromise;
}

let engineSeq = 0;

/** One per Renderer. Caller owns its lifetime and must call `.destroy()` on teardown. */
export function createRenderingEngine(prefix = "kvader"): RenderingEngine {
	const id = `${prefix}-${++engineSeq}-${Math.random().toString(36).slice(2, 8)}`;
	return new RenderingEngine(id);
}
