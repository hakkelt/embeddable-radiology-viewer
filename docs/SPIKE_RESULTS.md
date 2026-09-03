# Phase 0 — spike results

Six spikes, all answered. Sources in [`apps/playground/spikes/`](../apps/playground/spikes); raw output in
[`spike-results.json`](spike-results.json) and [`spike-anywidget-notebook.json`](spike-anywidget-notebook.json),
regenerated with:

```bash
pnpm --filter @volview/playground spikes
```

Every spike runs itself on load and publishes a verdict to `window.__SPIKE_RESULT__`; the runner
(`scripts/run-spikes.mjs`) boots a Vite dev server, opens each page in headless Chromium, and records the
verdict together with any console errors. The notebook half is driven separately by
`scripts/run-notebook-spike.mjs`, which starts a real JupyterLab out of the spike's own uv venv.

**Environment.** Windows Server 2022, Node 26.1, Chromium via Playwright, WebGL2 on
`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)` — a **software**
rasterizer. Every frame-rate number below is therefore a floor, not a laptop-GPU figure. Findings about
*what work is issued* (texture uploads, request order, memory) are hardware independent and are the ones
the plan leans on.

| Spike | Verdict | One-line answer |
|---|---|---|
| `shadow-dom` | ✅ pass | Cornerstone works unchanged inside an open shadow root, including trusted-mouse tool interaction. |
| `dual-3d` | ✅ pass | Two clipped `VOLUME_3D` viewports with a linked orbit work; orbiting costs zero texture upload. |
| `4d-timepoint` | ⚠️ partial | The 4D path exists but is named `dimensionGroupNumber`, and advancing it **does** re-upload the texture. It wins on memory, not on upload traffic. |
| `projection-cost` | ✅ pass | Phase costs 1.1 s on a 256³ complex volume. Phase 1 ships the worker. |
| `lazy-priority` | ✅ pass | The pool can be steered, with three conditions that shape `Prefetcher`. |
| `anywidget-bundle` | ✅ pass | Renders under anywidget in JupyterLab. `import.meta.url` is a `blob:` URL, which forbids sibling-asset and module-worker patterns. VS Code notebooks remain unverified. |

---

## 1. `shadow-dom` — ✅ keep the shadow root

Two viewports (`ORTHOGRAPHIC` + `VOLUME_3D`) created inside `host.attachShadow({ mode: 'open' })`, with
nothing in the light DOM.

| Check | Result |
|---|---|
| Canvas created inside the shadow root | yes |
| `getBoundingClientRect` matches the host box | yes |
| Viewport actually paints (element screenshot) | yes |
| `WindowLevelTool` responds to a drag | yes — VOI moved |
| `LengthTool` hit-testing and annotation state | yes — 1 annotation, readable via `annotation.state.getAnnotations(toolName, element)` |
| `TrackballRotateTool` on the 3D viewport | yes — camera position changed |
| Trusted, retargeted mouse drag (Playwright `page.mouse`) | yes — VOI 40–1522 → 50–1612 |
| Console errors | none |

The trusted-mouse check matters more than the synthetic one: synthetic events dispatched *at* the viewport
element skip retargeting entirely, so they would have passed even if real events could not reach the
element through the shadow boundary. They can.

**Consequence:** the UI layer keeps its shadow root and its CSS isolation. The light-DOM fallback is not
needed.

## 2. `dual-3d` — ✅ the split survives in 3D

Two `VOLUME_3D` viewports filling the same cell, separated by `clip-path: inset(...)`, both on 128×128×96
volumes; B mirrors A's camera on every `CAMERA_MODIFIED`.

| | |
|---|---|
| Median frame | 75.2 ms (13.3 fps) — **software rasterizer** |
| p90 frame | 83.9 ms |
| Camera link fired | 65 events for 60 camera writes; B's position tracked A's exactly |
| Texture uploads during setup | 192 × `texSubImage3D`, 12.6 MB (two volumes, once each) |
| **Texture uploads during 60 orbit frames** | **0 bytes** |

The upload count is the load-bearing number: orbiting and cross-viewport camera linking cost no GPU
traffic at all, so a real GPU's frame rate is bounded by rasterization of an already-resident texture.
13 fps under SwiftShader is a floor.

**Consequence:** the divider stays a per-cell clip over two co-located viewports, 3D included. The frame
rate must still be re-measured on a real GPU before phase 2 closes.

## 3. `4d-timepoint` — ⚠️ works, but not the way the plan says

