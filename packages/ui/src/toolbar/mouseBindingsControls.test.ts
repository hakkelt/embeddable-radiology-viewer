import { describe, expect, it } from "vitest";
import {
	assignInput,
	BINDABLE_TOOL_LABELS,
	toBindingList,
	toInputMap,
} from "./mouseBindingsControls.js";

const DEFAULT_MAP = toInputMap([]);

describe("toInputMap / toBindingList", () => {
	it("round-trips the default bindings", () => {
		expect(DEFAULT_MAP).toEqual({
			left: "WindowLevel",
			middle: "Pan",
			right: "Zoom",
			wheel: "StackScroll",
		});
		expect(toInputMap(toBindingList(DEFAULT_MAP))).toEqual(DEFAULT_MAP);
	});

	it("every bindable tool has a label", () => {
		for (const tool of Object.values(DEFAULT_MAP)) {
			expect(BINDABLE_TOOL_LABELS[tool]).toBeTypeOf("string");
		}
	});
});

describe("assignInput", () => {
	it("is a no-op when the input already drives that tool", () => {
		const next = assignInput(DEFAULT_MAP, "left", "WindowLevel");
		expect(next).toBe(DEFAULT_MAP);
	});

	it("swaps: the tool's previous input takes over what this input used to drive", () => {
		// left=WindowLevel, wheel=StackScroll -> assign StackScroll to left
		const next = assignInput(DEFAULT_MAP, "left", "StackScroll");
		expect(next.left).toBe("StackScroll");
		expect(next.wheel).toBe("WindowLevel");
		// untouched inputs keep their tool
		expect(next.middle).toBe("Pan");
		expect(next.right).toBe("Zoom");
	});

	it("stays a bijection over the 4 tools/4 inputs after a swap", () => {
		const next = assignInput(DEFAULT_MAP, "right", "Pan");
		const tools = Object.values(next);
		expect(new Set(tools).size).toBe(4);
	});
});
