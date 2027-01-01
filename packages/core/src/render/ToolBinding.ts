import { eventTarget, getEnabledElement } from "@cornerstonejs/core";
import {
	AngleTool,
	ArrowAnnotateTool,
	annotation,
	BidirectionalTool,
	CircleROITool,
	CobbAngleTool,
	cancelActiveManipulations,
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
 * restore. Deliberately structural.
 */
export interface SessionAnnotation {
	annotationUID?: string;
	metadata?: {
		FrameOfReferenceUID?: string;
		toolName?: string;
		viewPlaneNormal?: unknown;
		viewUp?: unknown;
	};
	data?: {
		handles?: { points?: unknown[]; [key: string]: unknown };
		[key: string]: unknown;
	};
	[key: string]: unknown;
}

/** Tools that take their points in more than one go. */
const POINTS_NEEDED: Record<string, number> = {
	[AngleTool.toolName]: 3,
	[CobbAngleTool.toolName]: 4,
};

function isFinished({ metadata, data }: SessionAnnotation): boolean {
	const needed = POINTS_NEEDED[metadata?.toolName ?? ""] ?? 1;
	return (data?.handles?.points?.length ?? 0) >= needed;
}

type Handles = NonNullable<SessionAnnotation["data"]>["handles"];

/** Where a label lies is worked out at every drawing, unless someone moved it. */
function savedHandles(handles: Handles): Handles {
	const textBox = handles?.textBox as { hasMoved?: boolean } | undefined;
	return {
		...handles,
		activeHandleIndex: null,
		...(textBox && !textBox.hasMoved
			? {
					textBox: {
						hasMoved: false,
						worldPosition: [0, 0, 0],
						worldBoundingBox: {
							topLeft: [0, 0, 0],
							topRight: [0, 0, 0],
							bottomLeft: [0, 0, 0],
							bottomRight: [0, 0, 0],
						},
					},
				}
			: {}),
	};
}

/** A deep copy without typed arrays, which JSON would turn into objects. */
const plain = <T>(value: T): T =>
	JSON.parse(
		JSON.stringify(value, (_key, v) =>
			ArrayBuffer.isView(v) ? Array.from(v as Float32Array) : v,
		),
	);

/**
 * Manages cornerstone3D tool groups, one per cell (keyed by the cell's
 * *primary* viewport id — comparison viewports join the same group when
 * they are created, so both sides of the divider react to the same tools).
 * Measurements are this viewer's own, though cornerstone keeps all of a page's
 * in one place.
 */
export class ToolBinding {
	private toolGroupIds: string[] = [];
	/** Tool group id -> whether its cell is a 3D viewport (different tool set). */
	private readonly is3dGroup = new Map<string, boolean>();
	private readonly activeAnnotations = new Set<AnnotationToolName>();
	private cells: readonly Cell[] = [];

	/** `frame`: the viewer's own, see {@link Renderer}. */
	constructor(private readonly frame: string) {}

	/** What currently owns the primary mouse button. Survives a re-layout. */
	private primaryTool: PrimaryToolId = "wwwc";

	setupToolGroups(cells: Cell[], config: ToolConfig | "default"): void {
		this.destroyAllToolGroups();
		this.cells = cells;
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

		for (const { toolName } of Object.values(ANNOTATION_TOOL_MAP)) {
			toolGroup.addTool(toolName);
			// A tool in no mode at all does not draw the measurements there are.
			if (!is3D) toolGroup.setToolPassive(toolName);
		}

		toolGroup.addViewport(cell.primaryViewportId);
		if (cell.comparisonElement)
			toolGroup.addViewport(cell.comparisonViewportId);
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
		// It would reset the camera whenever the element changes size; the
		// renderer does better.
		toolGroup.getToolInstance(TrackballRotateTool.toolName).onSetToolActive =
			() => {};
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

	// ─── Measurements ─────────────────────────────────────────────────────────

	private own(): SessionAnnotation[] {
		return annotation.state
			.getAllAnnotations()
			.filter(
				(a) => a.metadata?.FrameOfReferenceUID === this.frame,
			) as unknown as SessionAnnotation[];
	}

	/** This viewer's measurements as plain data, with the values they show. */
	getAnnotations(): SessionAnnotation[] {
		return plain(this.own());
	}

	/** The same without values, which follow from the volume, and without unfinished ones. */
	getSavedAnnotations(): SessionAnnotation[] {
		return this.getAnnotations()
			.filter(isFinished)
			.map((a) => {
				const { toolName, viewPlaneNormal, viewUp } = a.metadata ?? {};
				return {
					annotationUID: a.annotationUID,
					metadata: { toolName, viewPlaneNormal, viewUp },
					data: {
						...a.data,
						cachedStats: {},
						handles: savedHandles(a.data?.handles),
					},
				};
			});
	}

	/** Replace this viewer's measurements. They may come from another viewer or page. */
	setAnnotations(annotations: readonly SessionAnnotation[]): void {
		this.clearAnnotations();
		for (const a of annotations) {
			if (!a?.metadata?.toolName || !a.data) continue;
			try {
				const copy = JSON.parse(JSON.stringify(a)) as SessionAnnotation;
				// Another viewer on the page may have the one this was copied from.
				if (annotation.state.getAnnotation(String(copy.annotationUID)))
					delete copy.annotationUID;
				annotation.state.addAnnotation(
					{
						...copy,
						metadata: { ...copy.metadata, FrameOfReferenceUID: this.frame },
						data: { ...copy.data, cachedStats: {} },
						highlighted: false,
						isSelected: false,
						invalidated: true,
						// biome-ignore lint/suspicious/noExplicitAny: cornerstone's Annotation type is structural
					} as any,
					this.frame,
				);
			} catch {
				// a malformed entry must not take the rest of the restore with it
			}
		}
	}

	clearAnnotations(): void {
		this.remove(this.own());
	}

	/** The measurements clicked or drawn last. */
	private selected(): SessionAnnotation[] {
		return this.own().filter((a) =>
			annotation.selection.isAnnotationSelected(String(a.annotationUID)),
		);
	}

	hasSelectedAnnotation(): boolean {
		return this.selected().length > 0;
	}

	/** Returns whether there was one. */
	deleteSelectedAnnotations(): boolean {
		const selected = this.selected();
		this.remove(selected);
		return selected.length > 0;
	}

	private remove(annotations: readonly SessionAnnotation[]): void {
		// Left alone, a tool would wait for the rest of a measurement that is gone.
		for (const { element, comparisonElement } of this.cells)
			for (const el of [element, comparisonElement])
				if (el && getEnabledElement(el)) cancelActiveManipulations(el);
		for (const { annotationUID } of annotations) {
			const uid = String(annotationUID);
			annotation.selection.setAnnotationSelected(uid, false);
			annotation.state.removeAnnotation(uid);
		}
	}

	/**
	 * Call back when a measurement is finished, selected or let go, in any
	 * viewer on the page. Returns the unsubscribe function.
	 */
	onAnnotationChange(changed: (finished: boolean) => void): () => void {
		const { ANNOTATION_SELECTION_CHANGE, ANNOTATION_COMPLETED } =
			csToolsEnums.Events;
		const events = [ANNOTATION_SELECTION_CHANGE, ANNOTATION_COMPLETED];
		const listener = (e: Event) => changed(e.type === ANNOTATION_COMPLETED);
		for (const e of events) eventTarget.addEventListener(e, listener);
		return () => {
			for (const e of events) eventTarget.removeEventListener(e, listener);
		};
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
