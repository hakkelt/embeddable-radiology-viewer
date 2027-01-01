import "@kvaderjs/ui";
// Re-exported from the element that dispatches it, so all three wrappers
// describe one event contract rather than three copies of it.
import type { RecordingCompleteDetail, ViewerProps } from "@kvaderjs/ui";
import { applyViewerProps, type KvaderViewerElement } from "@kvaderjs/ui";
import {
	type CSSProperties,
	createElement,
	forwardRef,
	useEffect,
	useImperativeHandle,
	useRef,
} from "react";

export type { RecordingCompleteDetail };

export interface KvaderViewerProps extends ViewerProps {
	/** Fires when an APNG/WebM export finishes (`kvader-recording-complete`). */
	onRecordingComplete?: (detail: RecordingCompleteDetail) => void;
	className?: string;
	style?: CSSProperties;
}

/** Imperative escape hatch: the raw custom element. */
export interface KvaderViewerHandle {
	readonly element: KvaderViewerElement | null;
}

/**
 * Thin React adapter over `<kvader-viewer>`. The element is the
 * implementation; this only maps props to its imperative methods and one
 * event to a callback. Everything else is reachable through the ref.
 */
export const KvaderViewer = forwardRef<KvaderViewerHandle, KvaderViewerProps>(
	function KvaderViewer(props, ref) {
		const {
			source,
			comparisonSource,
			layout,
			toolConfig,
			toolbar,
			onRecordingComplete,
			className,
			style,
		} = props;
		const elRef = useRef<KvaderViewerElement | null>(null);

		useImperativeHandle(
			ref,
			() => ({
				get element() {
					return elRef.current;
				},
			}),
			[],
		);

		// Keep the DOM listener stable across renders; read the latest callback
		// through a ref so an inline `onRecordingComplete` prop does not churn it.
		const onRecordingCompleteRef = useRef(onRecordingComplete);
		onRecordingCompleteRef.current = onRecordingComplete;

		useEffect(() => {
			const el = elRef.current;
			if (!el) return;
			const handler = (e: Event) => {
				onRecordingCompleteRef.current?.(
					(e as CustomEvent<RecordingCompleteDetail>).detail,
				);
			};
			el.addEventListener("kvader-recording-complete", handler);
			return () => el.removeEventListener("kvader-recording-complete", handler);
		}, []);

		// One effect per prop so React only re-applies what actually changed;
		// what each one *means* is `applyViewerProps`, shared with the other
		// wrappers.
		useEffect(() => {
			const el = elRef.current;
			if (el) applyViewerProps(el, { layout });
		}, [layout]);

		useEffect(() => {
			const el = elRef.current;
			if (el) applyViewerProps(el, { toolConfig });
		}, [toolConfig]);

		useEffect(() => {
			const el = elRef.current;
			if (el) applyViewerProps(el, { toolbar });
		}, [toolbar]);

		useEffect(() => {
			const el = elRef.current;
			if (el) applyViewerProps(el, { source });
		}, [source]);

		useEffect(() => {
			const el = elRef.current;
			if (el)
				applyViewerProps(el, { comparisonSource: comparisonSource ?? null });
		}, [comparisonSource]);

		// Built without JSX so no `kvader-viewer` entry in JSX.IntrinsicElements
		// is needed — the element is a runtime custom element.
		return createElement("kvader-viewer", {
			ref: elRef,
			class: className,
			style,
		});
	},
);
