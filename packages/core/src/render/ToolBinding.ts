import {
	AngleTool,
	ArrowAnnotateTool,
	annotation,
	BidirectionalTool,
	CircleROITool,
	CobbAngleTool,
	Enums as csToolsEnums,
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
	ToolGroupManager,
	TrackballRotateTool,
	WindowLevelTool,
	ZoomTool,
} from "@cornerstonejs/tools";
import type { Cell } from "../block/Block.js";
import {
	type AnnotationToolName,
	DEFAULT_MOUSE_BINDINGS,
	isMeasureTool,
	type MouseInput,
	PRIMARY_TOOL_NAMES,
	type PrimaryToolId,
	type ToolConfig,
} from "../model/types.js";

const { KeyboardBindings, MouseBindings } = csToolsEnums;

const MOUSE_BUTTON_MAP: Record<MouseInput, number> = {
	left: MouseBindings.Primary,
	middle: MouseBindings.Auxiliary,
	right: MouseBindings.Secondary,
	wheel: MouseBindings.Wheel,
};

/** What a tool group knows about one of its tools; cornerstone leaves it untyped. */
interface HeldTool {
	bindings?: { mouseButton?: number; modifierKey?: number }[];
}

function isPlainPrimary(
	binding: NonNullable<HeldTool["bindings"]>[number],
): boolean {
	return (
		binding.mouseButton === MouseBindings.Primary &&
		binding.modifierKey === undefined
	);
}

/**
 * Fills in whatever the host's partial `bindings` list omits, from
 * `DEFAULT_MOUSE_BINDINGS`, so a host that only rebinds e.g. WindowLevel
 * doesn't silently lose StackScroll (or any other tool) it never mentioned.
 * Host entries always win; a default entry is skipped if the host already
 * claimed either its tool or its input.
 */
function mergeWithDefaultBindings(
	hostBindings: readonly { toolName: string; mouseButton: MouseInput }[],
): { toolName: string; mouseButton: MouseInput }[] {
	const claimedTools = new Set(hostBindings.map((b) => b.toolName));
	const claimedInputs = new Set(hostBindings.map((b) => b.mouseButton));
	const fallback = DEFAULT_MOUSE_BINDINGS.filter(
		(b) => !claimedTools.has(b.toolName) && !claimedInputs.has(b.mouseButton),
	);
	return [...hostBindings, ...fallback];
}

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

/**
 * The shape the annotation read/write API deals in: cornerstone's own
 * `Annotation`, narrowed to the one field this package needs to route a
 * restore. Deliberately structural — annotations are session-only and are
 * never versioned or migrated.
 */
export interface SessionAnnotation {
	metadata?: { FrameOfReferenceUID?: string; toolName?: string };
	[key: string]: unknown;
}

/**
 * Manages cornerstone3D tool groups, one per cell (keyed by the cell's
 * *primary* viewport id — comparison viewports join the same group when
 * they are created, so both sides of the divider react to the same tools).
 * Annotations are session-only: readable/writable through the API,
 * never serialized.
 */
export class ToolBinding {
	private toolGroupIds: string[] = [];
	/** Tool group id -> whether its cell is a 3D viewport (different tool set). */
	private readonly is3dGroup = new Map<string, boolean>();
	private readonly activeAnnotations = new Set<AnnotationToolName>();
	/** What currently owns the primary mouse button. Survives a re-layout. */
	private primaryTool: PrimaryToolId = "wwwc";

