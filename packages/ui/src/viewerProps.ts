import type { LayoutConfig, ToolConfig, VolumeSource } from "@kvaderjs/core";
import type {
	KvaderViewerElement,
	ToolbarOptions,
} from "./kvader-viewer-element.js";

/**
 * The declarative surface every framework wrapper exposes: the subset of the
 * element's imperative API that maps cleanly onto props/inputs. React, Vue and
 * Angular each describe these in their own idiom, but the mapping itself lives
 * here so the three wrappers cannot drift apart on what a prop *does*.
 */
export interface ViewerProps {
	/** The volume to render. A new value calls `setSource`. */
	source?: VolumeSource | null;
	/** Second volume for a divider split; an explicit `null` clears the split. */
	comparisonSource?: VolumeSource | null;
	layout?: LayoutConfig;
	toolConfig?: ToolConfig | "default";
	/** Colours, icons and placement of the controls; calls `configureToolbar`. */
	toolbar?: ToolbarOptions;
}

/**
 * Apply a set of viewer props to the element. An absent key is left alone, so
 * this serves both a full first-mount application and a single-prop update.
 * `comparisonSource: null` is the one meaningful null — it clears the split —
 * which is why presence, not truthiness, decides whether it is acted on.
 */
export function applyViewerProps(
	el: KvaderViewerElement,
	props: ViewerProps,
): void {
	if (props.layout !== undefined) el.setLayout(props.layout);
	if (props.toolConfig !== undefined) el.setToolConfig(props.toolConfig);
	if (props.toolbar) el.configureToolbar(props.toolbar);
	if (props.source) void el.setSource(props.source);
	if ("comparisonSource" in props) {
		if (props.comparisonSource)
			void el.setComparisonSource(props.comparisonSource);
		else el.clearComparison();
	}
}
