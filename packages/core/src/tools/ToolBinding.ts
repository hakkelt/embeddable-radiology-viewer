import * as cornerstoneTools from "@cornerstonejs/tools";
import type { Cell } from "../block/Block";
import type {
	AnnotationToolName,
	MouseButton,
	ToolConfig,
} from "../model/types";

const {
	ToolGroupManager,
	Enums: csToolsEnums,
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

const { MouseBindings } = csToolsEnums;

const MOUSE_BUTTON_MAP: Record<MouseButton, number> = {
	left: MouseBindings.Primary,
	middle: MouseBindings.Auxiliary,
	right: MouseBindings.Secondary,
};

const ANNOTATION_TOOL_MAP: Record<AnnotationToolName, { toolName: string }> = {
	Length: { toolName: LengthTool.toolName },
	Height: { toolName: HeightTool.toolName },
	Angle: { toolName: AngleTool.toolName },
	CobbAngle: { toolName: CobbAngleTool.toolName },
	Probe: { toolName: ProbeTool.toolName },
	DragProbe: { toolName: DragProbeTool.toolName },
	RectangleROI: { toolName: RectangleROITool.toolName },
	EllipticalROI: { toolName: EllipticalROITool.toolName },
	CircleROI: { toolName: CircleROITool.toolName },
	Bidirectional: { toolName: BidirectionalTool.toolName },
	ArrowAnnotate: { toolName: ArrowAnnotateTool.toolName },
	PlanarFreehandROI: { toolName: PlanarFreehandROITool.toolName },
	SplineROI: { toolName: SplineROITool.toolName },
};

const DEFAULT_BINDINGS: Record<"WindowLevel" | "Pan" | "Zoom", MouseButton> = {
	WindowLevel: "left",
	Pan: "middle",
	Zoom: "right",
};

/**
 * Manages cornerstone3D tool groups, one per cell (keyed by the cell's
 * *primary* viewport id — comparison viewports join the same group once
 * phase 2 creates them, so the divider drags with the same tools). Largely
 * ported from ToolManager.ts; mouse bindings match dataClient2's toolGroups:
 * WindowLevel = primary, Pan = auxiliary, Zoom = secondary, StackScroll =
 * wheel. Annotations are session-only: readable/writable through the API,
 * never serialized.
 */
export class ToolBinding {
	private toolGroupIds: string[] = [];
	private readonly activeAnnotations = new Set<AnnotationToolName>();

	setupToolGroups(cells: Cell[], config: ToolConfig | "default"): void {
		this.destroyAllToolGroups();
		for (const cell of cells) this.createToolGroupForCell(cell, config);
	}

	private createToolGroupForCell(
		cell: Cell,
		config: ToolConfig | "default",
	): void {
		const is3D = cell.viewportType === "3d";
		const toolGroupId = `${cell.cellId}_tg`;
		const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
		if (!toolGroup) return;
		this.toolGroupIds.push(toolGroupId);

		if (is3D) this.setup3DTools(toolGroup);
		else this.setupPlanarTools(toolGroup, config);

		for (const { toolName } of Object.values(ANNOTATION_TOOL_MAP))
			toolGroup.addTool(toolName);

		toolGroup.addViewport(cell.primaryViewportId);

		if (config !== "default" && config.activeAnnotations) {
			for (const name of config.activeAnnotations) this.enableAnnotation(name);
		}
	}

	private setupPlanarTools(
		toolGroup: NonNullable<ReturnType<typeof ToolGroupManager.createToolGroup>>,
		config: ToolConfig | "default",
	): void {
		toolGroup.addTool(WindowLevelTool.toolName);
		toolGroup.addTool(PanTool.toolName);
		toolGroup.addTool(ZoomTool.toolName);
		toolGroup.addTool(StackScrollTool.toolName);

		const toolNameMap: Record<string, string> = {
			WindowLevel: WindowLevelTool.toolName,
			Pan: PanTool.toolName,
			Zoom: ZoomTool.toolName,
			StackScroll: StackScrollTool.toolName,
		};

		const bindings = config !== "default" ? config.bindings : undefined;
		if (bindings) {
			for (const binding of bindings) {
				const csToolName = toolNameMap[binding.toolName];
				if (csToolName) {
					toolGroup.setToolActive(csToolName, {
						bindings: [{ mouseButton: MOUSE_BUTTON_MAP[binding.mouseButton] }],
					});
				}
			}
		} else {
			for (const [toolName, mouseButton] of Object.entries(DEFAULT_BINDINGS)) {
				toolGroup.setToolActive(toolNameMap[toolName], {
					bindings: [{ mouseButton: MOUSE_BUTTON_MAP[mouseButton] }],
				});
			}
		}

		toolGroup.setToolActive(StackScrollTool.toolName);
	}

	private setup3DTools(
		toolGroup: NonNullable<ReturnType<typeof ToolGroupManager.createToolGroup>>,
	): void {
		toolGroup.addTool(TrackballRotateTool.toolName);
		toolGroup.addTool(ZoomTool.toolName);
		toolGroup.addTool(PanTool.toolName);

		toolGroup.setToolActive(TrackballRotateTool.toolName, {
			bindings: [{ mouseButton: MouseBindings.Primary }],
		});
		toolGroup.setToolActive(PanTool.toolName, {
			bindings: [{ mouseButton: MouseBindings.Auxiliary }],
		});
		toolGroup.setToolActive(ZoomTool.toolName, {
			bindings: [{ mouseButton: MouseBindings.Secondary }],
		});
	}

	/**
	 * Add each cell's comparison viewport to that cell's existing tool group
	 * (phase 2), so the same window/level, pan, zoom and scroll tools drive
	 * both sides of the divider.
	 */
	addComparisonViewports(cells: Cell[], renderingEngineId: string): void {
		for (const cell of cells) {
			ToolGroupManager.getToolGroup(`${cell.cellId}_tg`)?.addViewport(
				cell.comparisonViewportId,
				renderingEngineId,
			);
		}
	}

	removeComparisonViewports(cells: Cell[], renderingEngineId: string): void {
		for (const cell of cells) {
			try {
				ToolGroupManager.getToolGroup(`${cell.cellId}_tg`)?.removeViewports(
					renderingEngineId,
					cell.comparisonViewportId,
				);
			} catch {
				// tool group already torn down
			}
		}
	}

	enableAnnotation(name: AnnotationToolName): void {
		const entry = ANNOTATION_TOOL_MAP[name];
		if (!entry) return;
		this.activeAnnotations.add(name);
		for (const tgId of this.toolGroupIds) {
			ToolGroupManager.getToolGroup(tgId)?.setToolActive(entry.toolName, {
				bindings: [{ mouseButton: MouseBindings.Primary }],
			});
		}
	}

	disableAnnotation(name: AnnotationToolName): void {
		const entry = ANNOTATION_TOOL_MAP[name];
		if (!entry) return;
		this.activeAnnotations.delete(name);
		for (const tgId of this.toolGroupIds)
			ToolGroupManager.getToolGroup(tgId)?.setToolPassive(entry.toolName);
	}

	getActiveAnnotations(): AnnotationToolName[] {
		return [...this.activeAnnotations];
	}

	destroyAllToolGroups(): void {
		for (const id of this.toolGroupIds) ToolGroupManager.destroyToolGroup(id);
		this.toolGroupIds = [];
		this.activeAnnotations.clear();
	}
}
