import {
	init as csRenderInit,
	metaData,
	RenderingEngine,
	utilities,
} from "@cornerstonejs/core";
import {
	addTool,
	init as csToolsInit,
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
} from "@cornerstonejs/tools";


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
 * `Block` makes its own with a generated id (see `createRenderingEngine`)
 * and destroys it on teardown, so two viewers never collide.
 */
export async function ensureCornerstoneInitialized(): Promise<void> {
	if (loadingState === LoadingState.LOADED) return;
	if (loadingState === LoadingState.LOADING) return initPromise!;

	loadingState = LoadingState.LOADING;
	initPromise = (async () => {
		const { calibratedPixelSpacingMetadataProvider } = utilities;
		metaData.addProvider(
			calibratedPixelSpacingMetadataProvider.get.bind(
				calibratedPixelSpacingMetadataProvider,
			),
		);

		await csRenderInit();
		csToolsInit();
		registerAllTools();
		loadingState = LoadingState.LOADED;
	})();
	return initPromise;
}

let engineSeq = 0;

/** One per Block instance. Caller owns its lifetime and must call `.destroy()` on teardown. */
export function createRenderingEngine(prefix = "kvader"): RenderingEngine {
	const id = `${prefix}-${++engineSeq}-${Math.random().toString(36).slice(2, 8)}`;
	return new RenderingEngine(id);
}

/** Test-only: reset process-global init state so a fresh init can be exercised. */
export function __resetForTests(): void {
	loadingState = LoadingState.NOT_LOADED;
	initPromise = null;
}
