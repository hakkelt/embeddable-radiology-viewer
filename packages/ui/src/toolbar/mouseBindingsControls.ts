import {
	DEFAULT_MOUSE_BINDINGS,
	type MouseInput,
	type MouseToolBinding,
} from "@kvaderjs/core";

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

export const BINDABLE_TOOLS: BindableTool[] = [
	"WindowLevel",
	"Pan",
	"Zoom",
	"StackScroll",
];

/** `bindings` as input -> tool, defaulting anything missing. */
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
 * Put `toolName` on `input`. The left button carries whichever tool is chosen in
 * the toolbar, so it may repeat what another input does; the other three swap,
 * so that none of their tools is lost.
 */
export function assignInput(
	current: Record<MouseInput, BindableTool>,
	input: MouseInput,
	toolName: BindableTool,
): Record<MouseInput, BindableTool> {
	if (current[input] === toolName) return current;
	const next = { ...current, [input]: toolName };
	if (input === "left") return next;
	const previous = MOUSE_INPUTS.find(
		(i) => i !== "left" && current[i] === toolName,
	);
	if (previous) next[previous] = current[input];
	return next;
}
