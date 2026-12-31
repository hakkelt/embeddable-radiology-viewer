import "@kvader/ui";
import * as cornerstone from "@cornerstonejs/core";
import type { LayoutPreset } from "@kvader/core";
import {
	decodeStateFromParam,
	encodeStateToParam,
	HttpSource,
	inlineSourceFromTyped,
	type VolumeSource,
} from "@kvader/core";
import type { KvaderViewerElement } from "@kvader/ui";
import { installHarness } from "../../src/lib/harness";
import { ControllableSource, fixtureKernelSource } from "../../src/lib/sources";
import {
	type FixtureName,
	fixture,
	fixtureSource,
	isFixtureName,
} from "../../src/lib/volumes";

/**
 * The one example page the e2e suite drives. Everything a spec needs to vary —
 * which fixture, which layout, one viewer or two, comparison on or off — is a
 * query parameter, so a new assertion needs a new spec and not a new page.
 *
 *   /examples/fixture/index.html?volume=cplx-nd&layout=mpr%2B3d
 *   /examples/fixture/index.html?volume=ct&viewers=2&volume2=dyn
 *   /examples/fixture/index.html?volume=dyn&compare=dyn
 *   /examples/fixture/index.html?volume=ct&layouts=mpr
 */
// The suite's cache and texture assertions need the same cornerstone instance
// the element uses; this page is dev-only, so exposing it here is safe.
(window as unknown as Record<string, unknown>).__cornerstone = cornerstone;
// The deep-link codec, so a spec builds a link the same way this page reads one.
(window as unknown as Record<string, unknown>).__kvaderState = {
	encodeStateToParam,
	decodeStateFromParam,
};

const params = new URLSearchParams(location.search);
const status = document.getElementById("status") as HTMLDivElement;
const hosts = document.getElementById("hosts") as HTMLDivElement;

function fixtureParam(
	key: string,
	fallback: FixtureName | null,
): FixtureName | null {
	const raw = params.get(key);
	if (raw === null) return fallback;
	if (!isFixtureName(raw)) throw new Error(`Unknown fixture: ${raw}`);
	return raw;
}

/** Passed through verbatim: an invalid value is itself a test case. */
const layoutAttribute = params.get("layout");
const viewerCount = params.get("viewers") === "2" ? 2 : 1;
const primary = fixtureParam("volume", "ct") as FixtureName;
const secondary = fixtureParam("volume2", primary) as FixtureName;
const compare = fixtureParam("compare", null);
const layouts = params.get("layouts");

/**
 * `?hostcss=1` — a host page whose global CSS is actively hostile: margins on
 * everything and a scaled, offset canvas rule. None of it may cross the shadow
 * boundary, and none of it may move the viewer's hit-testing.
 */
if (params.get("hostcss") === "1") {
	const style = document.createElement("style");
	style.textContent = `
    * { margin: 40px !important; box-sizing: border-box; }
    canvas { transform: scale(.5) translate(30px, 30px); }
    body { padding: 12px; }
  `;
	document.head.appendChild(style);
}

/**
 * `?offset=1` — the viewer inside a translated parent, below a tall spacer, on
 * a scrolled page: the client-to-world mapping has to survive all three.
 */
if (params.get("offset") === "1") {
	const spacer = document.createElement("div");
	spacer.style.cssText = "height:800px;background:#222;";
	document.body.insertBefore(spacer, hosts);
	hosts.style.cssText +=
		";transform: translate(37px, 23px); height: 600px; width: 70%;";
}

/** `?button=1` — a light-DOM button before the viewer, for the focus-order test. */
if (params.get("button") === "1") {
	const button = document.createElement("button");
	button.id = "before";
	button.textContent = "before";
	document.body.insertBefore(button, hosts);
}

/**
 * `?closedhost=1` — the viewer placed inside somebody else's *closed* shadow
 * root, the one nesting the element documents as unsupported. Nothing outside that root — including this harness — can reach in
 * afterwards, so the element has to detect and report the situation itself
 * from `connectedCallback`, before this function's caller ever touches it.
 */
