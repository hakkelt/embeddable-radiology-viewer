import "@kvaderjs/ui";
import {
	type IconSet,
	type KvaderViewerElement,
	OUTPUT_SHORTCUTS,
	PRIMARY_TOOL_SHORTCUTS,
	type ToolbarGroupName,
	type ToolbarOptions,
	type ToolbarTheme,
} from "@kvaderjs/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel } from "../../src/lib/showcase";
import { fixtureSource } from "../../src/lib/volumes";

/**
 * Host configuration of the toolbar (`configureToolbar`): colours, icons,
 * shape and position, a groups allow-list, and host-supplied `extra` buttons
 * that emit `kvader-extra-action`. Single-key shortcuts fire while the viewer
 * holds focus — the reference is printed below.
 *
 * `cplx-nd` is loaded so that the optional groups for complex data and extra
 * dimensions are present to be filtered.
 */

const viewer = document.getElementById("viewer") as KvaderViewerElement;
const panel = mountPanel({
	title: "toolbar config",
	intro: "theme · icons · shape · position · groups · extra buttons",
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

/** What a page of your own could pass in. */
const OWN_THEME: ToolbarTheme = {
	base: "graphite",
	bar: "#241433",
	panel: "#38204e",
	line: "#55356f",
	accent: "#ff7ac6",
	onAccent: "#2a0a1e",
};
/** One filled path per icon; the rest comes from Lucide. */
const OWN_ICONS: IconSet = {
	viewBox: "0 0 10 10",
	filled: true,
	paths: {
		pan: "M5 0 7 2H3ZM5 10 3 8h4ZM0 5 2 3v4ZM10 5 8 7V3ZM4 4h2v2H4Z",
		zoom: "M4 0a4 4 0 1 0 2.4 7.2L9 9.8 9.8 9 7.2 6.4A4 4 0 0 0 4 0Zm0 1.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2Z",
		scroll: "M5 0 8 4H2ZM5 10 2 6h6Z",
	},
};

const addOption = (name: string, choices: Record<string, ToolbarOptions>) =>
	panel.addSelect(name, Object.keys(choices), (value) => {
		viewer.configureToolbar(choices[value]);
		panel.log(`configureToolbar(${JSON.stringify(choices[value])})`);
	});
addOption("theme", {
	auto: { theme: "auto" },
	light: { theme: "light" },
	graphite: { theme: "graphite" },
	teal: { theme: "teal" },
	stone: { theme: "stone" },
	"your own": { theme: OWN_THEME },
});
addOption("icons", {
	lucide: { icons: "lucide" },
	tabler: { icons: "tabler" },
	phosphor: { icons: "phosphor" },
	"your own": { icons: OWN_ICONS },
});
addOption("shape", {
	rounded: { shape: "rounded" },
	square: { shape: "square" },
	round: { shape: "round" },
});
addOption("position", {
	top: { position: "top" },
	left: { position: "left" },
	floating: { position: "floating" },
});
panel.addCheckbox("autoHide (floating)", false, (checked) => {
	viewer.configureToolbar({ autoHide: checked });
	panel.log(`autoHide → ${checked}`);
});
panel.addCheckbox("imageText", true, (checked) => {
	viewer.configureToolbar({ imageText: checked });
	panel.log(`imageText → ${checked}`);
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
