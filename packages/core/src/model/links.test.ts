import { describe, expect, it } from "vitest";
import type { VolumeMeta } from "./types.js";
import { defaultLinks, linkableAxes } from "./types.js";

const meta = (
	extra: { name: string; size: number }[],
): Pick<VolumeMeta, "extra"> => ({ extra });

describe("defaultLinks", () => {
	it("camera and voi default to offset (locked, zero offset); shared axes default to linked", () => {
		const links = defaultLinks(
			meta([{ name: "echo", size: 3 }]),
			meta([{ name: "echo", size: 3 }]),
		);
		expect(links).toMatchObject({
			camera: "offset",
			voi: "offset",
			axes: { echo: "linked" },
		});
	});

	it("a time axis defaults to offset (the timeDiff behaviour)", () => {
		const links = defaultLinks(
			meta([{ name: "time", size: 10 }]),
			meta([{ name: "time", size: 10 }]),
		);
		expect(links.axes.time).toBe("offset");
	});

	it("an axis present on only one side is free", () => {
		const links = defaultLinks(
			meta([{ name: "echo", size: 3 }]),
			meta([{ name: "channel", size: 8 }]),
		);
		expect(links.axes).toEqual({ echo: "free", channel: "free" });
	});
});

describe("linkableAxes", () => {
	it("is the intersection of the two axis-name sets", () => {
		expect(
			linkableAxes(
				meta([
					{ name: "echo", size: 3 },
					{ name: "time", size: 4 },
				]),
				meta([{ name: "time", size: 4 }]),
			),
		).toEqual(["time"]);
	});
});
