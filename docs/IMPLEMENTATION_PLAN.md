# Implementation plan — embeddable volume viewer

## Context

`D:\viewer` holds two incomplete attempts at the same product. `dataClient2` + `dataServer` prove the
feature set (per-viewport comparison divider, dual time sliders with locked offset, three-state VOI/camera
sync with stored diff, divider sweep with animated-PNG export, complex/coil projection server-side) but the
code is unsalvageable: cornerstone 0.39 / tools 0.60, Quasar widgets, global Pinia stores that permit only
one viewer per page. `image-view` has the right dependencies (cornerstone3D 4.20), the right packaging
shape (Vite library build, four framework entry points, vitest + playwright) but is missing the toolbar
entirely, splits the whole container instead of each viewport, creates one volume per time frame (forcing a
GPU re-upload per frame), and has no notion of channels or complex samples.

The architecture is settled in the spec artifact
(https://claude.ai/code/artifact/ac877c6c-4878-4fb8-be73-349af79743c8). This plan turns that spec into
ordered, executable work.

**Outcome:** one package that renders a plain 3D CT with zero configuration, scales up to N-dimensional
complex series with arbitrary named axes (`echo`, `channel`, `b-value`, …) loaded lazily, embeds in Angular
apps and Jupyter notebooks, and survives static export of a notebook to a single HTML file with the images
still interactive.

### Step 0a — persist the documents  ✅ done 2026-09-03

Both documents lived outside the project (`~/.claude/plans/`, a session scratchpad, an artifact URL) and
were lost on a session clear. They now live in `volumetric-viewer/docs/`, under version control:

- `docs/IMPLEMENTATION_PLAN.md` — this file.
- `docs/SPEC.html` — the spec, with the artifact URL recorded in a comment at the top.

### Step 0b — revise the spec artifact  ✅ done 2026-09-03

Applied and republished as draft 2 at the same URL. `docs/SPEC.html` is the working copy and the one to
edit; the artifact is the shareable rendering of it, republished from that file.

The spec previously described a fixed 5D `(x, y, z, t, c)` model, offered root-sum-of-squares
combination, and said nothing about lazy loading. What was changed:

- **05 Data model** — `(x, y, z)` fixed plus a list of named `ExtraDim`s; `time` reserved; `Selection` is
  one index per axis; complex remains a dtype.
- **06 Volume source** — `Selection`-shaped `getSlab`, with `priority` and `signal`.
- **07 Backend** — namespaced `sel.<axis>` parameters; no combination parameters.
- **10 Toolbar** — the generated Dimensions group replaces the fixed channel selector.
- **13 Size policy** — cache and budget keyed by axis position, not by `(t, c)`.
- **New section on lazy loading** — the `Prefetcher` tiers, promoted to a first-class requirement.
- **Scope / 17 Decisions** — record that no reduction, combination or projection *across* an axis is
  offered: the package displays data, it does not derive it. Drop root-sum-of-squares from the ledger.
- **Risks** — risk 4 shrinks (per-sample display transform only, no cross-axis arithmetic); add a lazy
  loading risk covering steerability of cornerstone's request pool.

### Step 0c — create the repository  ✅ done 2026-09-03

`D:/viewer/volumetric-viewer` created and `git init` run inside it, with the layout given under *Structural changes*
below. `D:/viewer` itself stays untracked — it is a working area holding the prototypes, not a project.

---

## Decisions this plan assumes

Carried from the spec; restated because they shape every step below.

| | |
|---|---|
| Base repo | `image-view`. Port behaviour from `dataClient2`, take no code. |
| Data model | `(x, y, z)` fixed, plus an arbitrary list of **named** extra dimensions. `time` is the one reserved name (arms the player); all others get toolbar selectors. Complex is a dtype, not an axis. |
| Loading | Lazy by default. Displayed volume first, then the rest. Never assume the hypervolume is resident. |
| No derivation | The viewer displays; it does not compute. No reduction or combination across any axis. Complex *representation* (magnitude, phase, …) is a per-sample display transform and stays. |
| Tooling | pnpm workspaces; Vitest with a browser-mode project replacing jsdom for cornerstone code; Biome; Changesets. |
| Projection | Client-side by default (export keeps every view); server-side when a source offers it. |
| Divider | Inside each viewport, position shared across the block. 3D included. |
| Block | One per viewer, at most four cells, one toolbar. |
| Frameworks | Web component canonical; Angular hand-written; React/Vue generated. |
| Annotations | Session-only. |
| Backend | Fresh. No `dataServer` compatibility. |

---

## Tooling

Current state: npm 11 / Node 26 with `package-lock.json`, plus a stray `bunfig.toml` (`peer = false`) that
nothing uses — bun is not installed. Vitest 3 with jsdom for unit, Playwright for e2e. No linter (`lint` is
`tsc --noEmit`).

**Package manager — pnpm.** The move to seven workspace packages is what decides this. pnpm's workspaces
are the most mature of the three, and its non-flat `node_modules` catches phantom dependencies at install
time rather than in a consumer's build — which matters specifically here, because this package declares
`react`, `vue` and `@angular/core` as *optional peers* and must never accidentally import one. `catalog:`
keeps the cornerstone and TypeScript versions pinned once across all packages. Bun is the faster installer
but is the wrong bet for this repo: cornerstone3D and vtk.js ship WASM, web workers and codec assets whose
resolution under bun's linker is exactly the kind of thing that costs a day, and Angular's toolchain is
npm/pnpm-shaped. Delete `bunfig.toml` either way — a config for an absent tool is a trap.

**Test framework — keep Vitest, but fix the environment.** Vitest is the right choice and needs no
replacement; the problem is jsdom. jsdom has no WebGL and no real canvas, so *nothing* that touches
cornerstone — `Block`, `ToolBinding`, viewport creation, VOI — is testable under the current config. Split
into Vitest **projects**:

| Project | Environment | Covers |
|---|---|---|
| `unit` | node | `SignalTransform`, `Prefetcher`, `VolumeCache`, `LinkManager`, `StateCodec` — pure logic, no DOM. Fast, runs on every save. |
| `browser` | Vitest browser mode, Playwright provider, headless Chromium | anything touching cornerstone or the shadow DOM. Real WebGL. |
| `e2e` | Playwright | full-page flows, visual snapshots. |

Browser mode and e2e share one Playwright install, so this adds a config, not a toolchain. jsdom is then
deleted rather than worked around.

**Also worth adopting, cheap:**

- **Biome** for lint + format in one binary — the repo has neither today, and a formatter is worth more
  across seven packages than across one.
- **Changesets** for versioning and changelogs, since the framework wrappers must version together with
  core.
- **uv** + hatchling for `packages/notebook-py` — it is what the anywidget templates use, and it makes the
  notebook test job a one-liner.
- **`publint`** + **`@arethetypeswrong/cli`** in CI. A library with five entry points and optional peers
  breaks in consumers' bundlers in ways no local test catches.

**Deliberately not adopting:** Nx or Turborepo. Seven packages with a linear dependency graph do not need a
task orchestrator; pnpm's `--filter` and `--recursive` cover it, and the build-cache complexity is not
repaid at this size.

---

## Structural changes before feature work

Three things in the current repo block the target architecture and must be fixed first, in phase 1.

**1. Rendering engine is a module singleton.** [src/core/init.ts:38](../../image-view/src/core/init.ts#L38) holds
`let renderingEngine: RenderingEngine | null` and `new RenderingEngine('imageViewRenderingEngine')` — a
fixed id. Two viewers on one page collide, which is exactly the `dataClient2` defect being escaped. Change
to: cornerstone `init()` stays process-global and idempotent (correct as-is, keep the `LoadingState` guard
and `registerAllTools`), but each `Viewer` constructs its own `RenderingEngine` with a generated id and
destroys it on teardown. `destroyEngine()` becomes per-instance.

**2. The code moves into its own repository.** `D:/viewer` stays an untracked working area holding the two
prototypes; the new work lives in `D:/viewer/volumetric-viewer`, the git repository and pnpm workspace
root. Layout created in step 0c:

```
volumetric-viewer/
  package.json            workspace root, private
  pnpm-workspace.yaml     members + catalog: pinning cornerstone and TypeScript once
  .gitignore
  README.md
  docs/                   SPEC.html, IMPLEMENTATION_PLAN.md
  packages/
    core/                 @volview/core     headless — cornerstone, state, timing, no chrome
    ui/                   @volview/ui       <volume-viewer> element, toolbar, sliders (Lit)
    angular/              @volview/angular  hand-written wrapper
    react/                @volview/react    generated from custom-elements-manifest
    vue/                  @volview/vue      generated
    notebook-py/          volview (PyPI)    anywidget, uv + hatchling
    notebook-jl/          VolView.jl        IJulia binding, phase 7
    server/                                 reference backend, FastAPI
  apps/
    playground/           examples
      spikes/             the phase 0 spikes
  fixtures/               generated test volumes, regenerated not committed
```

`notebook-py`, `notebook-jl` and `server` sit outside `pnpm-workspace.yaml` — they have their own
toolchains and nothing in the JavaScript graph depends on them.

The prototypes are **not** moved into the repository. `image-view` is a source to copy from, one directory
up and outside version control, so nothing about its structure constrains the new one. Its `src/core/*`
seeds `packages/core/src/`; `src/web-components`, `src/react`, `src/vue`, `src/angular` seed their packages
but are largely rewritten (see phase 4). Copy file by file as each module is ported, rather than importing
the tree wholesale and deleting.

`fixtures/` is generated, not committed: reference volumes for `SignalTransform`, the stride assertion, the
zero-config case, and the twelve-axis toolbar overflow case. A `generate.py` beside them is the committed
artifact.

**3. Dynamic volumes are one-volume-per-frame, and eagerly loaded.**
[src/core/DataLoader.ts](../../image-view/src/core/DataLoader.ts) `loadDynamicVolumes` loops
`for (const frame of data.frames) { await loadVolume(frame) }`, and `ImageViewer` swaps them with
`setVolumes()`. That both re-uploads to the GPU every frame *and* materializes every frame before the first
paint — untenable once the extra axes are unbounded. Replace with: a single 4D volume advanced by
`volume.dimensionGroupNumber` along the `time` axis (the `dataClient2` approach, where it was still
called `timePointIndex`, in
[dataClient2/src/components/viewports/SingleViewport.vue](../../dataClient2/src/components/viewports/SingleViewport.vue)),
and lazy per-position loading driven by the `Prefetcher` (1d) for every axis.

The `4d-timepoint` spike settled the details: the property is `volume.dimensionGroupNumber` (1-based) on a
`StreamingDynamicImageVolume`, the volume must be backed by per-slice `imageId`s served by a registered
image loader, and advancing the axis re-uploads the whole texture rather than none of it. The decision
stands anyway, because the per-frame path holds N volumes in texture memory where this one holds one
(25 MB vs 50 MB for eight 128×128×96 frames, and linear from there).

---

## Phase 0 — spikes (blocking)  ✅ done 2026-09-03

Six throwaway spikes in `apps/playground/spikes/`, all run and answered. Full write-up in
[docs/SPIKE_RESULTS.md](SPIKE_RESULTS.md); raw output in `docs/spike-results.json` and
`docs/spike-anywidget-notebook.json`, regenerated with `pnpm --filter @volview/playground spikes`.

Measured on a **software rasterizer** (SwiftShader), so frame rates are floors. The findings the plan
leans on — texture upload counts, request order, memory — are hardware independent.

| Spike | Verdict | Answer |
|---|---|---|
| `shadow-dom` | ✅ | Works unchanged in an open shadow root, including trusted-mouse tool interaction. The shadow root stays. |
| `dual-3d` | ✅ | Clipped split and linked orbit work; orbiting issues **zero** texture upload. 13 fps for two 128×128×96 volumes in software. |
| `4d-timepoint` | ⚠️ | The 4D path is `dimensionGroupNumber` (1-based), needs per-slice `imageId`s and a registered loader, and **does** re-upload the texture per step. It wins on memory (1× vs N×), not on upload traffic. |
| `projection-cost` | ✅ | Phase costs 1.10 s on 256³ complex and 141 ms on 128³ — over a frame either way. Phase 1 ships the worker. |
| `lazy-priority` | ✅ | The pool is steerable within one `RequestType`; the displayed slab must be enqueued first; `filterRequests` cancels the queue but not the flight; an axis swap on a loaded volume issues zero requests. |
| `anywidget-bundle` | ✅ | Renders under anywidget in JupyterLab. `import.meta.url` is a `blob:` URL, so sibling assets and URL-based module workers are unavailable. VS Code notebooks **unverified**. |

Six consequences, applied to the phases below:

1. `timePointIndex` → `dimensionGroupNumber` (1-based); `numTimePoints` is deprecated.
2. `InlineSource` must register a cornerstone image loader over synthetic per-slice `imageId`s — a scalar
   array alone cannot back a 4D volume.
3. `SignalTransform` ships a worker in phase 1, and that worker must be **inlinable** for phase 5.
4. `Prefetcher` owns ordering end to end rather than trusting cornerstone's.
5. Phase 3 playback budgets one full texture re-upload per axis step.
6. Phase 5 needs a genuinely single-file bundle; VS Code notebook support is an open risk.

The one remaining open question from phase 0 is the frame rate of `dual-3d` on real hardware, which
cannot be answered on this machine and does not block phase 1.

---

## Phase 1 — single volume (the bulk of the work)  ✅ done 2026-09-03

Goal: `<volume-viewer>` renders a static real 3D volume from an inline source, with the toolbar, tools, VOI
and camera working — and renders an N-dimensional complex volume (say `echo` × `channel` × `time`) with a
player, generated axis selectors and the representation menu, from the same code path.

Built as `@volview/core` + `@volview/ui`, fresh files under `volumetric-viewer` (behaviour ported from
`image-view`/the phase-0 spikes, no code copied — see the standing constraint at the top of this repo's
work: `image-view` is read-only). Sections 1a–1g below are all implemented; the playground showcase
pages `apps/playground/examples/{basics,signal-ndim,layouts}/` exercise the zero-config, N-dim
complex, and layout / two-viewers-on-one-page paths respectively.

Verified: 23 core unit tests + 5 ui unit tests pass; both packages and the playground typecheck and build
clean; all three examples render and behave correctly driven live in a browser. A follow-up review found
and fixed three real bugs after the initial build: a representation switch on a dynamic (N-dim) volume was
resetting the displayed frame to group 0 instead of resuming the current selection; the abandoned
representation's `StreamingDynamicImageVolume` was never decached, so repeated Signal toggling leaked one
full streaming volume per representation ever viewed; and `VolumeCache`/`Prefetcher`/`ProjectionWorkerPool`
(1d, 1c) were built and unit-tested but never wired into `VolumeController` — projection ran synchronously
on the main thread regardless of volume size and no slab caching or neighbour prefetch happened. All three
are fixed (see git history); the Playback transport's play/pause button remains unwired to a driver, which
is correctly phase 3's job (1f built the button and the event, not the clock — see Phase 3 below).

### 1a. Data model — `packages/core/src/model/`

Replace [src/core/types.ts](../../image-view/src/core/types.ts). Its `VolumeMetadata`, `Point3`, `VOIRange`,
`ViewportType`, `LayoutRow` and the tool-name unions carry over near-verbatim; `TypedArrayVolumeData`,
`Base64VolumeData`, `DynamicVolumeData` and `Base64Encoding` are replaced by `VolumeMeta` + `VolumeSource`.

Only the three spatial axes are fixed. Everything beyond them is an ordered list of **named extra
dimensions** of arbitrary length — `time`, `channel`, `echo`, `b-value`, `inversion`, `repetition`,
whatever the acquisition produced. The core never enumerates a closed set of them.

```ts
interface ExtraDim {
  name: string                  // 'time' | 'channel' | 'echo' | ...  free text
  size: number
  labels?: string[]             // optional per-index display labels, e.g. TE in ms
  unit?: string                 // for the toolbar readout
}

interface VolumeMeta {
  dims: [number, number, number]        // x y z, voxels — always exactly three
  spacing: [number, number, number]     // millimetres
  origin?: [number, number, number]     // LPS
  direction?: number[]                  // 9-element cosine matrix, row-major

  extra: ExtraDim[]                     // [] for a plain 3D volume; order = index order

  dtype: 'uint8' | 'int16' | 'uint16' | 'float32' | 'complex64' | 'complex128'
  slope?: number
  intercept?: number
  valueRanges: Partial<Record<Representation, [number, number]>>
}

type Representation = 'magnitude' | 'real' | 'imaginary' | 'phase' | 'logMagnitude'

/** One index per extra dimension. Exactly one 3D volume is displayed at a time. */
type Selection = Record<string, number>   // keyed by ExtraDim.name
```

**Name semantics.** `time` is the one reserved name, matched case-insensitively: an axis so named arms the
player (transport controls, fps, loop, the `time` animation track, the dual time sliders under comparison).
Every other named axis gets a plain index selector in the toolbar — a number input plus stepper, labelled
with `name` and, where present, `labels[i]` and `unit` (`Echo 2 · TE 30 ms`).

**No reduction.** The viewer displays data; it does not derive it. There is no root-sum-of-squares, no sum,
no mean, no maximum-intensity projection across an axis. A coil-combined image is something the caller
computes and passes in as its own volume. Every axis selection is one index, so what is on screen is always
a slice of what was handed over — which is also what keeps the exported file honest.
If a dataset has two axes that both want a player, the first `time`-named one wins and the rest are
selectors — document it, do not silently pick.

**Degenerate case is the common case.** `extra: []` means no sliders, no selectors, no armed tracks, no
player. A plain CT is the empty-array case and needs no configuration. Guard with a unit test that
snapshots the rendered control set for `extra: []` and asserts it is empty.

**Complex is orthogonal to the axes.** It is a dtype, not a dimension — real and imaginary are interleaved
in the sample, never a fifth axis. `valueRanges` is keyed by representation deliberately: phase is fixed
`(-π, π]`, magnitude is not, and a reset-window after a representation switch that reads the wrong range
lands on a blank image.

Layout order in the buffer is `x` fastest, then `y`, `z`, then `extra` in declared order — one documented
rule, asserted in a fixture test, because a silent stride mistake produces a plausible-looking wrong image.

### 1b. `VolumeSource` — `packages/core/src/source/`

```ts
interface VolumeSource {
  readonly kind: 'inline' | 'kernel' | 'http'
  readonly deliversComplex: boolean
  getMeta(): Promise<VolumeMeta>

  /** One 3D volume, or one slab of it, at a point in the extra-dimension space. */
  getSlab(req: {
    sel: Selection              // one entry per extra dim; [] volumes pass {}
    z?: number | [number, number]
    repr?: Representation       // ignored when deliversComplex
    level?: number              // resolution pyramid, phase 6
    priority?: number           // lower = sooner; see loading order below
    signal?: AbortSignal        // cancel a prefetch the user scrolled away from
  }): Promise<ArrayBufferView>
}
```

`Selection` replaces the old `t`/`c` scalars, so a source never needs to know which axes exist — it reads
them from its own `VolumeMeta`.

Phase 1 implements `InlineSource` only (typed array or base64 blob already in the page). Keep the existing
base64 + `DecompressionStream('gzip')` decode path from `DataLoader.ts` — it works and is the reason static
export is possible.

Per the `4d-timepoint` spike, `InlineSource` cannot simply hand cornerstone a scalar array once an axis is
present: a dynamic volume is built from per-slice `imageId`s resolved by a **registered image loader**. So
the source registers a loader under its own scheme and serves slices out of the resident buffer. The
spike's [`synthLoader.ts`](../apps/playground/src/lib/synthLoader.ts) is the working shape of that —
including the custom volume loader needed to supply axis groups without DICOM 4D tags. `KernelSource` lands in phase 5, `HttpSource` in phase 6; write both stubs now so the
interface is exercised by more than one implementation.

`deliversComplex` is the bandwidth negotiation: a source that says `true` ships complex samples (2× the
payload, free representation switching, survives export); a source that says `false` accepts `repr` and
returns the projection.

### 1c. `SignalTransform` — `packages/core/src/signal/`

New module; this work was server-side in `dataServer`
([dataServer/model/io.py](../../dataServer/model/io.py) reads `np.dtype('>c8')` and projects per request).

- `project(samples, repr): Float32Array` — magnitude, real, imaginary, phase, logMagnitude. That is the
  whole module: a per-sample display transform of one 3D volume. No cross-axis arithmetic.
- Quantization for transport: quantize re and im **with a shared scale**; do not quantize magnitude and
  phase independently — the reconstruction error is then anisotropic in the complex plane.
- Phase gets a cyclic colormap by default, or the ±π wrap reads as a false anatomical edge.
Runs in a worker: `projection-cost` measured 1.10 s for phase and 0.45 s for log-magnitude on a 256³
complex volume, and 141 ms for phase at 128³ — over a frame at every size tested. The worker must be
**inlinable** (constructed from a blob, no `new URL(…, import.meta.url)`), because `anywidget-bundle`
found that a notebook host serves the module from a `blob:` URL where sibling assets are unreachable.
Keep a synchronous path for small volumes, and transfer rather than copy the samples whenever the caller
can give up ownership — the copy, not the transfer, dominates the round trip (~85 ms at 256³).
Results are cached (1d).

### 1d. `VolumeCache` and lazy loading — `packages/core/src/cache/`

LRU keyed by `(volumeId, selectionKey, repr, level)` where `selectionKey` is the canonical serialization of
the `Selection` (axis names sorted, so the key is stable). Under an explicit byte budget. Cornerstone's own
cache is global and eager — set `cache.setMaxCacheSize` and hold derived projections in our own map, not
cornerstone's. An 8-channel complex volume is 16× the real `uint16` case; both the samples and each derived
projection count against the budget.

**Lazy loading is a core requirement, not an optimization.** With arbitrary extra dimensions the full
hypervolume is routinely larger than memory, so nothing may assume it is resident. Cornerstone3D already
provides the machinery — a streaming volume loader over per-slice `imageId`s, plus `imageLoadPoolManager`
with per-request priority — and the viewer drives it rather than reimplementing it.

`Prefetcher` — `packages/core/src/cache/Prefetcher.ts` — owns the order:

1. **The displayed volume first**, and within it the currently visible slab before the rest of the volume.
   The viewer is interactive as soon as this lands; nothing else is requested until it does.
2. **Neighbours along the active axis** — the axis the user is currently scrubbing, ±1 outward. For a
   `time` axis under playback this is the next few frames in playback direction; for an `echo` selector it
   is the adjacent echoes.
3. **Everything else**, lowest priority, in declared axis order.

Requests carry an `AbortSignal`. When the selection changes, in-flight prefetches from tier 2/3 for the
abandoned position are cancelled — otherwise a fast scrub queues hundreds of requests the user has already
passed. Tier 1 is never cancelled.

Four rules come straight out of the `lazy-priority` spike, and the implementation is wrong without them:

- **One `RequestType` for all tiers.** The pool keeps a queue per type and drains them concurrently, so
  priority totally orders only requests that share a type. Split the tiers across types and tier 3 runs
  beside tier 1.
- **Enqueue tier 1 first.** The pool starts draining on the first `addRequest`; priority cannot overtake
  what has already been released.
- **`filterRequests` cancels the queue, not the flight.** It dropped 63 of 64 queued prefetches; the one
  already released ran to completion. Real cancellation is the source's own `AbortSignal` — and an
  aborted request must *settle*, not reject, or it surfaces as an unhandled rejection from cornerstone's
  cache.
- **Do not trust cornerstone's own order.** `volume.load()` on a dynamic volume issued groups
  `[2, 3, 1, 0]` with group 0 displayed: `loadImages` reverses the list and enqueues everything at one
  fixed priority.

Swapping position along an axis on an already-loaded volume issued zero requests and kept the same actor,
so tier promotion after a scrub costs nothing when the data is resident.

Playback interacts with this: starting the player over a `time` axis that is not fully resident must
either buffer first or degrade visibly (drop to the frames it has, show a loading state). Deciding which
is a phase 3 call, but the hook belongs here.

Verification: a test source with a deliberate per-request delay, asserting the request *order* — displayed
slab before rest of volume, before neighbours, before the tail — and asserting that a scrub cancels the
right subset.

### 1e. `Block` — `packages/core/src/block/`

Descends from [src/core/ViewportManager.ts](../../image-view/src/core/ViewportManager.ts). Keep `resolvePreset`,
`mapViewportType`, `mapOrientation` — they are correct. Changes:

- Hard ceiling of four cells; drop `2x2`/`2x1`/`1x3` presets that imply arbitrary grids, keep
  `single | mpr | mpr+3d` plus an explicit cell list.
- One row for now; the layout property is the extension point for more later.
- Each cell owns *two* cornerstone viewports from the start (primary + comparison), the second created
  lazily but with ids allocated up front, so enabling comparison in phase 2 is not a re-layout.

### 1f. Toolbar — `packages/ui/src/toolbar/`

Nothing to port; neither prototype has a horizontal floating toolbar. One per block, floating over the
images, groups: **Tools** (window/level, pan, zoom, scroll, length) · **Layout** · **Signal**
(representation — hidden when the volume is real) · **Dimensions** · **Playback** ·
**Compare** · **Export**.

The **Dimensions** group is generated from `meta.extra`, one control per axis, in declared order:

- an axis named `time` renders no selector — it arms the **Playback** group instead (transport, fps, loop,
  frame readout);
- every other axis renders a compact number input with steppers, labelled `name` and showing
  `labels[i]`/`unit` when present (`Echo 2 · TE 30 ms`) — index selection only, no reduce menu;
- `extra: []` renders the whole group as nothing — no empty container, no disabled controls.

Because the axis list is data, the toolbar must lay out for an unknown count: a 6-echo × 32-coil ×
time dataset shows two selectors and a player, and a 12-axis synthetic dataset must overflow gracefully
(scroll or collapse into a "Dimensions…" popover above ~4 axes) rather than push the tool buttons off
screen. Test with a fixture that has 12 extra dimensions.

The lock/clear-diff affordances copy the *behaviour* of
[dataClient2 ViewportToolbox.vue](../../dataClient2/src/components/viewports/ViewportToolbox.vue).

### 1g. `ToolBinding` — from [src/core/ToolManager.ts](../../image-view/src/core/ToolManager.ts)

Largely reusable. Keep the tool registration in `init.ts` and the tool-group construction; port the mouse
bindings from [dataClient2 toolGroups.ts](../../dataClient2/src/components/viewports/toolGroups.ts) —
WindowLevel = primary, Pan = auxiliary, Zoom = secondary, StackScroll = wheel. Annotations stay
session-only: readable and writable through the API, never serialized by `StateCodec`.

Set `setInterpolationType(NEAREST)` on the actor as `SingleViewport.vue` does — for quantitative images,
interpolation invents voxel values.

---

## Phase 2 — comparison  ✅ done 2026-09-03

Built as `@volview/core/link` + `ComparisonCell` + a toolbar **Compare** group, wired through
`<volume-viewer>`'s new `setComparisonSource` / `clearComparison`. The `apps/playground/examples/compare`
showcase page exercises it: static (camera + VOI linked), dual-time (offset policy), and a shared
`echo` axis with the link cycled linked → offset → free live.

Verified: 17 new core unit tests (`link/linkMath.test.ts`, `model/links.test.ts`,
`block/comparisonCell.test.ts`) on top of the phase-1 suites, all green; both packages and the
playground typecheck and build clean; both examples driven live in a browser — divider drag issues
zero cornerstone resizes (clip-path only), the primary/comparison cameras stay aligned under
`linked`, VOI policy cycles through all three states, and stepping the primary `echo` selector moves
the comparison side under `linked`, holds the captured gap under `offset`, and decouples under `free`.

A `/code-review` pass followed the initial build; six findings were fixed in the same phase (see git
history): a new primary was re-opening a split the user had closed (added a `compareEnabled` intent
flag); racing `setComparisonSource` calls leaked a controller (added a `comparisonGen` token);
toggling the split re-decoded and re-uploaded the comparison volume unnecessarily (reuse the
controller when the source is unchanged); `LinkManager` cross-writes had no no-op guard, risking a
float-drift chase (added `camerasClose`/`voiClose` epsilon guards); a divider-handle drag re-rendered
the whole toolbar per frame (`dividerPosition` is now an imperative accessor, not a reactive
property); and the link policy was mirrored across three objects (`element.links` is now the single
canonical store, dead `LinkManager.policies` getter removed).

Notes:
- `LinkManager` covers camera + VOI live sync; axis + representation linking is volume-level and
  lives in the element (one `VolumeController` per side). Right-click on an `offset` camera/VOI link
  button clears its stored diff.
- The divider position is owned by the `Block` and mirrored onto every cell; `Block.onDividerChange`
  reports drags back so the toolbar slider tracks.
- Comparison viewports join the primary's tool group, so one WindowLevel/Pan/Zoom/Scroll set drives
  both sides.
- This phase also ran `biome check --write` across the repo — tab/quote normalization only, no logic
  change — since phase 1 had left the tree unformatted.

- `ComparisonCell`: two cornerstone viewports, clipped by CSS, one divider. Replaces
  [src/core/ComparisonSlider.ts](../../image-view/src/core/ComparisonSlider.ts), which splits the whole container.
  The model to follow is
  [dataClient2 ComparingSingleViewport.vue](../../dataClient2/src/components/viewports/ComparingSingleViewport.vue)
  (`q-splitter` with `[5, 95]` limits), reimplemented without Quasar.
- Divider position lives on the block, shared across all cells — as `ViewportRow.vue`'s
  `setShownPart`/`getShownPart` does.
- `LinkManager` replaces [src/core/SyncManager.ts](../../image-view/src/core/SyncManager.ts) (currently two-state).
  Three states per property, plus stored diff:

```ts
type LinkPolicy = 'linked' | 'offset' | 'free'
interface Links {
  camera: LinkPolicy
  voi:    LinkPolicy
  repr:   'linked' | 'free'
  axes:   Record<string, LinkPolicy>   // one entry per extra dim, by name
}
clearDiff(property: 'camera' | 'voi' | { axis: string }): void
```

Axis links are per-name, generated the same way the toolbar controls are — a `time` axis defaults to
`offset` (that is the `timeDiff` behaviour: two series held at a constant phase apart), every other axis
defaults to `linked`. Two compared volumes may not share an axis list; an axis present in one and absent
in the other is `free` and cannot be linked, which the UI shows rather than hiding.

`offset` is what makes "same window, different level" and "same phase of two series" work: the difference
captured at lock time is preserved. `repr` is two-state — unlocking it is what puts magnitude beside phase
in one split viewport.

---

## Phase 3 — motion  ✅ done 2026-09-03

Built so far, as `@volview/core/motion` (`packages/core/src/motion/`) plus toolbar +
`<volume-viewer>` wiring:

- **`tracks.ts`** — the `MotionTrack` interface (a discrete, seekable sweep: `length` frames,
  `seek(i)`) and builders `axisTrack` / `splitTrack` / `orbitTrack` / `sliceTrack`. `AnimationTrack`
  is the `{ kind }` union from the spec. `axisTrack` implements `upcoming(frame, count)` for the
  Prefetcher hand-off; the geometry tracks do not need it.
- **`AnimationDriver.ts`** — the one clock. A single scheduled loop (injectable `DriverClock`, so
  the recorder and the tests are deterministic) drives whatever track is loaded; `wrap` / `pingpong`
  / `once` loop modes; `fps` and `prefetch`-depth configurable live. `onFrame` / `onStop`. The
  recorder never touches it — it walks the track by index.
- **`apng.ts`** — a dependency-free animated-PNG encoder (the plan named `upng-js`; not used —
  DEFLATE is `CompressionStream('deflate')`, everything else is a short chunk stream, and zero
  external assets keeps phase 5's single-file bundle honest). Full-frame RGBA, no inter-frame diff.
- **`Recorder.ts`** — `FrameComposer` (composites cornerstone canvases + clip rects onto one
  offscreen canvas — never `html2canvas`), `recordApng` (buffers, encodes) and `recordWebm`
  (streams via `MediaRecorder`). `settle()` races rAF against a 50 ms timeout so a throttled or
  notebook-hosted tab cannot hang an export.
- **Toolbar** — the Playback group gained an fps input and a loop selector; a new **Export** group
  (track select · APNG/WebM · Record-with-progress) appears whenever there is a `time` axis or an
  active comparison split. Events: `vv-playback-toggle` (now handled), `vv-fps-change`,
  `vv-loop-change`, `vv-record`.
- **`<volume-viewer>`** — owns an `AnimationDriver`; ▶ arms an `axisTrack` over the `time` axis and
  drives the primary selection (comparison side follows through the existing `syncComparisonSelection`).
  `runRecording` builds the track, sizes a `FrameComposer` to the stage × dpr, composites every
  cell (primary + divider-clipped comparison), encodes, and downloads the blob; emits
  `vv-recording-complete`. Playback pauses on teardown and on a new source.

- **Playback ↔ Prefetcher** — `axisTrack` takes a `prefetch(indices)` closure; the element passes
  one that maps each look-ahead `time` index to a selection and calls
  `VolumeController.prefetchSelections`, which flattens to a group and enqueues a tier-2 slab fetch
  (deduped via `Prefetcher.hasPending`, skips the current group). The driver hands the track the
  next `prefetch`-depth positions in sweep direction on every `emit()`. Degrade-visibly, not
  buffer-first: `VolumeController.isSelectionResident` drives a `buffering` flag on the toolbar (a
  ⏳ in the Playback group) while a shown frame's slices are still loading; playback never blocks.
- **Dual time sliders** — when a comparison split has a `time` axis on both series, the Compare
  group shows a second range (`aria-label="Comparison time"`) plus a live `Δt` readout. The
  existing `time` axis link button (🔗/↔/⊘) is the lock: `↔` holds the frame gap (a manual nudge
  of the second slider re-captures the offset), `⊘` frees the two. Event
  `vv-comparison-selection-change` → `onComparisonSelectionChange`.
- **`sliceTrack` / `orbitTrack` wired** — the Export track menu is now built from
  `availableTrackKinds()` (`motionCapabilities` set by the element from the layout: `orbit` when a
  3D cell exists, `slice` when a 2D cell has >1 slice). `Block` gained `beginOrbit` /`orbitTo`
  (Rodrigues rotation about the view-up axis — zero texture upload per the `dual-3d` spike) /
  `endOrbit` (restores the captured pose) and `getSliceCount` / `setSliceIndex`. `runRecording`
  brackets an orbit export with `beginOrbit` / `endOrbit`.

One playground page, `apps/playground/examples/motion-3d/`, with the four scenarios behind
`?scene=playback|sweep|dual-time|orbit`: time series (play/pause, fps/loop, APNG export), comparison
split (divider-sweep APNG), two time series (the t₂ slider), and mpr+3d (orbit APNG).

Verified: 26 new core unit tests + the existing suites green (core 61/61, ui 5/5); core + ui +
playground typecheck and build clean. **Real-browser E2E** — `apps/playground/playwright.config.ts`
+ `tests/e2e/phase3.spec.ts` (its own Vite server on :5199, `pnpm --filter @volview/playground
test:e2e`), 5/5 in Chromium: play advances `selection.time` and pause halts it; APNG export
downloads `volview-axis-*.png` and restores the selection; divider-sweep export restores the
divider; the t₂ slider moves only the comparison series; orbit export downloads
`volview-orbit-*.png` and restores the 3D camera to < 1e-6.

Deviations from the original plan: dependency-free APNG encoder instead of `upng-js` (DEFLATE is
`CompressionStream`); `stepPercent`/`limitPercent`/`delay` live on the track builders rather than
one flat driver config; `loop` gained an `once` mode.

### Original plan

- `AnimationDriver`: **one** clock; tracks are `split`, `slice`, `orbit`, plus **any extra axis by name**
  (`{ kind: 'axis', name: 'time' }`, `{ kind: 'axis', name: 'echo' }`). Sweeping a non-time axis costs
  nothing extra once the axis list is data. Config
  `{ track, fps, stepPercent, limitPercent, loop: 'wrap' | 'pingpong' }`. One clock, not one per track, or
  the recorder cannot produce deterministic frames.
- The player UI is only offered for a `time` axis, but the *animation track* is offered for any axis — a
  swept echo dimension exported as an APNG is a legitimate figure.
- Playback must cooperate with the `Prefetcher`: the driver asks for the next N positions along its track
  at tier-2 priority before it needs them, and stalls or degrades visibly when they have not arrived
  (decision deferred here from 1d).
- `Recorder`: composes the cornerstone canvases directly into an offscreen canvas. **Do not use
  `html2canvas`** (what `SingleViewport.vue` does) — it re-rasterizes the DOM and drops WebGL content.
  APNG via `upng-js`, WebM via `MediaRecorder`.
- Divider sweep with APNG export is the specific `dataClient2` feature to reach parity with: `delay` ms,
  `stepSize` %, `limit` %.
- Time playback uses `volume.dimensionGroupNumber` (1-based) per the phase 0 result — cornerstone 4.20's
  name for what `dataClient2` called `timePointIndex`. Budget one **full texture re-upload per step**:
  advancing the axis calls `invalidateVolume()`, which marks every slice dirty (6.3 MB per step for a
  2.36 MB volume at 128×128×96). That is what decides whether large-volume playback precomputes or
  degrades. Dual time sliders with a `timeDiff` + locked toggle, from
  [dataClient2 FrameSelector.vue](../../dataClient2/src/components/viewports/FrameSelector.vue).

---

## Phase 4 — frameworks  ✅ done 2026-09-03

Built as three new workspace packages — `@volview/react`, `@volview/vue`, `@volview/angular` — each a thin
adapter over `<volume-viewer>`. The element is the implementation; every adapter only maps a small prop set
(`source`, `comparisonSource`, `layout`, `toolConfig`) to the element's imperative methods and re-surfaces
`vv-recording-complete`, plus an escape hatch to the raw element (`ref`/`expose({element})`/`get element()`).
~50 / ~90 / ~100 lines respectively.

- **`@volview/ui`** now also emits **`custom-elements.json`** (`@custom-elements-manifest/analyzer`,
  `npm run analyze` in the package, config in `custom-elements-manifest.config.mjs`, committed, listed in
  `files` + `customElements`). The analyzer picked up both `<volume-viewer>` (5 methods,
  `vv-recording-complete`) and `<volume-toolbar>` (its 11 events) with no hand annotation. `ui/src/index.ts`
  re-exports the core types the adapters' prop signatures need (`LayoutConfig`, `ToolConfig`, `VolumeSource`,
  …) so an adapter depends only on `@volview/ui`.
- **`@volview/react`** — `forwardRef` component, `useEffect` per prop calling the element method, one effect
  wiring `vv-recording-complete` → `onRecordingComplete`. Built with `createElement("volume-viewer", …)` so
  no `JSX.IntrinsicElements` augmentation is imposed on consumers. `react`/`react-dom` are peers.
- **`@volview/vue`** — `defineComponent` with a render function (`h("volume-viewer", { ref })`), `watch` per
  prop, `emit("recording-complete", …)`, `expose({ element })`. `vue` is a peer. Consumers who *also*
  template `<volume-viewer>` directly still need `compilerOptions.isCustomElement`; using this component does
  not.
- **`@volview/angular`** — hand-written standalone component `volview-viewer`, `CUSTOM_ELEMENTS_SCHEMA`,
  `@Input`/`@Output`, `NgZone.runOutsideAngular` around every element call and `zone.run` around the output
  emit. Uses `inject(NgZone)` (no constructor-param metadata, so plain-`tsc` + esbuild is enough). Replaces
  `image-view`'s `src/angular/image-viewer.component.ts`, which wrapped the class.

Each package builds the same way as core/ui — `tsc --emitDeclarationOnly` + `vite build --lib`, framework
deps + `@volview/*` + cornerstone/lit all external.

Verified: all five packages typecheck and `pnpm -r --filter './packages/*' build` clean; core 61/61 and
ui 5/5 unit suites still green; playground typechecks and builds. `custom-elements.json` regenerates and
lists the right tag/method/event surface.

A `/code-review` pass followed the initial build; three findings were fixed in the same phase (see git
history): the Angular component host `<volview-viewer>` had no `:host` display rule, so it stayed
`display: inline` and a consumer height on the host was ignored (added `styles: [":host { display: block }"]`
and dropped the now-redundant inline size style on the inner element, which the element's own `:host`
already sets); a React mount effect called `customElements.whenDefined` but discarded the promise — a no-op
with a comment claiming an ordering guarantee it did not make (removed; the element is registered
synchronously by the `import "@volview/ui"` side-effect); and the React `vv-recording-complete` listener was
keyed on `[onRecordingComplete]`, so an inline callback prop re-subscribed the DOM listener on every parent
render (now a stable listener reading the latest callback through a ref).

Deviations from the original plan:
- **All adapters hand-written**, React/Vue included. `@lit-labs/gen-wrapper-react`/`-vue` assume a
  reactive-attribute element; `<volume-viewer>`'s API is imperative methods, so the generators would emit
  near-empty wrappers. Hand glue is ~50 lines and maps the real API.
- **No `src/react` / `src/vue` to delete** — the repo was created fresh in phase 0, those trees never
  existed here.
- **Angular ships plain-`tsc` JIT output**, not ng-packagr partial-compilation. A consumer on Angular's AOT
  compiler would need the component recompiled; packaging it through ng-packagr is deferred (not needed for
  the notebook/playground targets).
- Adapter unit tests deferred — React/Vue/Angular test envs want jsdom/happy-dom, which this repo bans in
  favour of browser-mode Vitest; standing up browser-mode for three more packages was not worth it for
  ~50-line glue covered by typecheck + build. A real-browser adapter example belongs in the playground.

### Original plan

1. Generate `custom-elements.json` with `@custom-elements-manifest/analyzer`.
2. React and Vue wrappers generated by `@lit-labs/gen-wrapper-react` / `-vue` (~30 and ~10 lines).
3. Angular hand-written (~80 lines) since it is the committed target — replaces
   [src/angular/image-viewer.component.ts](../../image-view/src/angular/image-viewer.component.ts), which wraps
   the class rather than the element. `CUSTOM_ELEMENTS_SCHEMA`, `ngZone.runOutsideAngular` around the
   render loop.
4. Existing React/Vue sources under `src/react`, `src/vue` are deleted, not migrated.

---

## Phase 5 — Python notebooks  ✅ done 2026-09-03

Built as `@volview/core/state` (`StateCodec`) + a real `KernelSource` + a single-file `@volview/ui` widget
bundle + `packages/notebook-py` (the `volview` PyPI package).

- **`StateCodec`** — `packages/core/src/state/StateCodec.ts`. `ViewerState` (layout, selection,
  representation, voi, divider, links, comparisonSelection, playback) ↔ JSON, plus `encodeStateToParam`/
  `decodeStateFromParam` (URL-safe base64) for deep links. `migrate()` validates and fills defaults;
  camera pose is deliberately excluded (not stable across cornerstone versions). 9 unit tests.
- **`KernelSource`** — now implemented over a host-agnostic `KernelComm` interface (`request(payload,
  {signal})` → `{ data, buffers }`); core never imports anywidget. Lazy per-slab, honours `z`/`level`,
  omits `repr` when it ships complex. A failed `getMeta` is **not** cached — the next call retries rather
  than replaying the rejection. 7 unit tests.
- **`<volume-viewer>` state API** — `getState()` / `applyState()` / a `vv-state-change` event fired after
  every state-affecting interaction. `getState().voi` is the **live** window/level read from the primary
  viewport (`Block.getPrimaryVoi`), and `applyState` restores it via `Block.setPrimaryVoi` (no GPU
  re-upload); it falls back to the representation's default range only before the viewport exists.
  `vv-state-change` is `requestAnimationFrame`-coalesced so a slider drag emits once per frame, not once
  per pointermove. The widget bridges the event to a `_state` traitlet and back, deduping its own writes
  (`change:_state` fires synchronously on a local `set`) and debouncing the `save_changes` sync ~80 ms.
- **Single-file bundle** — `packages/ui/vite.widget.config.ts` → `packages/notebook-py/src/volview/static/
  widget.js` (one file, ~2.3 MB / 523 kB gzip). `inlineDynamicImports`, `assetsInlineLimit: Infinity`, and
  an `assertSingleFile` plugin that fails the build if rollup emits a second file. The stray
  `assets/computeWorker-*.js` the spike predicted **did** appear — an `inlineComputeWorker` plugin swaps
  cornerstone's `new URL(…, import.meta.url)` worker for a `?worker&inline` blob. Verified: zero
  `import.meta.url` in the output, only `new Worker(<blobURL>)`.
- **`packages/notebook-py`** — hatchling + a `hatch_build.py` hook that runs `pnpm --filter @volview/ui
  build:widget` (skippable with `VOLVIEW_SKIP_JS_BUILD=1`). `_encode.py` maps a NumPy array to
  `VolumeMeta` + a gzip/base64 inline payload, F-order (`x` fastest … extra last) matching
  `model/group.ts`, complex interleaved `[re, im]`. Embed policy `auto`/`True`/`False`/`preview` with the
  measured-size warning; `auto` skips the transpose-copy + gzip for a volume whose decoded size exceeds
  `EMBED_AUTO_RAW_CEILING` (256 MB) and goes straight to kernel-only. `_widget.py` is the
  `anywidget.AnyWidget` with the `view(...)` entry point and an `on_msg` slab server for kernel mode.
  16 pytest tests (encode stride/complex/embed, widget config, kernel-mode round trip, **static export**).
- **Static export** — `tests/test_static_export.py`: nbclient executes a notebook, nbconvert → standalone
  HTML, Playwright opens it over `file://` with no kernel and asserts `<volume-viewer>` mounts from the
  embedded state and cornerstone initialises a renderer. Passes in ~9 s.
- **Playground** — `apps/playground/examples/transports` renders the inline path and the kernel path
  (fake in-page `KernelComm`) as `<volume-viewer>`s on one page; both paint, the kernel side lazily
  fetches per-z slabs. `apps/playground/examples/state-history` round-trips `StateCodec` on every
  interaction and restores a `#state=` deep link. Driven
  live in a browser.

Verified: core 77/77 unit tests, ui typecheck + all five package builds clean, playground typecheck +
build clean, notebook-py 16/16 pytest green. A `/code-review` pass (medium) followed the initial build;
seven findings were fixed in the same phase (see git history): `getState().voi` recorded the metadata
default instead of the live window/level and `applyState` never restored it; the widget's `_state` write
echoed synchronously into a full `applyState`; `vv-state-change` + the `save_changes` sync fired once per
pointermove during a slider drag; `KernelSource.getMeta` cached a transient rejection forever;
`encode(embed="auto")` copied and gzipped a multi-GB array before deciding it was too big to inline; the
comm bridge read `DataView.buffer` ignoring `byteOffset`/`byteLength`; and `_widget.py` carried a dead
`_RESERVED_TIME` constant.

**Open risks carried forward:**
- **anywidget/ipywidgets manager is still CDN-loaded.** The `widget.js` bundle is genuinely single-file,
  but `nbconvert`'s HTML embeds the widget *manager* from jsdelivr and anywidget's own runtime falls back
  to `cdn.jsdelivr.net`. A fully air-gapped export would need those vendored — not done here.
- **VS Code notebooks** remain unverified (unchanged from the spec).

### Original plan

- `packages/notebook-py`, anywidget, rides the ipywidgets comm protocol (raw Jupyter comms would need a
  frontend extension; ipywidgets is already installed everywhere).
- **The bundle must be a single file.** `anywidget-bundle` confirmed the viewer renders in JupyterLab, and
  also that `import.meta.url` is a `blob:` URL there: `new URL('./x', import.meta.url)` throws and module
  workers created from a URL fail. Blob workers, WASM and WebGL2 all work. So: workers inlined and built
  from blobs, no code splitting, no separately emitted assets. A stock `vite build --lib` of the viewer
  emits a sibling chunk for cornerstone's compute worker, which anywidget cannot serve — check for that
  in CI, do not assume it.
- **VS Code notebooks are unverified**; they render widgets in a webview with its own CSP. The recipe for
  checking by hand is in [docs/SPIKE_RESULTS.md](SPIKE_RESULTS.md).
- `KernelSource` implements `VolumeSource` over that comm.
- API:

```python
# plain 3D — no dims argument, nothing extra rendered
view(ct, spacing=(1, 1, 1), layout="mpr+3d")

# extra axes named positionally after x, y, z
view(series, dims=["time"], fps=10)                       # arms the player
view(mese,   dims=["echo"], labels={"echo": [10, 20, 30]}, unit={"echo": "ms"})
view(raw,    dims=["echo", "channel"], select={"channel": 0},
             repr="logMagnitude")                          # complex, 32 coils
view(pre, compare=post, split=50, links={"voi": "offset"})
view(img, compare=img, links={"repr": "free"})             # magnitude beside phase
```

`dims` names the axes after the first three; its length must equal `ndim - 3` or the call fails loudly
rather than guessing. `"time"` is the reserved name. `select` sets the initial index per axis. NumPy arrays are accepted in C order and the axis order is taken as given — no transposing on the
user's behalf. Combining coils, averaging repetitions or projecting along an axis is the caller's job in
NumPy; `view()` displays whatever array it is handed.

- Embed policy: `"auto"` inlines under 10 MB encoded · `True` inlines with a warning quoting the **measured
  encoded** byte count · `False` kernel-only · `"preview"` inlines a downsampled volume and streams full
  resolution while the kernel lives.
- Large complex multi-coil data embeds the **raw complex samples**, so the exported file keeps full
  representation switching and every axis position. This is expensive by construction — an 8-coil complex
  volume is 16×
  the real `uint16` case, turning a 4 MB volume into 64 MB — so it is always opt-in above the 10 MB
  threshold and the warning quotes the measured encoded size. `"preview"` is the escape hatch when that is
  too large: downsampled complex inline, full resolution streamed while the kernel lives.
- `StateCodec`: full viewer state to/from JSON, so an exported page opens on the same slice, window and
  divider position the author was looking at. Also gives deep links and undo.
- Static export test: run the notebook, `nbconvert` to a single HTML, open it with the kernel dead, assert
  the viewer is still interactive.

---

## Phase 6 — server backing  ✅ done 2026-09-03

Built as `HttpSource` (`packages/core/src/source/`) + `packages/server` (the `volview-server`
FastAPI package). `HttpSource` is a fetch-based `VolumeSource` over the namespaced slab API —
`sel.<axis>=<i>`, `z` single or `a-b` range, `repr`, `level` — with meta cached and retried
after a transient failure (same contract as `KernelSource`), `AbortSignal` and a `Priority`
header + `fetch` priority hint carrying the `Prefetcher`'s tiers, and `slabByteLength` doing a
`HEAD` for client-side budgeting. `packages/server` is `create_app(store)` over an `ArrayVolume`
(F-order slabs, complex interleaved `[re, im]`, per-`repr` projection, `level` pyramid by
`2**level` spatial striding), a pluggable `VolumeStore`, and a `volview-server` demo script with
`ct` / `mese` / `raw` synthetic volumes. An unknown axis, an out-of-range index or a bad `repr`
is a 400, never a silent index 0. A non-complex volume's slab is always float32 (the contract
`KernelSource`, `HttpSource` and `notebook-py` all share); `meta.dtype` still reports source
precision.

Verified: 9 new core unit tests (`HttpSource.test.ts`, stubbed `fetch` — URL construction,
retry, view dtype, abort, HEAD) + 12 pytest (`test_api.py` — stride, complex, projection,
400s, HEAD, z-range, level); core 86/86 green, core + ui + playground typecheck and build
clean. `apps/playground/examples/transports` (the `http` pane, `ct` over
HTTP) driven live in a browser against the running server — lazy per-z slab fetches with
namespaced params, complex delivered without `repr`, plain 3D `ct` renders with no dimension
controls.

### Original plan

`packages/server`, fresh. FastAPI is fine (matches `dataServer`'s stack) but shares no code.

```
GET  /v1/volumes/{id}                    -> VolumeMeta, including the named `extra` axes
GET  /v1/volumes/{id}/slab               -> application/octet-stream
         ?sel.<axis>=<index>                       one param per extra axis, by name
         &z=12  |  &z=0-31
         &repr=magnitude|real|imaginary|phase|logMagnitude
         &level=1
HEAD /v1/volumes/{id}/slab?...           -> Content-Length, for client-side budgeting
```

Axis parameters are namespaced (`sel.echo=2&sel.channel=7`) so the query string carries an open axis set
without a fixed schema. An unknown axis name is a 400, not a silent default — a typo that silently returns
index 0 is a wrong image presented as a right one.

Omitting `repr` on a complex volume returns complex samples; supplying it returns the projection. One rule,
both sides of `deliversComplex`, no second endpoint.

The server is also where lazy loading pays: `HttpSource` maps the `Prefetcher`'s tiers onto HTTP request
priority, and the resolution pyramid (`level`) gives tier 1 a fast low-resolution first paint before the
full-resolution slab arrives. Test under throttled network, not just localhost.

---

## Phase 7 — Julia  ✅ done 2026-09-03

Checked: **no `AnyWidget.jl` in the General registry**, so the shim talks the ipywidgets wire
protocol directly. Built as `packages/notebook-jl` (`VolView.jl`):

- **`src/encode.jl`** — the Julia twin of `notebook-py/_encode.py`. Julia is column-major, so an
  `(X, Y, Z, extra...)` array's memory order already *is* the x-fastest F-order buffer; complex
  is `reinterpret(Float32, vec(ComplexF32.(A)))` (component fastest). `embed` `auto`/`true`/
  `false`/`preview` with the same 10 MB warn / 256 MB auto-ceiling thresholds, and `slab_bytes`
  for the kernel-mode server (real → float32, complex → interleaved or projected).
- **`src/widget.jl`** — an `IJulia.CommManager.Comm` on target `jupyter.widget` carrying the
  anywidget model state (`_model_module: "anywidget"`, `_esm` = the bundle text, `_config`,
  `_state`). Handles `request_state` / `update` (tracks `_state` for static export) / `custom`
  (the `getMeta` + `getSlab` binary slab server, byte-for-byte the `_handle_msg` logic).
  `Base.show(::MIME"application/vnd.jupyter.widget-view+json")` opens the comm and emits the
  view model id. Bundle located via `ENV["VOLVIEW_WIDGET_JS"]` → `assets/widget.js` (vendored
  by `deps/build.jl`) → the `notebook-py` static tree.
- **`src/VolView.jl`** — `view(array; dims, spacing, …, compare, split, links, embed)`, same
  surface as the Python `view()`. `Base` also exports `view`, so callers use `VolView.view` or
  `import VolView: view`.
- **`test/runtests.jl`** — 45 assertions / 13 testsets, all green under Julia 1.12: F-order
  stride, declared extra-axis order, complex interleave, value ranges, embed policy, preview
  downsample, `slab_bytes` group/z/repr, and `view` building config/state/sides without opening
  a comm.

The frontend half is still anywidget's own runtime — a notebook host needs `anywidget`
installed. That, and VS Code notebooks, are the open risks (unchanged from phase 5). A live
IJulia-in-Jupyter round trip was not run (no Jupyter frontend on this machine); the wire
protocol mirrors the verified phase-5 Python path message-for-message.

### Original plan

`IJulia.Comm` shim (~300 lines) speaking the same ipywidgets protocol, reusing the phase-5 frontend bundle
unchanged. `HTTP.jl` as fallback — with the caveat that a localhost port fails in Colab and some remote Lab
deployments. **Unverified:** whether a maintained `AnyWidget.jl` already exists. Check before writing the
shim.

---

## Verification

Per phase, not at the end.

- **Unit (vitest).** Keep the existing suites as regression anchors where the module survives
  (`SyncManager.test.ts` becomes `LinkManager.test.ts`, `ComparisonSlider.test.ts` becomes
  `ComparisonCell.test.ts`). New: `SignalTransform` against NumPy-generated reference arrays committed as
  fixtures; `VolumeCache` eviction under a forced budget; `StateCodec` round-trip.
- **The zero-config assertion.** A test that loads a plain real 3D `uint16` volume with `extra: []` and no
  options, and asserts: it renders, and the representation, dimension and player controls are absent from
  the DOM. This is the regression that protects the CT/PET case from N-dimensional complexity.
- **Axis-generality fixtures.** Three volumes exercised through the same code path: `extra: []`;
  `[time]`; `[echo, channel]` complex. Plus a 12-axis synthetic one for toolbar overflow. Assert the
  buffer-stride rule with a fixture whose voxel values encode their own index.
- **Loading order.** A test source with per-request delay asserting the `Prefetcher` tiering (displayed
  slab, rest of volume, active-axis neighbours, tail) and that a scrub aborts the abandoned tier-2/3
  requests but never tier 1.
- **E2E (playwright).** Extend [tests/e2e/viewer.spec.ts](../../image-view/tests/e2e/viewer.spec.ts): drag the
  divider and assert both viewports respond; lock VOI, change window on one, assert the other follows;
  unlock, assert it stops; run a sweep and assert an APNG lands with the expected frame count.
- **Visual.** Playwright screenshot comparison on one canonical volume per phase — window/level and
  projection bugs are invisible to assertions but obvious in a diff.
- **The spike harness stays.** `apps/playground/scripts/run-spikes.mjs` and the WebGL upload probe it uses
  are the measurement rig for phase 3's playback budget and for re-running `dual-3d` on real hardware;
  they are not throwaway even though the spike pages are.
- **Two viewers on one page** in the playground, from phase 1 onward. This is the single test that would
  have caught the `dataClient2` architecture failure.
- **Notebook (phase 5).** Papermill-execute a notebook, `nbconvert --to html`, open the HTML offline in
  playwright, assert interactivity with no kernel.
- **Memory (phase 6).** Load a multi-GB series, assert the tab degrades (evicts) rather than crashes.

---

## Confirmed defaults

Both resolved in favour of the exported file staying fully interactive:

1. **Projection runs client-side by default.** Server-side projection is a per-source option
   (`deliversComplex: false`), never the default. Consequence: risk 4 is live, and the `projection-cost`
   spike decides whether phase 1 ships a worker path or a synchronous one — not whether the default changes.
2. **Large embeds ship raw complex samples.** Switching survives export at 16× the real-volume size. The
   10 MB opt-in and the measured-size warning carry the whole weight of keeping this usable, so they are
   phase-5 requirements, not polish. `embed="preview"` is the documented alternative when the file would be
   unreasonable.
