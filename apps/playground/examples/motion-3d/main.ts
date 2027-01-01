import "@kvaderjs/ui";
import { inlineSourceFromTyped } from "@kvaderjs/core";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import { installHarness } from "../../src/lib/harness";
import { mountPanel } from "../../src/lib/showcase";
import { scalarVolume } from "../../src/lib/synthetic";
import { fixture, fixtureSource } from "../../src/lib/volumes";

/**
 * Motion & 3D — the playback, divider-sweep, dual-time and orbit scenarios on
 * one page, chosen by `?scene=`. Also covers the Export menu (APNG / frames),
 * the burn-in overlay toggle, 3D presets and the opacity scalar / transfer
 * graph (all in the toolbar 3D group once a `mpr+3d` layout is up).
 *
 * `recording.spec.ts` drives this page: it reads `window.__viewer`,
 * `window.__PHASE3_READY__` and `window.__LAST_RECORDING__`, one URL per scene.
 */

type Scene = "playback" | "sweep" | "dual-time" | "orbit";

const SCENES: Record<Scene, string> = {
	playback:
		"single time series — ▶ to play; Export ▸ time ▸ APNG records a turn",
	sweep: "static split — Export ▸ divider sweeps the divider edge-to-edge",
	"dual-time":
		"two time series in a split — the t₂ slider moves only the comparison",
	orbit: "mpr + 3D — Export ▸ orbit spins the 3D camera one full turn",
};

const params = new URLSearchParams(location.search);
const scene = (params.get("scene") ?? "playback") as Scene;
const active: Scene = scene in SCENES ? scene : "playback";

const viewer = document.getElementById("viewer") as KvaderViewerElement;
(window as unknown as Record<string, unknown>).__viewer = viewer;

const panel = mountPanel({
	title: `motion & 3D — ${active}`,
	intro: SCENES[active],
});

for (const name of Object.keys(SCENES) as Scene[]) {
	const b = panel.addButton(name, () => {
		const next = new URLSearchParams(location.search);
		next.set("scene", name);
		location.search = next.toString();
	});
	if (name === active) b.disabled = true;
}

panel.addNote("");
let burnIn = false;
panel.addCheckbox("burn-in overlay on export", burnIn, (checked) => {
	burnIn = checked;
	viewer.configureExport({ burnIn: checked });
	panel.log(`configureExport({ burnIn: ${checked} })`);
});

viewer.addEventListener("kvader-recording-complete", (e) => {
	const { format, blob } = (e as CustomEvent<{ format: string; blob: Blob }>)
		.detail;
	panel.log(`recording complete (${format}, ${blob.size} bytes) — downloaded`);
	(window as unknown as Record<string, unknown>).__LAST_RECORDING__ = {
		format,
		size: blob.size,
	};
});

async function setup(): Promise<void> {
	if (active === "orbit") viewer.setLayout("mpr+3d");

	if (active === "playback") {
		await viewer.setSource(fixtureSource("dyn"));
	} else if (active === "orbit") {
		await viewer.setSource(fixtureSource("ct-oblique"));
	} else if (active === "dual-time") {
		await viewer.setSource(fixtureSource("dyn"));
		await viewer.setComparisonSource(fixtureSource("dyn"));
	} else {
		// sweep: a static split, both sides the same meta so the divider is the
		// only thing moving during the export.
		const { meta } = fixture("ct");
		await viewer.setSource(fixtureSource("ct"));
		await viewer.setComparisonSource(
			inlineSourceFromTyped(
				meta,
				scalarVolume(
					{ x: meta.dims[0], y: meta.dims[1], z: meta.dims[2] },
					Math.PI,
				),
			),
		);
	}
	panel.setStatus(`ready — ${active}`);
}

const ready = setup()
	.then(() => {
		(window as unknown as Record<string, unknown>).__PHASE3_READY__ = true;
	})
	.catch((err: unknown) => {
		panel.setStatus(`error: ${String(err)}`);
		console.error(err);
	});

installHarness({
	ready,
	viewers: () => [viewer],
	legacyFlag: "__PHASE3_READY__",
});