	setupToolGroups(cells: Cell[], config: ToolConfig | "default"): void {
		this.destroyAllToolGroups();
		for (const cell of cells) this.createToolGroupForCell(cell, config);
		const measuring = config === "default" ? [] : config.activeAnnotations;
		for (const name of measuring ?? []) this.enableAnnotation(name);
		// The groups start with what the bindings put on the left button; the
		// tool chosen last belongs there. Until one is chosen, that is the
		// measurement the host asked for.
		if (this.primaryTool !== "wwwc" || !measuring?.length)
			this.setPrimaryTool(this.primaryTool);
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
		this.is3dGroup.set(toolGroupId, is3D);

		if (is3D) this.setup3DTools(toolGroup);
		else this.setupPlanarTools(toolGroup, config);

		for (const { toolName } of Object.values(ANNOTATION_TOOL_MAP))
			toolGroup.addTool(toolName);

		toolGroup.addViewport(cell.primaryViewportId);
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

		const hostBindings = config !== "default" ? config.bindings : undefined;
		const bindings = hostBindings
			? mergeWithDefaultBindings(hostBindings)
			: DEFAULT_MOUSE_BINDINGS;
		for (const binding of bindings) {
			const csToolName = toolNameMap[binding.toolName];
			if (csToolName) {
				toolGroup.setToolActive(csToolName, {
					bindings: [{ mouseButton: MOUSE_BUTTON_MAP[binding.mouseButton] }],
				});
			}
		}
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
			bindings: [
				{ mouseButton: MouseBindings.Auxiliary },
				// For whoever has no middle button.
				{
					mouseButton: MouseBindings.Primary,
					modifierKey: KeyboardBindings.Shift,
				},
			],
		});
		toolGroup.setToolActive(ZoomTool.toolName, {
			bindings: [
				{ mouseButton: MouseBindings.Secondary },
				{ numTouchPoints: 2 },
			],
		});
	}

	/**
	 * Add each cell's comparison viewport to that cell's existing tool group
	 *, so the same window/level, pan, zoom and scroll tools drive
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

	// ─── Primary-button tool (toolbar Manipulation + Measure groups) ─────────

	/**
	 * Give the primary mouse button to one tool, exclusively. Manipulation and
	 * Measure are a single radio set at this level: whatever held the primary
	 * button goes passive first, so a measure tool taking over genuinely
	 * displaces window/level rather than stacking a second handler on it.
	 *
	 * 3D cells keep what `setup3DTools` gave them: a drag there always rotates.
	 */
	setPrimaryTool(id: PrimaryToolId): void {
		const chosen = PRIMARY_TOOL_NAMES[id];
		this.primaryTool = id;

		for (const tgId of this.toolGroupIds) {
			const toolGroup = ToolGroupManager.getToolGroup(tgId);
			if (!toolGroup || this.is3dGroup.get(tgId)) continue;

			// Ask the group what holds the button: one that was just rebuilt has its
			// default tool there, whatever was chosen before.
			const held = toolGroup.toolOptions as Record<string, HeldTool>;
			for (const [name, { bindings }] of Object.entries(held))
				if (name !== chosen && bindings?.some(isPlainPrimary))
					toolGroup.setToolPassive(name);
			toolGroup.setToolActive(chosen, {
				bindings: [{ mouseButton: MouseBindings.Primary }],
			});
		}

		// Keep the annotation bookkeeping honest: a measure tool on the primary
		// button *is* the active annotation, and picking a manipulation tool
		// retires it.
		this.activeAnnotations.clear();
		if (isMeasureTool(id))
			this.activeAnnotations.add(chosen as AnnotationToolName);
	}

	getPrimaryTool(): PrimaryToolId {
		return this.primaryTool;
	}

	// ─── Session annotations (read/write, never persisted) ───────────────────

	/**
	 * Every annotation currently in cornerstone's session state, as a plain
	 * structure. Session-only by design: this is the read half of the
	 * API, not a persistence hook.
	 */
	getAnnotations(): SessionAnnotation[] {
		const all =
			annotation.state.getAllAnnotations() as unknown as SessionAnnotation[];
		return JSON.parse(JSON.stringify(all)) as SessionAnnotation[];
	}

	/**
	 * Replace the session's annotations wholesale. Each one is filed under the
	 * frame of reference recorded in its own metadata, which is what keeps a
	 * restored measurement attached to the volume it was drawn on.
	 */
	setAnnotations(annotations: SessionAnnotation[]): void {
		this.clearAnnotations();
		for (const a of annotations) {
			const frameOfReferenceUID = a?.metadata?.FrameOfReferenceUID;
			if (!frameOfReferenceUID) continue;
			try {
				annotation.state.addAnnotation(
					// biome-ignore lint/suspicious/noExplicitAny: cornerstone's Annotation type is structural
					JSON.parse(JSON.stringify(a)) as any,
					frameOfReferenceUID,
				);
			} catch {
				// a malformed entry must not take the rest of the restore with it
			}
		}
	}

	clearAnnotations(): void {
		annotation.state.removeAllAnnotations();
	}

	enableAnnotation(name: AnnotationToolName): void {
		const entry = ANNOTATION_TOOL_MAP[name];
		if (!entry) return;
		this.activeAnnotations.add(name);
		for (const tgId of this.toolGroupIds) {
			if (this.is3dGroup.get(tgId)) continue;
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
		this.is3dGroup.clear();
		this.activeAnnotations.clear();
	}
}