function makeViewer(id: string): KvaderViewerElement {
	const el = document.createElement("kvader-viewer") as KvaderViewerElement;
	el.id = id;
	if (layoutAttribute !== null) el.setAttribute("layout", layoutAttribute);
	if (params.get("closedhost") === "1") {
		const outerHost = document.createElement("div");
		outerHost.id = `${id}-closed-host`;
		const closedRoot = outerHost.attachShadow({ mode: "closed" });
		closedRoot.appendChild(el);
		hosts.appendChild(outerHost);
	} else {
		hosts.appendChild(el);
	}
	if (layouts !== null) el.setLayouts(layouts.split(",") as LayoutPreset[]);

	// Toolbar configuration surface, driven by query params so a spec
	// varies it without a new page.
	//   ?toolbarpos=top  ?toolbarautohide=1
	//   ?toolbargroups=manipulation,output   (allow-list; others removed)
	//   ?toolbarextra=1  (adds one host button, shortcut "x", counting clicks)
	const toolbarPos = params.get("toolbarpos");
	const toolbarGroups = params.get("toolbargroups");
	const options: Parameters<KvaderViewerElement["configureToolbar"]>[0] = {};
	if (toolbarPos === "top" || toolbarPos === "bottom")
		options.position = toolbarPos;
	if (params.get("toolbarautohide") === "1") options.autoHide = true;
	if (toolbarGroups !== null)
		options.groups = toolbarGroups.split(",").filter(Boolean) as NonNullable<
			typeof options.groups
		>;
	if (params.get("toolbarextra") === "1") {
		const w = window as unknown as Record<string, unknown>;
		w.__hostExtraClicks = 0;
		options.extra = [
			{
				id: "host-x",
				label: "Host X",
				title: "Host action",
				key: "x",
				onClick: () => {
					w.__hostExtraClicks = (w.__hostExtraClicks as number) + 1;
				},
			},
		];
	}
	if (Object.keys(options).length > 0) el.configureToolbar(options);

	// `?burnin=1` — stamp the burn-in overlay onto exported frames.
	if (params.get("burnin") === "1") el.configureExport({ burnIn: true });
	return el;
}

const viewers = [makeViewer("viewer")];
if (viewerCount === 2) viewers.push(makeViewer("viewer-b"));

/**
 * `?mismatch=1` — metadata that claims more data than it has. The spec drives
 * it through the real element so the failure is observed where a host app
 * would see it, not at a unit boundary.
 */
function mismatchedSource() {
	const f = fixture("stride");
	return inlineSourceFromTyped(
		{ ...f.meta, extra: [{ name: "echo", size: 3 }] },
		f.data,
	);
}

function slowSource(name: FixtureName, delayMs: number): VolumeSource {
	const concurrency = Number(params.get("concurrency") ?? 0) || undefined;
	const gateRaw = params.get("gate");
	const gateAboveFrame = gateRaw === null ? undefined : Number(gateRaw);
	const src = new ControllableSource(fixtureSource(name), {
		delayMs,
		concurrency,
		gateAboveFrame,
	});
	if (gateAboveFrame !== undefined)
		(window as unknown as Record<string, unknown>).__releaseGate = () =>
			src.releaseGate();
	return src;
}

/**
 * `?transport=inline|kernel|http|slow` — the same fixture behind a different
 * `VolumeSource`. `slow` wraps the inline data in the controllable source, so
 * `?transport=slow&delay=150` gives the loading specs traffic to watch.
 * `http` needs the reference backend and takes a server-side volume id in
 * `?remote=` (`ct`, `mese`, `raw`).
 */
function sourceFor(name: FixtureName): VolumeSource {
	const transport = params.get("transport") ?? "inline";
	const delayMs = Number(params.get("delay") ?? 0);
	switch (transport) {
		case "kernel":
			return fixtureKernelSource(name, { delayMs });
		case "http": {
			const base = params.get("base") ?? "http://127.0.0.1:8199";
			const remote = params.get("remote") ?? "ct";
			const http = new HttpSource(base, remote, {
				deliversComplex: remote === "raw" && params.get("projects") !== "1",
				// `?pyramid=1` opts the backend volume into coarse-first loading.
				pyramidLevels: params.get("pyramid") === "1" ? 3 : undefined,
			});
			return delayMs > 0 ? new ControllableSource(http, { delayMs }) : http;
		}
		case "slow":
			return slowSource(name, delayMs);
		default:
			return fixtureSource(name);
	}
}

// Building a fresh source is how a host retries after a transport failure; the
// suite needs the same factory this page used.
(window as unknown as Record<string, unknown>).__kvaderMakeSource = () =>
	sourceFor(primary);

const ready = (async () => {
	if (params.get("mismatch") === "1") {
		await viewers[0].setSource(mismatchedSource());
		return;
	}
	await viewers[0].setSource(sourceFor(primary));
	if (viewers[1]) await viewers[1].setSource(sourceFor(secondary));
	if (compare) await viewers[0].setComparisonSource(fixtureSource(compare));

	// Deep link: `#state=<param>` restores a serialized view on load. The codec
	// is the library's; reading the URL is the host's job, and this page is the
	// reference host.
	const deepLink = location.hash.startsWith("#state=")
		? location.hash.slice("#state=".length)
		: null;
	if (deepLink) await viewers[0].applyState(decodeStateFromParam(deepLink));
})()
	.then(() => {
		status.textContent = `fixture ${primary}${compare ? ` vs ${compare}` : ""}`;
	})
	.catch((err: unknown) => {
		status.textContent = `error: ${String(err)}`;
		console.error(err);
		throw err;
	});

installHarness({ ready, viewers });
