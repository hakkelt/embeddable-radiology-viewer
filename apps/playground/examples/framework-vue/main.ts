import * as cornerstone from "@cornerstonejs/core";
import type { VolumeSource } from "@volview/ui";
import { VolumeViewer } from "@volview/vue";
import { createApp, defineComponent, markRaw, ref } from "vue";
import { type FixtureName, fixtureSource } from "../../src/lib/volumes";

/** Sources are plain instances, never reactive state — Vue must not proxy them. */
const src = (name: FixtureName) => markRaw(fixtureSource(name));

/**
 * §15.3 — the Vue 3 wrapper in a real app. The raw `<volume-viewer>` is
 * templated directly (so `compilerOptions.isCustomElement` is exercised) and
 * the reactive `source` ref drives the adapter component beside it.
 */
window.__cornerstone = cornerstone;

let recordingCalls = 0;
const source = ref<VolumeSource | null>(src("ct"));

const Root = defineComponent({
	components: { VolumeViewer },
	setup() {
		return { source };
	},
	// A raw custom element in the template + the adapter component.
	template: `
    <div style="display:flex;width:100%;height:100%">
      <volume-viewer ref="raw" style="flex:1"></volume-viewer>
      <VolumeViewer :source="source" layout="single"
        style="flex:1" @recording-complete="onRec" />
    </div>
  `,
	methods: {
		onRec() {
			recordingCalls += 1;
		},
	},
	mounted() {
		// Apply a source to the raw element too, imperatively.
		const raw = this.$refs.raw as
			| (HTMLElement & { setSource(s: VolumeSource): Promise<void> })
			| undefined;
		if (raw && source.value) void raw.setSource(source.value);
	},
});

const app = createApp(Root);
app.config.compilerOptions.isCustomElement = (tag) => tag === "volume-viewer";
app.mount("#root");

window.__fw = {
	setSource: (name: string) => {
		source.value = src(name as FixtureName);
	},
	element: () =>
		(document.querySelectorAll("#root volume-viewer")[1] as HTMLElement) ??
		null,
	rawElement: () =>
		(document.querySelectorAll("#root volume-viewer")[0] as HTMLElement) ??
		null,
	engineCount: () => (cornerstone.getRenderingEngines?.() ?? []).length,
	get recordingCalls() {
		return recordingCalls;
	},
};
