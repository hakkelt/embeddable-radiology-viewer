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
`volume.timePointIndex` along the `time` axis (the `dataClient2` approach, in
[dataClient2/src/components/viewports/SingleViewport.vue](../../dataClient2/src/components/viewports/SingleViewport.vue)),
and lazy per-position loading driven by the `Prefetcher` (1d) for every axis. Both are phase 0 spikes
(`4d-timepoint`, `lazy-priority`) before they are phase 1 code.

---

## Phase 0 — spikes (blocking)

Five throwaway spikes in `apps/playground/spikes/`. Four can invalidate a structural decision. Do not start
phase 1 until each has a yes/no answer written into the spec's risk section.

| Spike | Question | Fallback if it fails |
|---|---|---|
| `shadow-dom` | Does cornerstone work inside an open shadow root — pointer events, `getBoundingClientRect`, tool hit-testing, `TrackballRotate` drag? | Light DOM with namespaced styles. Loses CSS isolation; gates the whole UI layer. |
| `dual-3d` | Two `VOLUME_3D` viewports side by side, CSS-clipped, orbit synchronized. Frame rate on a laptop GPU. | 3D comparison becomes an A/B toggle, not a split. |
| `4d-timepoint` | A 4D volume advancing via `timePointIndex` with no per-frame GPU upload. Measure with a frame-time trace. | Per-frame `setVolumes()`, capped fps, small volumes only. |
| `projection-cost` | Time magnitude / phase / logMagnitude on a realistic complex64 volume (e.g. 256³), main thread vs worker. | Determines whether phase 1 ships a worker or a sync path. |
| `anywidget-bundle` | Does the ESM bundle load under anywidget in JupyterLab **and** VS Code notebooks? Check `import.meta`, workers, WASM paths. | Inline everything; drop worker-based projection in notebooks. |
| `lazy-priority` | Can cornerstone's streaming volume loader + `imageLoadPoolManager` be driven to load the displayed slab first, then the rest, with in-flight prefetches cancellable? Does swapping the displayed volume along an extra axis reuse the same loader without a full teardown? | Own request queue in front of a plain `imageId` loader; more code, same behaviour. |

Six spikes, not five. `lazy-priority` is added by the N-dimensional model: with arbitrary extra axes the
full hypervolume is routinely larger than memory, so the loading order is structural — if cornerstone's
pool cannot be steered, the `Prefetcher` design in 1d changes shape.

The `projection-cost` and `4d-timepoint` results together decide whether playback of complex data
precomputes projections per track or is disallowed above some size.

---

## Phase 1 — single volume (the bulk of the work)

Goal: `<volume-viewer>` renders a static real 3D volume from an inline source, with the toolbar, tools, VOI
and camera working — and renders an N-dimensional complex volume (say `echo` × `channel` × `time`) with a
player, generated axis selectors and the representation menu, from the same code path.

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
export is possible. `KernelSource` lands in phase 5, `HttpSource` in phase 6; write both stubs now so the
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
Runs in a worker if `projection-cost` says it must. Results are cached (1d).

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

## Phase 2 — comparison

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

## Phase 3 — motion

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
- Time playback uses `timePointIndex` per the phase 0 result; dual time sliders with a `timeDiff` + locked
  toggle, from [dataClient2 FrameSelector.vue](../../dataClient2/src/components/viewports/FrameSelector.vue).

---

## Phase 4 — frameworks

The web component is the implementation, not a wrapper around a core class — that is what keeps all four
adapters small (~120 lines total).

1. Generate `custom-elements.json` with `@custom-elements-manifest/analyzer`.
2. React and Vue wrappers generated by `@lit-labs/gen-wrapper-react` / `-vue` (~30 and ~10 lines).
3. Angular hand-written (~80 lines) since it is the committed target — replaces
   [src/angular/image-viewer.component.ts](../../image-view/src/angular/image-viewer.component.ts), which wraps
   the class rather than the element. `CUSTOM_ELEMENTS_SCHEMA`, `ngZone.runOutsideAngular` around the
   render loop.
4. Existing React/Vue sources under `src/react`, `src/vue` are deleted, not migrated.

---

## Phase 5 — Python notebooks

- `packages/notebook-py`, anywidget, rides the ipywidgets comm protocol (raw Jupyter comms would need a
  frontend extension; ipywidgets is already installed everywhere).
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

## Phase 6 — server backing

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

## Phase 7 — Julia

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
