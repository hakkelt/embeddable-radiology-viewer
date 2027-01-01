import "@kvaderjs/ui";
// Re-exported from the element that dispatches it, so all three wrappers
// describe one event contract rather than three copies of it.
import type {
	KvaderViewerElement,
	LayoutConfig,
	RecordingCompleteDetail,
	ToolbarOptions,
	ToolConfig,
	ViewerProps,
	VolumeSource,
} from "@kvaderjs/ui";
import { applyViewerProps } from "@kvaderjs/ui";
import {
	defineComponent,
	h,
	onBeforeUnmount,
	onMounted,
	type PropType,
	ref,
	watch,
} from "vue";

export type { RecordingCompleteDetail };

export type KvaderViewerProps = ViewerProps;

/**
 * Thin Vue adapter over `<kvader-viewer>`. Maps props to the element's
 * imperative methods and re-emits `kvader-recording-complete` as
 * `recording-complete`. The raw element is exposed on the `element` ref.
 *
 * Consumers that also template `<kvader-viewer>` directly must mark it a
 * custom element in their build (`compilerOptions.isCustomElement`); using
 * this component does not require that.
 */
export const KvaderViewer = defineComponent({
	name: "KvaderViewer",
	props: {
		source: {
			type: Object as PropType<VolumeSource | null>,
			default: null,
		},
		comparisonSource: {
			type: Object as PropType<VolumeSource | null>,
			default: null,
		},
		layout: {
			type: [String, Object] as PropType<LayoutConfig>,
			default: undefined,
		},
		toolConfig: {
			type: [String, Object] as PropType<ToolConfig | "default">,
			default: undefined,
		},
		toolbar: {
			type: Object as PropType<ToolbarOptions>,
			default: undefined,
		},
	},
	emits: {
		"recording-complete": (_detail: RecordingCompleteDetail) => true,
	},
	setup(props, { emit, expose }) {
		const el = ref<KvaderViewerElement | null>(null);

		const onRecord = (e: Event) => {
			emit(
				"recording-complete",
				(e as CustomEvent<RecordingCompleteDetail>).detail,
			);
		};

		onMounted(() => {
			const node = el.value;
			if (!node) return;
			node.addEventListener("kvader-recording-complete", onRecord);
			applyViewerProps(node, {
				layout: props.layout,
				toolConfig: props.toolConfig,
				toolbar: props.toolbar,
				source: props.source,
				comparisonSource: props.comparisonSource,
			});
		});

		onBeforeUnmount(() => {
			el.value?.removeEventListener("kvader-recording-complete", onRecord);
		});

		// One watcher per prop; the meaning of each lives in `applyViewerProps`.
		watch(
			() => props.layout,
			(layout) => {
				if (el.value) applyViewerProps(el.value, { layout });
			},
		);
		watch(
			() => props.toolConfig,
			(toolConfig) => {
				if (el.value) applyViewerProps(el.value, { toolConfig });
			},
		);
		watch(
			() => props.toolbar,
			(toolbar) => {
				if (el.value) applyViewerProps(el.value, { toolbar });
			},
		);
		watch(
			() => props.source,
			(source) => {
				if (el.value) applyViewerProps(el.value, { source });
			},
		);
		watch(
			() => props.comparisonSource,
			(comparisonSource) => {
				if (el.value) applyViewerProps(el.value, { comparisonSource });
			},
		);

		expose({ element: el });

		return () => h("kvader-viewer", { ref: el });
	},
});