Three separate findings, all of which change plan text.

**a. The API is `dimensionGroupNumber`, not `timePointIndex`.** In cornerstone 4.20 a 4D volume is a
`StreamingDynamicImageVolume` with a **1-based** `dimensionGroupNumber` and `numDimensionGroups`.
`numTimePoints` survives only as a deprecated alias.

**b. A 4D volume cannot be built locally.** There is no `createLocalVolume` equivalent: the class requires
per-slice `imageId`s plus a registered image loader, and the stock loader
(`cornerstoneStreamingDynamicImageVolumeLoader`) derives its groups by sniffing DICOM 4D tags. The spike
registers its own image loader and its own volume loader
([`src/lib/synthLoader.ts`](../apps/playground/src/lib/synthLoader.ts)) and hands the groups over
explicitly. **`InlineSource` will have to do the same**: expose itself as a cornerstone image loader over
synthetic `imageId`s rather than handing over a scalar array.

**c. Advancing the axis is not upload-free.** The setter calls `invalidateVolume()`, which marks every
slice dirty:

| At 128×128×96 (2.36 MB/frame), 8 groups, 24 steps | `dimensionGroupNumber` | per-frame `setVolumes()` |
|---|---|---|
| Median latency per step | 16.6 ms | 15.5 ms |
| Texture upload calls per step | 96 | 0 |
| Texture bytes per step | 6.3 MB | 0 |
| Cornerstone cache after setup | 25.2 MB | 50.3 MB |

Read that honestly: the 4D path re-uploads the whole volume on every step (twice over, in fact — 6.3 MB
for a 2.36 MB volume), while the swap path uploads nothing because all eight volumes stay resident in
texture memory. Both land inside one frame at this size even on a software rasterizer, so **the
difference is memory, not latency** — and memory is exactly the axis that matters: the swap path grows
linearly with the axis length and is untenable the moment an axis is unbounded, which is the whole premise
of the N-dimensional model.

**Consequence:** keep the single-4D-volume decision, for the memory reason rather than the upload reason.
Correct every mention of `timePointIndex` in the plan and spec. Budget one full texture re-upload per
frame step when deciding whether playback of large volumes precomputes or degrades (phase 3), and
re-measure on a real GPU. Fixing the redundant *second* upload per step is a possible upstream
contribution, not a phase 1 dependency.

## 4. `projection-cost` — ✅ ship the worker

Interleaved complex64, median of 3 runs, main thread vs a module worker with transferred buffers. The
worker's output was checked against the main-thread result on every size.

| Representation | 128³ main | 128³ worker (round trip) | 256³ main | 256³ worker (round trip) |
|---|---|---|---|---|
| `magnitude` | 12.8 ms | 23.5 ms | 71.4 ms | 186.8 ms |
| `real` | 6.4 ms | 19.0 ms | 25.0 ms | 158.4 ms |
| `imaginary` | 3.1 ms | 18.7 ms | 24.6 ms | 155.3 ms |
| `phase` | **140.8 ms** | 179.8 ms | **1099.8 ms** | 836.0 ms |
| `logMagnitude` | 73.7 ms | 109.7 ms | 454.5 ms | 555.3 ms |

`phase` (`Math.atan2` per voxel) is an order of magnitude worse than everything else and blows a 16.7 ms
frame budget even at 128³. Transfer overhead is 10 ms at 128³ and ~85 ms at 256³ — dominated by the
**copy** the caller must make when it keeps the samples, not by the transfer itself.

**Consequence:** phase 1 ships the worker path for `SignalTransform.project`, and caches results per
`(selection, repr)` as 1d already specifies. A synchronous fast path is still worth keeping for small
volumes, but the worker is the default, not the fallback. When the caller can give up ownership of the
samples, transfer rather than copy.

## 5. `lazy-priority` — ✅ steerable, with three conditions

**a. Priority totally orders requests only within one `RequestType`.** The pool keeps one queue per type
and drains them concurrently. With tier 1 on `Interaction` and tiers 2–3 on `Prefetch`, tier-3 slices
interleaved with the displayed slab. With **all tiers on a single request type**, priority held: the
displayed slab (9 slices, enqueued *last* and deliberately worst-first) completed before the first tier-2
slice.

**b. The pool starts draining on the first `addRequest`.** Two tier-3 requests were already in flight
before the tier-1 batch existed. Priority cannot overtake what has already been released, so the
`Prefetcher` must **enqueue the displayed slab first** rather than rely on priority to reorder it.

