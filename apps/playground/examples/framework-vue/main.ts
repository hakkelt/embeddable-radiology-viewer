import * as cornerstone from "@cornerstonejs/core";
import type { VolumeSource } from "@kvaderjs/ui";
import { KvaderViewer } from "@kvaderjs/vue";
import { createApp, defineComponent, markRaw, ref } from "vue";
import { type FixtureName, fixtureSource } from "../../src/lib/volumes";

/** Sources are plain instances, never reactive state — Vue must not proxy them. */
const src = (name: FixtureName) => markRaw(fixtureSource(name));

/**
 * The Vue 3 wrapper in a real app. The raw `<kvader-viewer>` is
 * templated directly (so `compilerOptions.isCustomElement` is exercised) and
 * the reactive `source` ref drives the adapter component beside it.
 */
window.__cornerstone = cornerstone;

let recordingCalls = 0;
const source = ref<VolumeSource | null>(src("ct"));

const Root = defineComponent({
	components: { KvaderViewer },
	setup() {
		return { source };
	},
	// A raw custom element in the template + the adapter component.
	template: `
    <div style="display:flex;width:100%;height:100%">
      <kvader-viewer ref="raw" style="flex:1"></kvader-viewer>
      <KvaderViewer :source="source" layout="single"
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
app.config.compilerOptions.isCustomElement = (tag) => tag === "kvader-viewer";
app.mount("#root");

window.__fw = {
	setSource: (name: string) => {
		source.value = src(name as FixtureName);
	},
	element: () =>
		(document.querySelectorAll("#root kvader-viewer")[1] as HTMLElement) ??
		null,
	rawElement: () =>
		(document.querySelectorAll("#root kvader-viewer")[0] as HTMLElement) ??
		null,
	engineCount: () => (cornerstone.getRenderingEngines?.() ?? []).length,
	get recordingCalls() {
		return recordingCalls;
	},
};
