import {
	DEFAULT_MOUSE_BINDINGS,
	type MouseInput,
	type MouseToolBinding,
} from "@kvaderjs/core";
import {
	BINDABLE_TOOLS,
	type BindableTool,
	MOUSE_INPUTS,
} from "./mouseBindingsControls.js";

const STORAGE_KEY = "kvader:mouseBindings";

function isValidBinding(b: unknown): b is MouseToolBinding {
	if (!b || typeof b !== "object") return false;
	const { toolName, mouseButton } = b as Record<string, unknown>;
	return (
		BINDABLE_TOOLS.includes(toolName as BindableTool) &&
		MOUSE_INPUTS.includes(mouseButton as MouseInput)
	);
}

/**
 * Read the persisted mouse-button bindings, if any. Malformed entries are
 * dropped rather than discarding the whole array; if an input is then left
 * without a tool, the defaults are used instead.
 */
function loadMouseBindings(): MouseToolBinding[] | undefined {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return undefined;
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return undefined;
		const valid = parsed.filter(isValidBinding);
		const inputs = new Set(valid.map((b) => b.mouseButton));
		if (inputs.size !== MOUSE_INPUTS.length) return undefined;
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
