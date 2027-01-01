import "@kvaderjs/ui";
import type { PrimaryToolId, SessionAnnotation } from "@kvaderjs/core";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel } from "../../src/lib/showcase";
import { fixtureSource } from "../../src/lib/volumes";

/**
 * Tools, measurements and single-frame output.
 *
 * - the primary-button tool is one radio set across Manipulation + Measure;
 *   `setPrimaryTool(id)` / `getPrimaryTool()`;
 * - draw a few length / ROI annotations, then `getAnnotations()` →
 *   `setAnnotations()` round-trips them (session-only, never persisted);
 * - `clearAnnotations()`, `resetView()`, `saveImage()` (downloads a PNG).
 *
 * An `mpr` layout gives real ortho panes to measure in.
 */

const viewer = document.getElementById("viewer") as KvaderViewerElement;
viewer.setLayout("mpr");
const panel = mountPanel({
	title: "tools & measure",
	intro: "primary tool radio · annotation round-trip · resetView / saveImage",
});

const TOOLS: PrimaryToolId[] = [
	"wwwc",
	"pan",
	"zoom",
	"scroll",
	"length",
	"angle",
	"rect-roi",
	"ellipse-roi",
	"probe",
];

panel.addSelect("tool", TOOLS, (value) => {
	viewer.setPrimaryTool(value as PrimaryToolId);
	panel.log(
		`setPrimaryTool(${value}) — getPrimaryTool()=${viewer.getPrimaryTool()}`,
	);
});

let saved: SessionAnnotation[] = [];

panel.addNote("annotations:");
panel.addButton("count", () => {
	panel.log(`getAnnotations() → ${viewer.getAnnotations().length}`);
});
panel.addButton("save", () => {
	saved = viewer.getAnnotations();
	panel.log(`saved ${saved.length} annotation(s)`);
});
panel.addButton("clear", () => {
	viewer.clearAnnotations();
	panel.log("clearAnnotations()");
});
panel.addButton("restore", () => {
	viewer.setAnnotations(saved);
	panel.log(`setAnnotations() ← ${saved.length}`);
});

panel.addNote("output:");
panel.addButton("resetView()", () => {
	viewer.resetView();
	panel.log("resetView()");
});
panel.addButton("saveImage()", () => {
	void viewer
		.saveImage()
		.then((blob) =>
			panel.log(`saveImage() → ${blob ? `${blob.size} bytes PNG` : "null"}`),
		);
});

const ready = viewer
	.setSource(fixtureSource("ct"))
	.then(() => {
		viewer.setPrimaryTool("length");
		panel.setStatus(
			"ready — pick a tool, draw in an ortho pane, round-trip the annotations",
		);
	})
	.catch((err: unknown) => {
		panel.setStatus(`error: ${String(err)}`);
		console.error(err);
	});

installHarness({ ready, viewers: () => [viewer] });
