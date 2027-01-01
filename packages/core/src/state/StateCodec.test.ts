import { describe, expect, it } from "vitest";
import {
	decodeState,
	decodeStateFromParam,
	encodeState,
	encodeStateToParam,
	migrate,
	StateCodecError,
	type ViewerState,
} from "./StateCodec.js";

const full: ViewerState = {
	version: 1,
	layout: "mpr+3d",
	selection: { time: 3, echo: 1 },
	representation: "phase",
	voi: { lower: -3.14, upper: 3.14 },
	divider: { cell_0: 42 },
	links: {
		camera: "offset",
		voi: "offset",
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

	it("clamps out-of-range divider values", () => {
		expect(migrate({ divider: { a: 140, b: -5 } }).divider).toEqual({
			a: 100,
			b: 0,
		});
	});

	it("keeps a single-number divider as the every-cell position", () => {
		// A producer with no cell ids to key by — `view(split=42)` — says it this
		// way; the viewer applies it to every cell.
		expect(migrate({ divider: 42 }).divider).toBe(42);
		expect(migrate({ divider: 140 }).divider).toBe(100);
		expect(migrate({ divider: Number.NaN }).divider).toBeUndefined();
	});

	it("keeps measurements, and drops entries that are none", () => {
		const line = { annotationUID: "1", metadata: { toolName: "Length" } };
		expect(migrate({ annotations: [line, null, 3] }).annotations).toEqual([
			line,
		]);
		// Absent and empty differ: only the second clears what is there.
		expect(migrate({}).annotations).toBeUndefined();
		expect(migrate({ annotations: [] }).annotations).toEqual([]);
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
