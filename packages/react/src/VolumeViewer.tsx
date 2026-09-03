import "@volview/ui";
import type {
	LayoutConfig,
	ToolConfig,
	VolumeSource,
} from "@volview/ui";
import { VolumeViewerElement } from "@volview/ui";
import {
	createElement,
	forwardRef,
	useEffect,
	useImperativeHandle,
	useRef,
	type CSSProperties,
} from "react";

export interface RecordingCompleteDetail {
	blob: Blob;
	format: "apng" | "webm";
}

export interface VolumeViewerProps {
	/** The volume to render. Re-assigning calls `setSource` on the element. */
	source?: VolumeSource | null;
	/** Second volume for a divider split; `null`/omitted clears the split. */
	comparisonSource?: VolumeSource | null;
	layout?: LayoutConfig;
	toolConfig?: ToolConfig | "default";
	/** Fires when an APNG/WebM export finishes (`vv-recording-complete`). */
	onRecordingComplete?: (detail: RecordingCompleteDetail) => void;
	className?: string;
	style?: CSSProperties;
}

/** Imperative escape hatch: the raw custom element. */
export interface VolumeViewerHandle {
	readonly element: VolumeViewerElement | null;
}

/**
 * Thin React adapter over `<volume-viewer>`. The element is the
 * implementation; this only maps props to its imperative methods and one
 * event to a callback. Everything else is reachable through the ref.
 */
export const VolumeViewer = forwardRef<VolumeViewerHandle, VolumeViewerProps>(
	function VolumeViewer(props, ref) {
		const {
			source,
			comparisonSource,
			layout,
			toolConfig,
			onRecordingComplete,
			className,
			style,
		} = props;
		const elRef = useRef<VolumeViewerElement | null>(null);

		useImperativeHandle(ref, () => ({ get element() {
			return elRef.current;
		} }), []);

		// Ensure the element is upgraded before we touch its methods.
		useEffect(() => {
			void customElements.whenDefined("volume-viewer");
		}, []);

		useEffect(() => {
			const el = elRef.current;
			if (!el || !onRecordingComplete) return;
			const handler = (e: Event) => {
				onRecordingComplete((e as CustomEvent<RecordingCompleteDetail>).detail);
			};
			el.addEventListener("vv-recording-complete", handler);
			return () => el.removeEventListener("vv-recording-complete", handler);
		}, [onRecordingComplete]);

		useEffect(() => {
			if (layout !== undefined) elRef.current?.setLayout(layout);
		}, [layout]);

		useEffect(() => {
			if (toolConfig !== undefined) elRef.current?.setToolConfig(toolConfig);
		}, [toolConfig]);

		useEffect(() => {
			if (source) void elRef.current?.setSource(source);
		}, [source]);

		useEffect(() => {
			const el = elRef.current;
			if (!el) return;
			if (comparisonSource) void el.setComparisonSource(comparisonSource);
			else el.clearComparison();
		}, [comparisonSource]);

		// Built without JSX so no `volume-viewer` entry in JSX.IntrinsicElements
		// is needed — the element is a runtime custom element.
		return createElement("volume-viewer", {
			ref: elRef,
			class: className,
			style,
		});
	},
);
