import "@volview/ui";
import type {
	LayoutConfig,
	ToolConfig,
	VolumeSource,
} from "@volview/ui";
import type { VolumeViewerElement } from "@volview/ui";
import {
	defineComponent,
	h,
	onBeforeUnmount,
	onMounted,
	type PropType,
	ref,
	watch,
} from "vue";

export interface RecordingCompleteDetail {
	blob: Blob;
	format: "apng" | "webm";
}

export interface VolumeViewerProps {
	source?: VolumeSource | null;
	comparisonSource?: VolumeSource | null;
	layout?: LayoutConfig;
	toolConfig?: ToolConfig | "default";
}

/**
 * Thin Vue adapter over `<volume-viewer>`. Maps props to the element's
 * imperative methods and re-emits `vv-recording-complete` as
 * `recording-complete`. The raw element is exposed on the `element` ref.
 *
 * Consumers that also template `<volume-viewer>` directly must mark it a
 * custom element in their build (`compilerOptions.isCustomElement`); using
 * this component does not require that.
 */
export const VolumeViewer = defineComponent({
	name: "VolumeViewer",
	props: {
		source: {
			type: Object as PropType<VolumeSource | null>,
			default: null,
		},
		comparisonSource: {
			type: Object as PropType<VolumeSource | null>,
			default: null,
		},
		layout: { type: [String, Object] as PropType<LayoutConfig>, default: undefined },
		toolConfig: {
			type: [String, Object] as PropType<ToolConfig | "default">,
			default: undefined,
		},
	},
	emits: {
		"recording-complete": (_detail: RecordingCompleteDetail) => true,
	},
	setup(props, { emit, expose }) {
		const el = ref<VolumeViewerElement | null>(null);

		const onRecord = (e: Event) => {
			emit(
				"recording-complete",
				(e as CustomEvent<RecordingCompleteDetail>).detail,
			);
		};

		onMounted(() => {
			const node = el.value;
			if (!node) return;
			node.addEventListener("vv-recording-complete", onRecord);
			if (props.layout !== undefined) node.setLayout(props.layout);
			if (props.toolConfig !== undefined) node.setToolConfig(props.toolConfig);
			if (props.source) void node.setSource(props.source);
			if (props.comparisonSource)
				void node.setComparisonSource(props.comparisonSource);
		});

		onBeforeUnmount(() => {
			el.value?.removeEventListener("vv-recording-complete", onRecord);
		});

		watch(
			() => props.layout,
			(v) => {
				if (v !== undefined) el.value?.setLayout(v);
			},
		);
		watch(
			() => props.toolConfig,
			(v) => {
				if (v !== undefined) el.value?.setToolConfig(v);
			},
		);
		watch(
			() => props.source,
			(v) => {
				if (v) void el.value?.setSource(v);
			},
		);
		watch(
			() => props.comparisonSource,
			(v) => {
				if (v) void el.value?.setComparisonSource(v);
				else el.value?.clearComparison();
			},
		);

		expose({ element: el });

		return () => h("volume-viewer", { ref: el });
	},
});
