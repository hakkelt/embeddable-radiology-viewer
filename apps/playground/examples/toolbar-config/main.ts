import "@kvader/ui";
import {
	type KvaderViewerElement,
	OUTPUT_SHORTCUTS,
	PRIMARY_TOOL_SHORTCUTS,
	type ToolbarGroupName,
} from "@kvader/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel } from "../../src/lib/showcase";
import { fixtureSource } from "../../src/lib/volumes";

/**
 * Host configuration of the floating toolbar (`configureToolbar`):
 * position, auto-hide (rests at reduced opacity), a groups allow-list, and
 * host-supplied `extra` buttons that emit `kvader-extra-action`. Single-key
 * shortcuts fire while the viewer holds focus — the reference is printed below.
 *
 * `cplx-nd` is loaded so every optional group (Signal, Dimensions, Playback…)
 * is present to be filtered.
 */

const viewer = document.getElementById("viewer") as KvaderViewerElement;
const panel = mountPanel({
	title: "toolbar config",
	intro: "position · auto-hide · groups allow-list · extra buttons",
});

const ALL_GROUPS: ToolbarGroupName[] = [
	"layout",
	"manipulation",
	"measure",
	"signal",
	"dimensions",
	"playback",
	"compare",
	"3d",
	"output",
	"extra",
];

panel.addSelect("position", ["bottom", "top"], (value) => {
	viewer.configureToolbar({ position: value as "top" | "bottom" });
	panel.log(`position → ${value}`);
});
panel.addCheckbox("autoHide", false, (checked) => {
	viewer.configureToolbar({ autoHide: checked });
	panel.log(`autoHide → ${checked}`);
});

panel.addNote("groups allow-list (unchecked = removed):");
const boxes = new Map<ToolbarGroupName, HTMLInputElement>();
const applyGroups = () => {
	const groups = ALL_GROUPS.filter((g) => boxes.get(g)?.checked);
	viewer.configureToolbar({ groups });
	panel.log(`groups → [${groups.join(", ")}]`);
};
for (const g of ALL_GROUPS) {
	boxes.set(g, panel.addCheckbox(g, true, applyGroups));
}

panel.addNote("");
let extraCount = 0;
panel.addButton("add extra button", () => {
	extraCount += 1;
	const buttons = Array.from({ length: extraCount }, (_, i) => ({
		id: `host-${i + 1}`,
		label: `Host ${i + 1}`,
		title: `Host action ${i + 1}`,
		key: String(i + 1),
		onClick: () => panel.log(`extra onClick: host-${i + 1}`),
	}));
	viewer.configureToolbar({ extra: buttons });
	panel.log(`configureToolbar({ extra: ${extraCount} button(s) })`);
});
viewer.addEventListener("kvader-extra-action", (e) => {
	panel.log(`kvader-extra-action: ${(e as CustomEvent<string>).detail}`);
});

const shortcuts = [
	...Object.entries(PRIMARY_TOOL_SHORTCUTS).map(([id, k]) => `${k}=${id}`),
	...Object.entries(OUTPUT_SHORTCUTS).map(([id, k]) => `${k}=${id}`),
].join("  ");
panel.addNote(`shortcuts (viewer focused): ${shortcuts}`);

const ready = viewer
	.setSource(fixtureSource("cplx-nd"))
	.then(() => panel.setStatus("ready — reconfigure the toolbar from the panel"))
	.catch((err: unknown) => {
		panel.setStatus(`error: ${String(err)}`);
		console.error(err);
	});

installHarness({ ready, viewers: () => [viewer] });
