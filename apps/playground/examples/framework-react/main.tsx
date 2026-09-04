import * as cornerstone from "@cornerstonejs/core";
import { VolumeViewer, type VolumeViewerHandle } from "@volview/react";
import type { VolumeSource } from "@volview/ui";
import { StrictMode, useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { type FixtureName, fixtureSource } from "../../src/lib/volumes";

/**
 * §15.2 — the React 19 wrapper in a real app. Everything the spec drives is on
 * `window.__fw`: swap the object-valued `source` prop, count live rendering
 * engines across a StrictMode double-mount, read the recording-callback count.
 */
window.__cornerstone = cornerstone;

let setSourceExternal: (s: VolumeSource) => void = () => {};
let recordingCalls = 0;

function App() {
	const [source, setSource] = useState<VolumeSource | null>(() =>
		fixtureSource("ct"),
	);
	const handleRef = useRef<VolumeViewerHandle>(null);
	setSourceExternal = (s) => setSource(s);

	const onRecordingComplete = useCallback(() => {
		recordingCalls += 1;
	}, []);

	return (
		<VolumeViewer
			ref={handleRef}
			source={source}
			layout="single"
			onRecordingComplete={onRecordingComplete}
			style={{ display: "block", width: "100%", height: "100%" }}
		/>
	);
}

const container = document.getElementById("root") as HTMLElement;
let root = createRoot(container);
function mount() {
	root.render(
		<StrictMode>
			<App />
		</StrictMode>,
	);
}
mount();

window.__fw = {
	setSource: (name: string) =>
		setSourceExternal(fixtureSource(name as FixtureName)),
	element: () =>
		document.querySelector("#root volume-viewer") as HTMLElement | null,
	engineCount: () =>
		(cornerstone.getRenderingEngines?.() ?? []).length as number,
	get recordingCalls() {
		return recordingCalls;
	},
	unmount: () => root.unmount(),
	remount: () => {
		root = createRoot(container);
		mount();
	},
};
