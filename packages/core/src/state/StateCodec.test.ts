import { describe, expect, it } from "vitest";
import {
	decodeState,
	decodeStateFromParam,
	encodeState,
	encodeStateToParam,
	migrate,
	StateCodecError,
	type ViewerState,
} from "./StateCodec";

const full: ViewerState = {
	version: 1,
	layout: "mpr+3d",
	selection: { time: 3, echo: 1 },
	representation: "phase",
	voi: { lower: -3.14, upper: 3.14 },
	divider: 42,
	links: {
		camera: "linked",
		voi: "offset",
		repr: "free",
		axes: { time: "offset", echo: "linked" },
	},
	comparisonSelection: { time: 5, echo: 1 },
	playback: { fps: 12, loop: "pingpong" },
};

describe("StateCodec", () => {
	it("round-trips a full state through JSON", () => {
		expect(decodeState(encodeState(full))).toEqual(full);
	});

	it("round-trips through a URL-safe param with no + / = chars", () => {
		const param = encodeStateToParam(full);
		expect(param).not.toMatch(/[+/=]/);
		expect(decodeStateFromParam(param)).toEqual(full);
	});

	it("fills defaults for a minimal state", () => {
		expect(migrate({})).toEqual({
			version: 1,
			layout: "single",
			selection: {},
			representation: "magnitude",
		});
	});

	it("clamps an out-of-range divider", () => {
		expect(migrate({ divider: 140 }).divider).toBe(100);
		expect(migrate({ divider: -5 }).divider).toBe(0);
	});

	it("drops a malformed playback block rather than throwing", () => {
		expect(
			migrate({ playback: { fps: 10, loop: "bogus" } }).playback,
		).toBeUndefined();
	});

	it("rejects an unknown representation", () => {
		expect(() => migrate({ representation: "quaternion" })).toThrow(
			StateCodecError,
		);
	});

	it("rejects a future version", () => {
		expect(() => migrate({ version: 2 })).toThrow(/version/);
	});

	it("rejects non-numeric selection indices", () => {
		expect(() => migrate({ selection: { time: "3" } })).toThrow(
			StateCodecError,
		);
	});

	it("reports invalid JSON as a StateCodecError", () => {
		expect(() => decodeState("{not json")).toThrow(StateCodecError);
	});
});
