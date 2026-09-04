import "@volview/ui";
import type { VolumeViewerElement } from "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel } from "../../src/lib/showcase";
import { fixtureSource } from "../../src/lib/volumes";

/**
 * Comparison split. `setComparisonSource` brings up the divider; the toolbar
 * Compare group carries the link toggles (camera, VOI, representation, and one
 * button per shared axis cycling linked → offset → free). This page drives the
 * data scenarios and the divider position; the link buttons are exercised by
 * hand in the toolbar.
 *
 * Scenarios:
 *  - static      — `ct` vs `ct-oblique`, camera + VOI linked by default;
 *  - dual time   — `dyn` vs `dyn`, the time axis defaults to `offset` so the
 *                  comparison-side t₂ slider moves independently;
 *  - echo axis   — `stride-nd` both sides, cycle the echo link button.
 */

const viewer = document.getElementById("viewer") as VolumeViewerElement;
const panel = mountPanel({
	title: "compare",
	intro: "divider split · camera/VOI/axis links (toolbar) · clearComparison",
});

async function scenario(
	label: string,
	primary: Parameters<typeof fixtureSource>[0],
	comparison: Parameters<typeof fixtureSource>[0],
): Promise<void> {
	panel.setStatus(`loading ${label}…`);
	await viewer.setSource(fixtureSource(primary));
	await viewer.setComparisonSource(fixtureSource(comparison));
	panel.setStatus(`${label}: ${primary} ⟷ ${comparison} — drag the divider`);
	panel.log(`scenario ${label}`);
}

panel.addButton(
	"static (ct ⟷ ct-oblique)",
	() => void scenario("static", "ct", "ct-oblique"),
);
panel.addButton(
	"dual time (dyn ⟷ dyn)",
	() => void scenario("dual time", "dyn", "dyn"),
);
panel.addButton(
	"echo axis (stride-nd)",
	() => void scenario("echo axis", "stride-nd", "stride-nd"),
);

panel.addNote("divider position:");
for (const pct of [25, 50, 75]) {
	panel.addButton(`${pct}%`, () => {
		const state = viewer.getState();
		// The divider is independent per viewport — set every cell currently
		// showing a split to the same percent for this demo button.
		if (state.divider) {
			for (const cellId of Object.keys(state.divider)) state.divider[cellId] = pct;
		}
		void viewer.applyState(state).then(() => panel.log(`divider → ${pct}%`));
	});
}

panel.addNote("");
panel.addButton("clearComparison()", () => {
	viewer.clearComparison();
	panel.log("comparison cleared");
	panel.setStatus("comparison cleared — pick a scenario to bring it back");
});

const ready = scenario("static", "ct", "ct-oblique").catch((err: unknown) => {
	panel.setStatus(`error: ${String(err)}`);
	console.error(err);
});

installHarness({ ready, viewers: () => [viewer] });