**c. `filterRequests` cancels the queue, not the flight.** Of 64 abandoned prefetches, 63 were dropped and
1 — the one already released to the loader — ran to completion, while all 9 tier-1 requests finished. A
genuinely in-flight request needs an `AbortSignal` inside the source, which is why `VolumeSource.getSlab`
takes one. A cancelled load also surfaces as an **unhandled promise rejection** unless the source settles
instead of rejecting: cornerstone stores the load promise in its cache without a `catch`.

**d. Cornerstone's own dynamic-volume load order is not usable as-is.** `volume.load()` on a 4-group
volume with the first group displayed issued groups in the order `[2, 3, 1, 0]` — the displayed group
last. Its `_getImageIdsToLoad` does order the current group first, but `loadImages` reverses the request
list before enqueuing at a single fixed priority.

**e. Swapping position along an extra axis reuses everything.** Moving `dimensionGroupNumber` from 1 to 3
on a fully-loaded volume issued **0** new requests and kept the same actor. No teardown, no refetch.

**Consequence:** `Prefetcher` (1d) keeps its shape but owns the ordering end to end — one request type,
tier 1 enqueued first, its own `AbortSignal` per request, aborted requests settled rather than rejected,
and cornerstone's native ordering bypassed rather than trusted.

## 6. `anywidget-bundle` — ✅ in JupyterLab, with a hard constraint

The same probe module was run in two hosts: a plain page on the Vite dev server, and a real JupyterLab
(anywidget 0.9, ipywidgets 8, uv venv) driven end to end — notebook executed, widget rendered, result read
back both from the DOM and through the kernel traitlet (`len(w.result) == 633`).

| Capability | Plain browser | JupyterLab + anywidget |
|---|---|---|
| `import.meta.url` | `http://…/envProbe.ts` | **`blob:http://localhost:8899/…`** |
| `new URL('./sibling.js', import.meta.url)` | resolves | **throws** |
| `new Worker(new URL(…), { type: 'module' })` | ok | **fails** |
| `new Worker(blobUrl)` | ok | ok |
| `WebAssembly.compile` | ok | ok |
| WebGL2 | ok | ok |
| Cornerstone init + volume render | ok | ok |
| Viewport actually painted (screenshot) | yes | **yes** |
| Console errors | none | none |

Screenshot: [`spike-anywidget-jupyterlab.png`](spike-anywidget-jupyterlab.png).

The `blob:` origin of the module is the whole finding. anywidget hands the ESM text to the browser as a
blob, so **anything resolved relative to `import.meta.url` is unreachable**. The spike's own build proves
the trap is live: `vite build --lib` emitted `probe.js` (1.95 MB) *plus a sibling*
`assets/computeWorker-*.js` (277 kB) for cornerstone's compute worker — a file anywidget has no way to
serve. Rendering worked because that worker is not on the render path, but a projection worker would be.

**Consequence for phase 5:** the notebook bundle must be genuinely single-file — workers inlined and
constructed from `Blob`/data URLs, no `new URL(…, import.meta.url)`, no code splitting, no separately
emitted assets. That constraint applies to the `SignalTransform` worker that spike 4 just made mandatory,
so the two results have to be satisfied together: **the worker must be inlinable.**

**Not verified: VS Code notebooks.** They render widgets in a webview with its own CSP, which is where
blob workers and WASM are most likely to be refused, and the host cannot be driven headlessly from this
machine. To check by hand: `code --install-extension ms-toolsai.jupyter`, open
`apps/playground/spikes/anywidget-bundle/notebook/probe.ipynb`, select the spike's `.venv` interpreter,
run all cells, and read the printed JSON. This stays an open risk in the spec until someone does that.

---

## What changes in the plan

1. Replace `timePointIndex` with `dimensionGroupNumber` (1-based) wherever it appears; note that
   `numTimePoints` is deprecated.
2. `InlineSource` (1b) must register a cornerstone image loader over synthetic per-slice `imageId`s — a
   scalar array alone cannot back a 4D volume.
3. `SignalTransform` (1c) ships a worker in phase 1, and that worker must be **inlinable** for phase 5.
4. `Prefetcher` (1d) owns ordering: one `RequestType`, displayed slab enqueued first, per-request
   `AbortSignal`, aborted requests settled not rejected, cornerstone's native order bypassed.
5. Phase 3 playback budgets one full texture re-upload per axis step.
6. Phase 5 requires a single-file bundle with inlined workers; VS Code notebook support stays unverified.
