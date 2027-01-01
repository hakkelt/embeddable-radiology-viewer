# In a web page

```bash
npm install @kvaderjs/ui @kvaderjs/core
```

```html
<kvader-viewer layout="mpr" style="display: block; height: 480px"></kvader-viewer>
```

```ts
import { inlineSourceFromTyped } from "@kvaderjs/core";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import "@kvaderjs/ui"; // defines <kvader-viewer>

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

The viewer needs WebGL 2, and Chrome or Edge 123, Firefox 128, Safari 17.5 or later.

## Where the data comes from

| Source | Use it when |
|---|---|
| `inlineSourceFromTyped(meta, samples)` | The samples are already in the page |
| `new HttpSource(url, id, { deliversComplex })` | A [server](./server) delivers slices as they are needed |
| Your own `VolumeSource` | Anything else: implement `getMeta()` and `getSlab()` |

## Element

Attributes: `layout`, and those of the [controls](#controls). Everything else is a method:

| Method | Does |
|---|---|
| `setSource(source)` | Shows a volume |
| `setComparisonSource(source)`, `clearComparison()` | Splits every viewport between two volumes |
| `setLayout("single" \| "mpr" \| "mpr+3d")`, `setLayouts([...])` | Sets the layout, or limits the choice |
| `configureToolbar({ theme, icons, shape, … })` | Changes how the [controls](#controls) look, and which ones there are |
| `setPrimaryTool(id)`, `setToolConfig(config)` | Chooses what the mouse does |
| `getAnnotations()`, `setAnnotations([...])`, `clearAnnotations()` | Reads and writes the measurements of this viewer, with their values |
| `getState()`, `applyState(state)`, `undo()`, `redo()` | Saves and restores the view and the measurements, but not zoom, pan, rotation or slices. Keeping the state between visits is up to your page |
| `resetView()`, `saveImage()` | |

| Event | When |
|---|---|
| `kvader-state-change` | The view changed; `detail` is the state `applyState` takes |
| `kvader-recording-complete` | An APNG or WebM export finished; `detail` has the `blob` |

The [examples](https://hakkelt.github.io/kvader/playground/) show each of these running.

## Controls

The mouse wheel moves through the slices of a view. So do the two buttons in its corner, the arrow
keys (for the view last clicked), and dragging with the Scroll tool.
Time has a slider below the images, and every other dimension a number field in the bar. All numbers on screen count from 1; the API counts from 0.

Click a measurement to select it, or draw one, and press Delete to remove it. The Measure menu does the same.
A measurement belongs to its viewer, and shows on both sides of a comparison.

The left mouse button uses the tool chosen in the bar, the middle one pans and the right one zooms.
In the 3D view the left button always rotates, and with Shift it pans.
The "More" menu changes that, and the browser remembers it.

Two compared volumes share window and position, whichever side you change. To set them apart,
unlock "Same window changes" or "Move together", change one side, and lock it again: the difference then stays.

In the 3D menu, a preset brings its own opacity curve. Drag its points, click to add one, and double-click one to remove it.

`configureToolbar` takes any of these. One that you leave out stays as it is.

| Option | Attribute | Values, the default first |
|---|---|---|
| `theme` | `toolbar-theme` | `"auto"` (light or dark with the page's `color-scheme`), `"light"`, `"graphite"`, `"teal"`, `"stone"`, or your own colours |
| `icons` | `toolbar-icons` | `"lucide"`, `"tabler"`, `"phosphor"`, or your own icons |
| `shape` | `toolbar-shape` | `"rounded"`, `"square"`, `"round"` |
| `position` | `toolbar-position` | `"top"`, `"left"`, `"floating"` (over the images) |
| `autoHide` | `toolbar-auto-hide` | `false`; `true` fades a floating bar until the pointer enters it |
| `imageText` | `toolbar-image-text` | `true`; `false` hides the window values, slice numbers and orientation letters |
| `groups` | | A list of the groups to keep: `layout`, `manipulation`, `measure`, `signal`, `dimensions`, `playback`, `compare`, `3d`, `output`, `bindings`, `extra` |
| `extra` | | Buttons of your own: `[{ id, label, key, onClick }]` |

Your own colours can be any CSS colours, including `var(--…)` from your page. Missing ones come
from `base`:

```ts
viewer.configureToolbar({
  theme: {
    base: "graphite",
    bar: "#241433", // the bar, and the strip with the time slider
    panel: "#38204e", // menus
    line: "#55356f", // borders, and the button under the pointer
    text: "#ffffff",
    textDim: "#c9b3dd",
    accent: "#ff7ac6", // the active tool, sliders and the focus outline
    onAccent: "#2a0a1e", // text and icons on top of the accent
  },
});
```

Your own icons are one SVG path each. Missing ones come from Lucide:

```ts
viewer.configureToolbar({
  icons: {
    viewBox: "0 0 24 24",
    filled: false, // true fills the paths, false draws them as lines
    paths: { pan: "M12 2v20M2 12h20", zoom: "…" },
  },
});
```

The names are `layout`, `wwwc`, `pan`, `zoom`, `scroll`, `length`, `angle`, `rect-roi`, `ellipse-roi`, `probe`, `delete`, `reset`, `play`, `pause`, `image`, `export`, `cube`, `link`, `unlink`, `more`, `down`, `compare`, `check`, `axes`.

## React

<!--@include: ../packages/react/README.md{3,}-->

## Vue

<!--@include: ../packages/vue/README.md{3,}-->
