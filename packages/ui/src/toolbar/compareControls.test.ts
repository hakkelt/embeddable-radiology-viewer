import { describe, expect, it } from "vitest";
import { cyclePolicy, toggleLockPolicy } from "./compareControls.js";

describe("toggleLockPolicy — camera/voi two-state lock", () => {
	it("free -> offset (unlocked -> locked)", () => {
		expect(toggleLockPolicy("free")).toBe("offset");
	});

	it("offset -> free (locked -> unlocked)", () => {
		expect(toggleLockPolicy("offset")).toBe("free");
	});

	it("a restored legacy 'linked' value collapses to free on toggle", () => {
		expect(toggleLockPolicy("linked")).toBe("free");
	});

	it("never produces 'linked' — only two states are reachable", () => {
		let policy = toggleLockPolicy("free");
		for (let i = 0; i < 5; i++) {
			expect(["free", "offset"]).toContain(policy);
			policy = toggleLockPolicy(policy);
		}
	});
});

describe("cyclePolicy — unaffected, still three-state (per-axis links)", () => {
	it("linked -> offset -> free -> linked", () => {
		expect(cyclePolicy("linked")).toBe("offset");
		expect(cyclePolicy("offset")).toBe("free");
		expect(cyclePolicy("free")).toBe("linked");
	});
});
