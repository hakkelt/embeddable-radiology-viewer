import "@kvaderjs/ui";
import type { Representation } from "@kvaderjs/core";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel, toolbarGroups } from "../../src/lib/showcase";
import {
	type FixtureName,
	fixture,
	fixtureSource,
} from "../../src/lib/volumes";

/**
 * Signal representations and the generated Dimensions controls.
 *
 * `cplx-nd` is complex over echo × channel — the Signal menu offers
 * magnitude / phase / real / imaginary / logMagnitude, and Dimensions gets an
 * echo and a channel selector. `twelve` has twelve extra axes, which overflow
 * the inline row into the Dimensions popover. `dup-time` has two axes both
 * named `time` (differing case): the first arms Playback, the second is a
 * plain selector.
 */

const viewer = document.getElementById("viewer") as KvaderViewerElement;
const panel = mountPanel({
	title: "signal & dimensions",
	intro: "complex representations + generated axis controls",
});

function describe(name: FixtureName): string {
	const { meta } = fixture(name);
	const axes =
		meta.extra.map((d) => `${d.name}[${d.size}]`).join(" × ") || "none";
	return `${name}: ${meta.dtype}, axes ${axes}`;
}

async function load(name: FixtureName): Promise<void> {
	panel.setStatus(`loading ${name}…`);
	await viewer.setSource(fixtureSource(name));
	// A short timeout (not rAF — headless preview panes starve it) lets the
	// toolbar render before we read its groups.
	setTimeout(() => {
		panel.setStatus(
			`${describe(name)}\ntoolbar groups: ${toolbarGroups(viewer).join(", ")}`,
		);
		panel.log(`loaded ${name}`);
	}, 50);
}

for (const name of ["cplx-nd", "twelve", "dup-time", "phase-ramp"] as const) {
	panel.addButton(name, () => void load(name));
}

panel.addNote("representation (complex volumes only):");
panel.addSelect(
	"repr",
	["magnitude", "phase", "real", "imaginary", "logMagnitude"],
	(value) => {
		const state = viewer.getState();
		state.representation = value as Representation;
		void viewer
			.applyState(state)
			.then(() => panel.log(`representation → ${value}`));
	},
);

const ready = load("cplx-nd").catch((err: unknown) => {
	panel.setStatus(`error: ${String(err)}`);
	console.error(err);
});

installHarness({ ready, viewers: () => [viewer] });
