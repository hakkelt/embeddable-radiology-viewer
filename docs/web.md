# In a web page

::: warning Not published yet
The npm packages are not released. Until then, build them from the
[repository](https://github.com/hakkelt/kvader).
:::

```bash
npm install @kvader/ui @kvader/core
```

```html
<kvader-viewer layout="mpr" style="display: block; height: 480px"></kvader-viewer>
```

```ts
import { inlineSourceFromTyped } from "@kvader/core";
import type { KvaderViewerElement } from "@kvader/ui";
import "@kvader/ui"; // defines <kvader-viewer>

const viewer = document.querySelector("kvader-viewer") as KvaderViewerElement;
await viewer.setSource(
	inlineSourceFromTyped(
		{
			dims: [128, 128, 64],
			spacing: [1, 1, 2],
			extra: [{ name: "time", size: 20 }],
			dtype: "float32",
			valueRanges: { magnitude: { lower: 0, upper: 1 } },
		},
		samples, // Float32Array: x fastest, then y, z, then the extra axes in order
	),
);
```

The element needs a height. Controls appear only when the data calls for them: the axis above is called `time`,
so this volume gets a player.

With Vite, set `worker: { format: "es" }`.

## Where the data comes from

| Source | Use it when |
|---|---|
| `inlineSourceFromTyped(meta, samples)` | The samples are already in the page |
| `new HttpSource(url, id, { deliversComplex })` | A [server](./server) delivers slices as they are needed |
| Your own `VolumeSource` | Anything else: implement `getMeta()` and `getSlab()` |

## Element

Attributes: `layout`, `toolbar-position`, `toolbar-auto-hide`. Everything else is a method:

| Method | Does |
|---|---|
| `setSource(source)` | Shows a volume |
| `setComparisonSource(source)`, `clearComparison()` | Splits every viewport between two volumes |
| `setLayout("single" \| "mpr" \| "mpr+3d")`, `setLayouts([...])` | Sets the layout, or limits the choice |
| `configureToolbar({ position, autoHide, groups, extra })` | Moves, trims or extends the toolbar |
| `setPrimaryTool(id)`, `setToolConfig(config)` | Chooses what the mouse does |
| `getAnnotations()`, `setAnnotations([...])`, `clearAnnotations()` | Reads and writes measurements. Nothing is stored for you |
| `getState()`, `applyState(state)`, `undo()`, `redo()` | Saves and restores the view |
| `resetView()`, `saveImage()` | |

| Event | When |
|---|---|
| `kvader-state-change` | The view changed; `detail` is the state `applyState` takes |
| `kvader-recording-complete` | An APNG or WebM export finished; `detail` has the `blob` |

The [examples](https://hakkelt.github.io/kvader/playground/) show each of these running.

## React

<!--@include: ../packages/react/README.md{3,}-->

## Vue

<!--@include: ../packages/vue/README.md{3,}-->
