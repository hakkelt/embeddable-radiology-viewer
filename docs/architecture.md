# Architecture

How the viewer is built today, and the constraints that are not obvious from the code. What it
is for, and what comes next, is in [design.md](design.md).

## Shape

```
VolumeSource ──> VolumeController ──> Block (≤ 4 cells) ──> cornerstone viewports
 inline/http/     cache, prefetch,      each cell: primary + comparison viewport,
 kernel           complex projection    clipped by a divider
                        ▲
        <kvader-viewer> (packages/ui): toolbar, links, playback, export, state
```

- **`packages/core`** is headless: cornerstone, state and timing, no chrome.
- **`packages/ui`** is the implementation users embed. React, Vue and Angular are thin wrappers over the
  element; what a prop *does* lives once, in `applyViewerProps`.
- **`VolumeSource`** is the only thing that knows where data comes from. Nothing above it may depend on the
  transport.
- **`packages/core/src/render`** is the only code that imports cornerstone, and a test keeps it that way. The
  rest speaks in viewport ids, volume ids and this package's own types.
- Cornerstone's `init()` is process-global; every viewer owns its own `Renderer`. Several viewers on one page
  is a supported case, and the normal one in a notebook.

## Data rules

- Three spatial axes, then any number of **named** extra axes. `time` (case-insensitive) is reserved and arms
  the player; if two axes claim it, the first wins.
- Buffer order is `x` fastest, then `y`, `z`, then the extra axes as declared. Complex samples are interleaved
  `[re, im]`. Python, Julia, the server and the browser all share this rule, and each has a stride test.
- The viewer displays, it does not derive: no sum, mean, RSS or MIP across an axis. Complex representation
  (magnitude, phase, …) is a per-sample display transform and is allowed.
- The complex projection exists in TypeScript, Python (twice: notebook and server) and Julia. Change all of
  them together.
- `slope` and `intercept` are applied when samples arrive, so everything above sees displayed values, and
  `valueRanges` is in those units. Complex samples are never rescaled.
- `direction` is row-major with the axis vectors as its columns, as in ITK. Cornerstone wants them one after
  the other, so `render/volumes.ts` transposes it. Patient coordinates are LPS.
- An unknown axis name or out-of-range index is an error, never a silent index 0.

## Cornerstone constraints

Measured on cornerstone 4.20; the browser suite checks the ones that affect behaviour on the current 5.x.

- A 4D volume is a `StreamingDynamicImageVolume` advanced by `dimensionGroupNumber`, which is **1-based**. It
  cannot be created from a local array: it needs per-slice `imageId`s and a registered image loader.
- Advancing it re-uploads the whole texture. It is used because it holds one volume in texture memory rather
  than one per position, not because it is faster.
- A locally created volume renders black until `volume.invalidate()` is called.
- Request priority only orders requests of the same `RequestType`, and the pool starts draining on the first
  `addRequest`. So the displayed slab must be enqueued first, on the same type as everything else.
- `filterRequests` cancels queued requests, not running ones; those need the source's `AbortSignal`. An aborted
  request must settle rather than reject, or it surfaces as an unhandled rejection.
- Cornerstone queues a dynamic volume's requests backwards, displayed group last; `render/volumes.ts` turns the
  list around. It also redraws only per 2% of all slices, and loads the middle slice of the series to guess a
  window unless a metadata provider supplies one; both are handled there too.
- Browsers keep about 16 WebGL contexts per page and drop the oldest beyond that. Cornerstone would open a pool
  of 7 per viewer and use one of them, so the pool size is set to 1.
- Setting a volume resets the camera, and a colormap outlives the volume it was set for. `Block` restores the
  first and sets the second every time.
- Orbiting a 3D viewport, or linking two, uploads no textures. The cost of a 3D split is rasterization alone.
- vtk.js reaches Node's `events` through `xmlbuilder2` without declaring it. `@kvaderjs/core` depends on the npm
  package of that name; without it a Vite app fails while loading, before anything is drawn.

- Measurements live in one store for the whole page, keyed by frame of reference. Each viewer therefore has a
  frame of its own, or they would show up in every viewer.
- Setting a window replaces the colours of a 3D preset, so `Renderer` leaves those viewports alone.
- The trackball tool resets the camera whenever its element changes size. `ToolBinding` turns that off.
- A viewport can be removed, or its old volume freed, while a new volume is being put on it. Code that runs after
  an `await` must check that it is still the latest.

## Notebook constraints

- anywidget serves the module from a `blob:` URL, so nothing relative to `import.meta.url` resolves. The widget
  bundle must be one file with its workers inlined; the build fails if a second file is emitted.
- Notebooks carry the bundle or load it from npm, so `vite.widget.config.ts` keeps it small: it restores
  tree-shaking for cornerstone, replaces unreachable dependencies with stubs that throw, and gzips the result
  behind a small loader. Before stubbing something else, draw with every tool: freehand and spline use the
  polygon-clipping library, which looks like segmentation-only code.
- Projection runs in a worker for large volumes (phase takes about 1.1 s on a 256³ complex volume on the main
  thread), so that worker must stay inlinable.
- A notebook often loses its widgets: VS Code never saves them, JupyterLab only on request, and then shows
  "model not found" rather than another format of the same output. So a Python viewer with inlined samples is
  plain HTML (`_page.py`) and offers no widget. Each output also has a PNG, for GitHub and untrusted notebooks.
- That HTML takes the bundle from `@kvaderjs/ui` on npm and checks its hash, unless `store_code()` put it into the
  notebook. So `@kvaderjs/ui` contains `dist/widget.js`, and a release fails if it differs from the Python package's.
  A checkout of an unreleased version needs `store_code()`.
- That HTML keeps the state in the browser's `localStorage`, under the id of the output. With `keep="notebook"` a
  widget without a view also sends it to the kernel, which writes it into an output next to the viewer.
- Python and Julia fill the same template, `viewer.html`. Where the page can ask the kernel without a widget, its `@LINK@`
  is a function that does: `with_js_link` in Pluto, a pair of observables in Bonito. Jupyter has no such way, so there
  samples from the kernel need anywidget, for Julia too.
- The Julia extension of VS Code has a kernel of its own, without IJulia: it sends outputs and nothing else. Viewers with
  inlined samples work there, as they are HTML.
- The Julia package takes the bundle from a clone's build, or else from the npm package, which is its artifact. It is read
  while precompiling: an installed or trimmed program looks for no file.
- nbconvert's HTML normally loads its widget manager from CDNs. `scripts/export_notebook.py` vendors those
  files so the export opens with no network.

## Known gaps

- The Angular wrapper is private: it ships JIT output only and has no browser test.
- The wrappers import the element at module load, so they are not safe to server-render.
- VS Code is checked by hand, and has no automated test.
