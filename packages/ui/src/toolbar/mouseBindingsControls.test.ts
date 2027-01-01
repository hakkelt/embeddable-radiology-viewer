import { describe, expect, it } from "vitest";
import {
	assignInput,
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
});

describe("assignInput", () => {
	it("is a no-op when the input already drives that tool", () => {
		const next = assignInput(DEFAULT_MAP, "left", "WindowLevel");
		expect(next).toBe(DEFAULT_MAP);
	});

	it("leaves the other inputs alone when the left button changes", () => {
		const next = assignInput(DEFAULT_MAP, "left", "StackScroll");
		expect(next).toEqual({ ...DEFAULT_MAP, left: "StackScroll" });
	});

	it("swaps among the other three, so that none of their tools is lost", () => {
		const next = assignInput(DEFAULT_MAP, "right", "Pan");
		expect(next).toEqual({ ...DEFAULT_MAP, right: "Pan", middle: "Zoom" });
	});

	it("does not take a tool away from the left button", () => {
		const next = assignInput(DEFAULT_MAP, "wheel", "WindowLevel");
		expect(next).toEqual({ ...DEFAULT_MAP, wheel: "WindowLevel" });
	});
});
