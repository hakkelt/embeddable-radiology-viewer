import "@volview/ui";
import { installHarness } from "../../src/lib/harness";
import { HttpSource } from "@volview/core";
import type { VolumeViewerElement } from "@volview/ui";

/**
 * Two `<volume-viewer>`s on one page, both fed by `HttpSource` against the
 * reference backend:
 *
 *   cd packages/server && uv run volview-server --port 8000
 *
 * left  — `ct`  : plain 3D int16, no toolbar dimension controls;
 * right — `raw` : echo x channel complex64, generated axis selectors +
 *                 representation menu, slabs fetched lazily per selection.
 */

const BASE =
	new URLSearchParams(location.search).get("base") ?? "http://127.0.0.1:8000";

const log = document.getElementById("log")!;
const err = document.getElementById("err")!;
const write = (m: string) => {
	log.textContent = `${m}\n${log.textContent}`
		.split("\n")
		.slice(0, 60)
		.join("\n");
};

async function mount(id: string, volumeId: string, deliversComplex: boolean) {
	const el = document.getElementById(id) as VolumeViewerElement;
	el.setLayout("single");
	const src = new HttpSource(BASE, volumeId, { deliversComplex });
	try {
		await el.setSource(src);
		write(`${volumeId}: ready via ${BASE}`);
		(window as unknown as Record<string, unknown>)[
			`__${id.toUpperCase()}_READY__`
		] = true;
	} catch (e) {
		err.textContent = `${volumeId}: ${(e as Error).message}\n\nStart the server: cd packages/server && uv run volview-server --port 8000`;
	}
}

const ready = Promise.all([
	mount("ct", "ct", false),
	mount("raw", "raw", true),
]).then(() => undefined);

installHarness({
	ready,
	viewers: () =>
		["ct", "raw"]
			.map((id) => document.getElementById(id) as VolumeViewerElement | null)
			.filter((el): el is VolumeViewerElement => el !== null),
});
