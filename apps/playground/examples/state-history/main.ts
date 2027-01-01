import "@kvaderjs/ui";
import {
	decodeStateFromParam,
	encodeStateToParam,
	type ViewerState,
} from "@kvaderjs/core";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel, stateDeepLink } from "../../src/lib/showcase";
import { fixtureSource } from "../../src/lib/volumes";

/**
 * State snapshot / restore and the undo-redo history.
 *
 * - every state-affecting interaction fires `kvader-state-change` (coalesced to one
 *   per frame) — logged here;
 * - `undo()` / `redo()` walk the internal history ring; the buttons reflect
 *   `canUndo` / `canRedo`;
 * - "copy deep link" serialises `getState()` with `encodeStateToParam` and puts
 *   `#state=…` on the clipboard; reloading that URL restores the view on load.
 *
 * `cplx-nd` is complex over echo × channel — lots of state to move around
 * (representation, two axis selectors, VOI, 3D opacity curve).
 */

const viewer = document.getElementById("viewer") as KvaderViewerElement;
const panel = mountPanel({
	title: "state & history",
	intro: "kvader-state-change · undo/redo · #state= deep link",
});

let last: ViewerState | null = null;
viewer.addEventListener("kvader-state-change", (e) => {
	last = (e as CustomEvent<ViewerState>).detail;
	panel.log(
		`state: repr=${last.representation} sel=${JSON.stringify(last.selection)}` +
			(last.divider !== undefined
				? ` divider=${JSON.stringify(last.divider)}`
				: ""),
	);
	refresh();
});

const undoBtn = panel.addButton("undo()", () => void viewer.undo());
const redoBtn = panel.addButton("redo()", () => void viewer.redo());

function refresh(): void {
	undoBtn.disabled = !viewer.canUndo;
	redoBtn.disabled = !viewer.canRedo;
}

panel.addNote("");
panel.addButton("copy deep link", () => {
	const param = encodeStateToParam(viewer.getState());
	const url = `${location.origin}${location.pathname}#state=${param}`;
	void navigator.clipboard?.writeText(url).then(
		() => panel.log("deep link copied to clipboard"),
		() => panel.log(`deep link: ${url}`),
	);
});
panel.addButton("log getState()", () => {
	panel.log(JSON.stringify(viewer.getState()));
});

async function start(): Promise<void> {
	await viewer.setSource(fixtureSource("cplx-nd"));
	const link = stateDeepLink();
	if (link) {
		await viewer.applyState(decodeStateFromParam(link));
		panel.setStatus("restored from #state= deep link");
	} else {
		panel.setStatus("ready — change repr / axes / window, then undo/redo");
	}
	refresh();
}

const ready = start().catch((err: unknown) => {
	panel.setStatus(`error: ${String(err)}`);
	console.error(err);
});

installHarness({ ready, viewers: () => [viewer] });
