import "@kvaderjs/ui";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel, toolbarGroups } from "../../src/lib/showcase";
import { type FixtureName, fixtureSource } from "../../src/lib/volumes";

/**
 * Zero-config mount. Hand `<kvader-viewer>` a single `VolumeSource` and it
 * renders — no layout, no toolbar wiring. The buttons swap in the four scalar
 * `ct` fixtures (full meta, aniso spacing, oblique direction, minimal meta) so
 * the aspect-ratio / direction-cosine / optional-metadata paths are all
 * reachable by eye. The status line reports which toolbar groups appeared:
 * a plain scalar volume shows Layout / Manipulation / Measure / Output only.
 */

const viewer = document.getElementById("viewer") as KvaderViewerElement;
const panel = mountPanel({
	title: "basics — zero-config mount",
	intro: "one setSource() call, no other configuration",
});

async function load(name: FixtureName): Promise<void> {
	panel.setStatus(`loading ${name}…`);
	await viewer.setSource(fixtureSource(name));
	// A short timeout (not rAF — headless preview panes starve it) lets the
	// toolbar render before we read its groups.
	setTimeout(() => {
		panel.setStatus(
			`${name} rendered\ntoolbar groups: ${toolbarGroups(viewer).join(", ") || "(none)"}`,
		);
		panel.log(`setSource(${name}) ok`);
	}, 50);
}

for (const name of ["ct", "ct-aniso", "ct-oblique", "ct-minimal"] as const) {
	panel.addButton(name, () => void load(name));
}

const ready = load("ct").catch((err: unknown) => {
	panel.setStatus(`error: ${String(err)}`);
	console.error(err);
});

installHarness({ ready, viewers: () => [viewer] });
