import {
	DEFAULT_MOUSE_BINDINGS,
	type MouseInput,
	type MouseToolBinding,
} from "@kvader/core";

/** The 4 manipulation tools a mouse input can actually be assigned to (TrackballRotate is 3D-only and not user-bindable). */
export type BindableTool = "WindowLevel" | "Pan" | "Zoom" | "StackScroll";

/** The 4 mouse inputs a tool can be bound to — the one list, shared with the persistence layer. */
export const MOUSE_INPUTS: MouseInput[] = ["left", "middle", "right", "wheel"];

export const MOUSE_INPUT_LABELS: Record<MouseInput, string> = {
	left: "Left button",
	middle: "Middle button",
	right: "Right button",
	wheel: "Scroll wheel",
};

export const BINDABLE_TOOL_LABELS: Record<BindableTool, string> = {
	WindowLevel: "Window/level",
	Pan: "Pan",
	Zoom: "Zoom",
	StackScroll: "Slice scroll",
};

const BINDABLE_TOOLS = Object.keys(BINDABLE_TOOL_LABELS) as BindableTool[];

/** `bindings` as a bijection input -> tool, defaulting anything missing. */
export function toInputMap(
	bindings: MouseToolBinding[],
): Record<MouseInput, BindableTool> {
	const map = {} as Record<MouseInput, BindableTool>;
	for (const b of DEFAULT_MOUSE_BINDINGS)
		map[b.mouseButton] = b.toolName as BindableTool;
	for (const b of bindings) map[b.mouseButton] = b.toolName as BindableTool;
	return map;
}

export function toBindingList(
	map: Record<MouseInput, BindableTool>,
): MouseToolBinding[] {
	return MOUSE_INPUTS.map((mouseButton) => ({
		mouseButton,
		toolName: map[mouseButton],
	}));
}

/**
 * Reassign `toolName` onto `input`, keeping the mapping a bijection: whatever
 * input previously held `toolName` takes over the input that used to drive
 * `toolName`'s new home (a plain swap). No-op if `input` already drove
 * `toolName`.
 */
export function assignInput(
	current: Record<MouseInput, BindableTool>,
	input: MouseInput,
	toolName: BindableTool,
): Record<MouseInput, BindableTool> {
	if (current[input] === toolName) return current;
	const previousInputForTool = MOUSE_INPUTS.find(
		(i) => current[i] === toolName,
	);
	const displacedTool = current[input];
	const next = { ...current, [input]: toolName };
	if (previousInputForTool && previousInputForTool !== input) {
		next[previousInputForTool] = displacedTool;
	}
	return next;
}

export { BINDABLE_TOOLS };
