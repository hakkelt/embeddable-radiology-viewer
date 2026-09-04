import {
	DEFAULT_MOUSE_BINDINGS,
	type ManipulationToolName,
	type MouseInput,
	type MouseToolBinding,
} from "@volview/core";

const STORAGE_KEY = "volview:mouseBindings";
const VALID_INPUTS: MouseInput[] = ["left", "middle", "right", "wheel"];
const VALID_TOOLS: ManipulationToolName[] = [
	"WindowLevel",
	"Pan",
	"Zoom",
	"StackScroll",
];

function isValidBinding(b: unknown): b is MouseToolBinding {
	if (!b || typeof b !== "object") return false;
	const { toolName, mouseButton } = b as Record<string, unknown>;
	return (
		VALID_TOOLS.includes(toolName as ManipulationToolName) &&
		VALID_INPUTS.includes(mouseButton as MouseInput)
	);
}

/**
 * Read the persisted mouse-button bindings, if any. Malformed entries are
 * dropped rather than discarding the whole array; if the result isn't a
 * complete bijection over the 4 tools/4 inputs, the defaults are used
 * instead — a partial mapping is worse than no mapping.
 */
export function loadMouseBindings(): MouseToolBinding[] | undefined {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return undefined;
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return undefined;
		const valid = parsed.filter(isValidBinding);
		const tools = new Set(valid.map((b) => b.toolName));
		const inputs = new Set(valid.map((b) => b.mouseButton));
		if (tools.size !== VALID_TOOLS.length || inputs.size !== VALID_INPUTS.length)
			return undefined;
		return valid;
	} catch {
		return undefined;
	}
}

export function saveMouseBindings(bindings: MouseToolBinding[]): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
	} catch {
		// storage unavailable (private browsing quota, etc.) — persistence is best-effort
	}
}

export function loadOrDefaultMouseBindings(): MouseToolBinding[] {
	return loadMouseBindings() ?? DEFAULT_MOUSE_BINDINGS;
}
