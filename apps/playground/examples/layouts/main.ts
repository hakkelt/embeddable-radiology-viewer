import "@kvaderjs/ui";
import { isLayoutPreset } from "@kvaderjs/core";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel } from "../../src/lib/showcase";
import { fixtureSource } from "../../src/lib/volumes";

/**
 * Layout presets and the `setLayouts` allow-list.
 *
 * - buttons call `setLayout("single" | "mpr" | "mpr+3d")` directly;
 * - `setLayouts([...])` restricts the toolbar Layout menu (one entry hides it);
 * - the `layout` attribute is set to a bad value on purpose — the element
 *   warns once and falls back to `single` (watch the console);
 * - "add viewer" mounts a second independent `<kvader-viewer>` on the page
 *   (no RenderingEngine id collision).
 */

const row = document.getElementById("row") as HTMLElement;
const a = document.getElementById("a") as KvaderViewerElement;
const panel = mountPanel({
	title: "layouts",
	intro: "presets · setLayouts allow-list · invalid layout attribute",
});

for (const preset of ["single", "mpr", "mpr+3d"] as const) {
	panel.addButton(preset, () => {
		a.setLayout(preset);
		panel.log(`setLayout(${preset})`);
	});
}

panel.addNote("toolbar Layout menu:");
panel.addButton("allow all", () => {
	a.setLayouts(["single", "mpr", "mpr+3d"]);
	panel.log("setLayouts(all)");
});
panel.addButton("allow single+mpr", () => {
	a.setLayouts(["single", "mpr"]);
	panel.log("setLayouts([single, mpr])");
});
panel.addButton("lock to single (menu hidden)", () => {
	a.setLayouts(["single"]);
	panel.log("setLayouts([single]) — menu hidden");
});

panel.addNote("layout attribute:");
panel.addButton('set layout="mpr"', () => {
	a.setAttribute("layout", "mpr");
	panel.log('attr layout="mpr"');
});
panel.addButton('set layout="quad" (invalid)', () => {
	a.setAttribute("layout", "quad");
	panel.log(
		'attr layout="quad" — expect one console warning, falls back to single',
	);
});

let added = false;
panel.addButton("add viewer", () => {
	if (added) return;
	added = true;
	const b = document.createElement("kvader-viewer") as KvaderViewerElement;
	row.appendChild(b);
	void b
		.setSource(fixtureSource("ct-oblique"))
		.then(() => panel.log("second viewer ready"));
});

const hash = location.hash.replace("#", "");
const start = isLayoutPreset(hash) ? hash : "single";
a.setLayout(start);
const ready = a
	.setSource(fixtureSource("ct"))
	.then(() => panel.setStatus(`ready — layout "${start}"`))
	.catch((err: unknown) => {
		panel.setStatus(`error: ${String(err)}`);
		console.error(err);
	});

installHarness({ ready, viewers: () => [a] });
