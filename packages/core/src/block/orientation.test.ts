import { describe, expect, it } from "vitest";
import { edgeLabels, patientDirection } from "./orientation.js";

describe("patientDirection", () => {
	it("names the six patient directions in LPS", () => {
		expect(patientDirection([1, 0, 0])).toBe("L");
		expect(patientDirection([-1, 0, 0])).toBe("R");
		expect(patientDirection([0, 1, 0])).toBe("P");
		expect(patientDirection([0, -1, 0])).toBe("A");
		expect(patientDirection([0, 0, 1])).toBe("S");
		expect(patientDirection([0, 0, -1])).toBe("I");
	});

	it("puts the strongest first and drops slight tilts", () => {
		expect(patientDirection([0.5, 0.87, 0])).toBe("PL");
		expect(patientDirection([0.1, 0, -0.99])).toBe("I");
	});
});

describe("edgeLabels", () => {
	it("follows the radiological convention for an axial slice", () => {
		// Seen from the feet, anterior up: the patient's left is on the right.
		expect(
			edgeLabels({ viewUp: [0, -1, 0], viewPlaneNormal: [0, 0, -1] }),
		).toEqual({ top: "A", right: "L", bottom: "P", left: "R" });
	});

	it("swaps left and right when the slice is seen from the other side", () => {
		const labels = edgeLabels({
			viewUp: [0, -1, 0],
			viewPlaneNormal: [0, 0, 1],
		});
		expect(labels).toMatchObject({ right: "R", left: "L" });
	});

	it("has nothing to say without a camera", () => {
		expect(edgeLabels({})).toBeNull();
	});
});
