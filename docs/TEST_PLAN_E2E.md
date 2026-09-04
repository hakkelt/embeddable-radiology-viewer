# Playwright test plan — embeddable volume viewer

Companion to [SPEC.html](SPEC.html) and [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md). Every test below
traces to a numbered spec section or a named risk; a test with no such trace does not belong here.

Scope: everything that needs a real browser — WebGL, `requestAnimationFrame`, shadow DOM, pointer events,
downloads, `MediaRecorder`, a live HTTP backend, an offline exported HTML file. Pure logic
(`SignalTransform`, `VolumeCache`, `Prefetcher`, `LinkManager`, `StateCodec`, `tracks`, `apng`) stays in the
node Vitest project and is **out of scope** here; this document lists the browser half only, plus the
places where a unit test exists but proves nothing without a GPU.

Current state (implemented): 15 spec files. `chromium` runs **121 tests, all green**; `firefox`/`webkit`
run the smoke subset; `offline` runs 6 against a real nbconvert export. Waves 1–4 are complete, wave 5 is
complete except the framework apps. See §20 for what is deliberately not asserted yet and §21 for the
product defects this suite found.

---

## 1. Harness

### 1.1 Where the suite lives

```
apps/playground/
  playwright.config.ts          projects: chromium, chromium-gpu, firefox, webkit, offline
  tests/
    e2e/                        spec files, one per spec section (below)
    fixtures/                   volume generators shared by example pages and specs
    support/
      viewer.ts                 ViewerHandle — the single page object
      toolbar.ts                ToolbarHandle — group/control locators
      canvas.ts                 pixel sampling, canvas hashing, frame counting
      volumes.ts                named synthetic volumes (§2)
      probes.ts                 WebGL upload counter, cache-size reader, request log
    e2e-offline/                specs that run against exported single-file HTML, no dev server
```

Rationale for keeping it under `apps/playground`: the example pages are the fixtures, and Playwright's
`webServer` already serves them. A top-level `tests/` would need a second server config for nothing.

### 1.2 Config projects

| Project | Browser / flags | Runs |
|---|---|---|
| `chromium` | default headless | everything; the gate on every PR |
| `chromium-gpu` | `--use-angle=gl --enable-unsafe-swiftshader` off, real GPU | perf budgets (§9), visual snapshots (§12); nightly only — SwiftShader numbers are floors, not budgets |
| `firefox` | headless | smoke subset (§13.1) — element upgrade, render, one tool, one export |
| `webkit` | headless | smoke subset; `MediaRecorder`/WebM expected to fail, marked `fixme` with the reason |
| `offline` | chromium, `--disable-features=NetworkService` style block, `file://` base | §11 exported-HTML specs only |

`fullyParallel: false, workers: 1` stays for GPU-touching specs. Split it: specs that create a
`RenderingEngine` are serialised via a `test.describe.configure({ mode: "serial" })`, everything else
(DOM-absence assertions, toolbar generation, state codec round-trips through the element) runs parallel.

### 1.3 Page-object contract, and the instrumentation the app must expose

One contract, implemented in `apps/playground/src/lib/harness.ts` and installed by every example page:

```ts
// dev/example only, not shipped in @volview/ui
window.__volview = {
  ready: Promise<void>,               // resolves after first paint of every viewport
  viewers: VolumeViewerElement[],     // in DOM order — two-viewer pages need both
  probes: {
    textureUploads(): number,         // from the phase-0 WebGL upload probe
    cacheBytes(): number,
    requestLog(): { id: string; tier: number; aborted: boolean; t: number }[],
    frameCount(): number,             // rAF ticks since last reset
    reset(): void,
  },
};
```

`ViewerHandle` wraps it: `await viewer.ready()`, `viewer.selection()`, `viewer.voi(cell)`,
`viewer.camera(cell)`, `viewer.dividerPercent()`, `viewer.canvas(cell, side)`.

**Test IDs.** These are implemented and are public API (documented in the custom-elements manifest):

| Attribute | On | Values |
|---|---|---|
| `data-group` | toolbar group | `layout` `manipulation` `measure` `signal` `dimensions` `playback` `compare` `3d` `export` |
| `data-tool` | manipulation/measure button | `pan` `zoom` `wwwc` `scroll` `length` `angle` `rect-roi` `ellipse-roi` `probe` |
| `data-axis` | dimension selector | axis name |
| `data-link` / `data-policy` | lock button | property name / `linked` `offset` `free` (already present) |
| `data-cell` | viewport cell | `axial` `coronal` `sagittal` `3d` |
| `data-side` | viewport inside a cell | `a` `b` |
| `data-role` | anything else clickable | `divider` `record` `clear-diff` `reset` `play` `buffering` … |

Selectors then read `[data-cell="axial"] [data-side="b"] canvas` and survive a re-layout. Playwright's CSS
engine pierces open shadow roots, so no `>>>` is needed.

---

## 2. Fixture volumes

`fixtures/generate.py` is the committed artifact; the arrays are generated, not committed. Playwright specs
import the same generators the example pages use, so a fixture drift breaks both at once.

| Name | Shape | dtype | `extra` | Purpose |
|---|---|---|---|---|
| `ct` | 96×96×64 | uint16 | `[]` | zero-config (§3.1); the canonical visual snapshot subject |
| `ct-aniso` | 96×96×32 | int16 | `[]` | non-unit spacing 0.8/0.8/3.0, `slope`/`intercept` set |
| `ct-oblique` | 64³ | int16 | `[]` | non-identity `direction` cosines, non-zero `origin` |
| `stride` | 16×12×8 | uint16 | `[]` | voxel value encodes `x + 100y + 10000z` — asserts §5 buffer rule |
| `stride-nd` | 8×8×4×3×2 | float32 | `[echo, channel]` | same, extended: value encodes index of all five axes |
| `dyn` | 64×64×32×8 | uint16 | `[time]` | playback, prefetch tiers, offset link |
| `dyn-long` | 64×64×32×64 | uint16 | `[time]` | buffering / stall-not-drop, eviction |
| `cplx` | 96×96×48 | complex64 | `[]` | representation menu on a 3D volume |
| `cplx-nd` | 48×48×24×6×32 | complex64 | `[echo, channel]` | the motivating case; toolbar generation, 16× budget |
| `phase-ramp` | 64³ | complex64 | `[]` | phase sweeps −π→π across x — asserts cyclic colormap + no wrap seam |
| `twelve` | 32×32×16 ×(12 axes of 2) | uint8 | 12 named axes | toolbar overflow → popover (§8.4) |
| `dup-time` | 32³×4×4 | uint16 | `[time, Time]` | duplicate reserved name; first wins, second becomes a selector |
| `huge` | streamed, ≥4 GB nominal | uint16 | `[time]` | memory degradation (§10.3); HTTP source only |

Every fixture is available as (a) an inline `InlineSource`, (b) an `HttpSource` served by the reference
backend, (c) a `KernelSource` mock over a fake comm. §13.2 runs one shared spec across all three.

---

## 3. `zero-config.spec.ts` — spec §1, §5, phase 1 gate

The regression that protects the plain-CT case from N-dimensional complexity.

1. `ct` renders: `[data-cell="axial"] canvas` has non-uniform pixels within 10 s.
2. **No** `[data-group="signal"]` in the DOM (not merely hidden — assert `toHaveCount(0)`).
3. No `[data-group="dimensions"]`, no `[data-group="playback"]`, no `[data-group="compare"]` locks.
4. No `[data-group="3d"]` for a `layout="mpr"` viewer.
5. Manipulation + measure + output groups **are** present — those are unconditional.
6. Element with only `dims`, `spacing`, `dtype`, `valueRanges` in meta (no `origin`, `direction`, `slope`)
   still renders — optional metadata is optional.
7. `layout="mpr+3d"` on `ct` produces exactly four cells; `layout="axial"` exactly one.
8. Invalid `layout` value falls back to a documented default and logs once — does not throw past the element.

## 4. `render-correctness.spec.ts` — spec §5, risk 1

1. Three orthogonal cells show three *different* images (pairwise canvas hashes differ) — catches the classic
   "all three viewports show axial" wiring bug.
2. `ct-aniso`: measured on-screen aspect of the coronal cell matches `spacing` within 2 % — catches spacing
   ignored.
3. `ct-oblique`: the axial cell's displayed slice normal matches the `direction` matrix (read back through
   `viewer.camera('axial').viewPlaneNormal`).
4. `stride`: probe tool at three known voxel coordinates reports the encoded value — the stride assertion, run
   through the *rendering* path rather than the array path.
5. `stride-nd`: same, after switching `echo` to 2 and `channel` to 1 — asserts extra-axis strides.
6. Slice scroll on the axial cell changes the displayed slice index monotonically and stops at both bounds
   (no wrap, no out-of-range).
7. Window/level drag changes the VOI and the canvas; the reported VOI matches the drag direction convention.
8. Resize the host element 800→400 px: canvas backing store follows, no stretching (aspect preserved), no
   WebGL context loss.
9. `devicePixelRatio: 2` context renders at 2× backing store.

## 5. `shadow-dom.spec.ts` — risk 1

The spike proved cornerstone works in an open shadow root; these keep it working.

1. Host page CSS (`* { margin: 40px !important }`, a global `canvas { transform: scale(.5) }`) does **not**
   move the viewer's hit-testing — click a Length handle and assert it grabs.
2. `getBoundingClientRect` mapping under a page that is scrolled 500 px and inside a `transform: translate`
   parent — pointer at a known client coordinate lands on the expected voxel (via probe readout).
3. Events retarget: a `CustomEvent` fired by the element is observable from the light DOM with
   `composed: true`, and `event.target` is the element, not an inner node.
4. Focus: `Tab` from a light-DOM button enters the toolbar, and `document.activeElement` is the host element
   with a non-null `shadowRoot.activeElement`.
5. The element inside a *closed* shadow root of a host app — documented as unsupported, asserted to fail
   loudly rather than render wrong.

## 6. `toolbar.spec.ts` — spec §10

1. Toolbar floats over the block, centred, and is at reduced opacity until pointer enter — assert computed
   `opacity` before and after `hover`.
2. `autoHide: false` keeps it at full opacity.
3. `position: 'bottom'` moves it; assert bounding boxes relative to the block.
4. Manipulation group is a radio set: click zoom, then wwwc — exactly one has `aria-pressed="true"`.
5. Selecting a measure tool makes it the primary-button tool and *deselects* the manipulation tool.
6. Each measure tool draws: length, angle, rect ROI, ellipse ROI, probe — drag on the canvas, assert an
   annotation appears and its readout is numerically plausible (length on `ct-aniso` respects spacing → mm,
   not px).
7. Annotations are session-only: reload, assert zero annotations (spec §1 out-of-scope item).
8. Annotation API read/write: `viewer.getAnnotations()` returns what was drawn; `setAnnotations()` restores.
9. `groups: [...]` omitting a group removes it from the DOM.
10. `extra: [customButton]` renders the host's button and fires its callback.
11. Every control has a visible focus ring (`:focus-visible` computed outline ≠ none) and a keyboard
    shortcut; drive the whole manipulation group by keyboard only.
12. Layout menu hidden when only one layout is permitted.
13. Toolbar reflows without overlapping the images at 480 px width.

## 7. `signal.spec.ts` — spec §5 complex, risk 4

1. `cplx`: signal group present, default representation `magnitude`.
2. Switch magnitude → phase → real → imaginary → logMagnitude; canvas hash changes at each step and no
   uncaught error.
3. **Window reset reads the new representation's range**: after switching to `phase`, VOI is within
   `(-π, π]` and the image is not blank (assert pixel variance above a floor). This is the "every switch lands
   on a blank image" bug named in the spec.
4. `phase-ramp`: default colormap for `phase` is the cyclic one; assert no discontinuity — sample a row of
   pixels across the wrap point and assert the colour path is continuous in Lab distance.
5. Switching representation on a `deliversComplex: true` source issues **zero** network/comm requests
   (`probes.requestLog()` length unchanged).
6. On `deliversComplex: false`, the same switch issues exactly one request carrying `repr=`.
7. Projection runs off the main thread: during a switch on `cplx` (256³ variant), the page still services rAF
   — `probes.frameCount()` advances by ≥ 20 during a 500 ms switch. Risk 4's whole mitigation, asserted.
8. Signal group absent for a real volume (dup of §3.2, kept here as the positive/negative pair).

## 8. `dimensions.spec.ts` — spec §5 named axes, §10 Dimensions group

1. `dyn`: a `time` axis renders **no** index selector and **does** arm playback.
2. `cplx-nd`: two selectors, labelled `echo` and `channel`, in declared order.
3. Labels and units render: `Echo 2 · TE 30 ms` from `labels`/`unit` metadata.
4. `twelve`: selectors collapse into a popover; the manipulation buttons remain on screen (assert their
   bounding boxes are inside the viewport and unchanged from the `ct` case).
5. Stepper +/− moves the index, clamps at 0 and `size-1`, and updates the image.
6. Typing an out-of-range index is rejected, not clamped silently to a wrong image.
7. `select` initial index honoured on load.
8. `dup-time` (two axes named `time`, differing case): the first arms the player, the second renders a
   selector; a console warning is emitted (documented resolution, not silent).
9. No reduce/combine control exists anywhere in the toolbar — assert by absence of any `data-role` matching
   `/rss|sum|mean|mip|project/` (spec §1 out-of-scope, made mechanically enforceable).
10. `dims` length mismatch (`ndim - 3 ≠ dims.length`) fails loudly at the element boundary with a message
    naming both numbers.

## 9. `compare.spec.ts` — spec §8, phase 2

1. Comparison toggle creates a second viewport per cell; four cells → eight canvases.
2. Divider drag in the axial cell moves the divider in *every* cell (shared position), including the 3D cell.
3. Divider clamps to [0, 100] and is keyboard-operable (arrow keys, Home/End).
4. `camera: linked` — pan A, B follows exactly; stored diff discarded on entry to `linked`.
5. `camera: offset` — pan A by 20 px with a pre-existing 10 px difference, assert B keeps the 10 px.
6. `camera: free` — pan A, B does not move; the accumulated diff is readable.
7. Same three for `voi`: window on A, assert B follows / holds bias / ignores.
8. Clear-difference control **appears only while a diff is non-zero**, and zeroes it when clicked.
9. `repr` link is two-state: no `offset` option is offered; `free` shows magnitude beside phase in one cell.
10. Axis links generated per axis; `time` defaults to `offset`, others to `linked`.
11. Two volumes with different axis lists: the axis present in only one is shown as `free` and its lock
    control is disabled with a title explaining why — shown, not hidden.
12. Dual time sliders under comparison move together at a constant offset, and independently once `free`.
13. Comparison off → on → off leaves the primary viewer in its original state (no leaked viewports; assert
    canvas count returns).

## 10. `motion.spec.ts` — spec §9, phase 3 (extends the existing `phase3.spec.ts`)

Existing four tests stay. Add:

1. Play advances `time`; fps setting is honoured within ±20 % over 3 s.
2. `loop: 'wrap'` returns to index 0; `loop: 'pingpong'` reverses at the ends.
3. Track selector: `split`, `slice`, `orbit`, `axis:echo` each animate the right thing and nothing else
   (assert the other state values are unchanged).
4. `stepPercent` / `limitPercent` on `split`: sweep stops 10 % from each edge.
5. **Texture uploads**: advancing `time` on a 4D volume keeps the volume count at one; `probes.textureUploads()`
   grows linearly with frames, not quadratically, and *no* second volume is created. (The spike found the
   upload is not avoided — the assertion is on volume count and memory, not on zero uploads.)
6. Orbit issues zero texture uploads (spike `dual-3d` finding, kept as a regression).
7. Buffering: on `dyn-long` with a throttled source, play **stalls visibly** — the `[data-role="buffering"]`
   indicator appears and the frame index does not skip positions. Never silently drop.
8. APNG export: frame count equals the axis length, the file has a valid `acTL` chunk, and the selection is
   restored afterwards (partly covered today — extend to the `axis:echo` track).
9. WebM export via `MediaRecorder` on a long sequence: file non-empty, correct mime, memory does not grow
   with duration (streams rather than buffers) — assert `performance.memory` or an evicted-cache proxy.
10. Export composes overlay text: the exported frame contains the burn-in (sample a pixel region known to
    hold text).
11. Playback while comparison is on advances both sides per the `time` link policy.

## 11. `three-d.spec.ts` — spec §3, §10, risk 2

1. `layout="mpr+3d"` produces a `VOLUME_3D` cell that renders non-empty.
2. Preset menu changes the transfer function; canvas changes.
3. Opacity transfer graph: drag a control point, assert the rendering changes and the graph state round-trips
   through `StateCodec`.
4. 3D cell participates in comparison with its own divider (spec decision "3D under comparison: included").
5. Linked orbit: rotate A, B follows under `camera: linked`.
6. **Perf gate (chromium-gpu only)**: two 128×128×96 `VOLUME_3D` viewports, clipped, orbiting — assert ≥ 30 fps.
   Failing this is the trigger to convert 3D comparison to an A/B toggle (risk 2), so the test's failure
   message says so.

## 12. `loading.spec.ts` — spec §6, §13 streaming, risks 3 and 5

Driven by a controllable source (per-request delay + a request log) and by the real backend.

1. Tier 1 first: the displayed slab's requests are enqueued before any other, and the viewer is interactive
   (canvas non-empty) before tier 2 completes.
2. Nothing from tier 2/3 is requested until tier 1 lands.
3. Scrub fast along `time`: tier 2/3 requests for passed positions are aborted (`aborted: true` in the log),
   tier 1 requests are **never** aborted.
4. Changing axis position on a loaded volume issues zero new requests and reuses the same loader (spike
   `lazy-priority` finding).
5. Priority ordering holds within one `RequestType` (the documented limit — assert the documented behaviour,
   not a stronger one).
6. Cache budget: set a small budget, load `dyn-long`, assert `probes.cacheBytes()` stays under it and that
   eviction hits tier 3 first and the displayed volume last.
7. Derived representations are cached separately and a repeat switch back to `phase` is a cache hit (zero
   recompute — assert via a compute counter).
8. `level=1` coarse-first: a low-res paint appears before the full-resolution slab lands.
9. Abort on element removal: navigating away mid-load cancels outstanding requests and destroys the
   `RenderingEngine` (no console errors, no leaked WebGL context).

## 13. `http-backend.spec.ts` — spec §7, phase 6

Runs the FastAPI reference backend as a second `webServer`.

1. `GET /v1/volumes/{id}` shape matches `VolumeMeta`.
2. Slab request carries `sel.<axis>=<index>` for each extra axis, by name.
3. `z=12` and `z=0-31` both work; the range form returns the right byte count.
4. Omitting `repr` on a complex volume returns complex samples; supplying it returns `float32`.
5. Unknown axis name → **400**, and the viewer surfaces the error rather than showing index 0.
6. `HEAD` returns `Content-Length` and the client uses it to refuse an over-budget request.
7. `Accept-Encoding: gzip` is negotiated; no bespoke encoding header.
8. Server error (500) and network drop mid-slab: the viewer shows an error state and stays usable; retry works.
9. Two viewers on one page against the same backend do not share or clobber each other's requests.

## 14. `export-offline.spec.ts` — spec §12, §13, §14; the `offline` project

The highest-value spec in the suite: it is the product claim.

1. Build the phase-5 notebook example, `nbconvert --to html`, open the result over `file://` with **all**
   network blocked. Assert: renders, toolbar present, slice scroll works, window/level works. The shell's
   three CDN scripts (require.js, embed-amd, anywidget) are vendored into the HTML by
   `export_notebook.py`, so the block is total — no host is contacted.
2. Representation switching works offline on an embedded complex volume — magnitude → phase with no kernel.
3. State restore: the exported page opens on the same slice, VOI, divider position and layout the author had
   (compare against the JSON in the `<script type="application/json">`).
4. The bundle is genuinely single-file (risk 7): assert **zero** subresource requests were attempted — no
   worker chunk, no WASM sibling, no font. A request log with one entry (the document) is the assertion.
5. `import.meta.url` is a `blob:` URL in the anywidget path and nothing throws — construct the widget under a
   simulated blob module URL and assert the worker still starts (from a blob), WebGL2 initialises.
6. `embed="auto"` above 10 MB encoded **refuses**, and the message quotes the measured encoded size and both
   ways to proceed.
7. `embed=True` above the threshold inlines and warns, naming the encoded byte count.
8. `embed=False` states the view will not survive export, and the exported file shows a clear no-data state
   rather than a broken canvas.
9. `embed="preview"` exports a downsampled volume that is interactive offline, and streams full resolution
   while the kernel lives.
10. Two viewers in two notebook cells, both interactive offline, with independent state.

## 15. `frameworks.spec.ts` — spec §11, phase 4

One minimal app per target, built and served.

1. **Angular**: property binding sets `source`; a `CustomEvent` arrives as an `@Output`; renders under
   `CUSTOM_ELEMENTS_SCHEMA`; change detection does not re-create the element.
2. **React 19**: props set as properties (not attributes) for object-valued props; listeners attach; StrictMode
   double-mount does not leak a `RenderingEngine`.
3. **Vue**: renders with `compilerOptions.isCustomElement`; `v-model`-style updates propagate.
4. **SSR**: each app server-rendered — the page is served without the element defined, hydrates client-only,
   and does not throw during SSR.
5. Wrapper types match the manifest: a build-time check, not a Playwright one; listed here so it is not lost.

## 16. Cross-cutting specs

### 16.1 `smoke.spec.ts` — runs on firefox and webkit too
Element upgrades, `ct` renders, one manipulation tool works, one PNG export lands. Anything WebKit cannot do
(`MediaRecorder`) is `fixme` with a linked reason.

### 16.2 `transport-parity.spec.ts` — spec §6
The same twelve assertions (render, scroll, VOI, representation switch, axis switch, compare, play) executed
three times, parameterised over `inline` / `http` / `kernel` sources. This is the test that keeps "nothing
above the interface knows which transport is in use" true.

### 16.3 `two-viewers.spec.ts` — the architecture regression
From phase 1 onward, on every example page that has two viewers:
1. Two `RenderingEngine`s with distinct ids exist.
2. Changing VOI, tool, layout, selection, divider or playback on one leaves the other untouched — all six.
3. Destroying one leaves the other rendering.
4. Ten viewers on one page: all render; WebGL context count stays under the browser limit or degrades with a
   documented message rather than blanking earlier viewers.

### 16.4 `state.spec.ts` — spec §14
1. `StateCodec` round-trip through the live element: mutate every field (layout, per-cell camera, VOI,
   divider, active tool, links, current frame, annotations), serialise, reload, restore, assert byte-identical
   state and a matching canvas hash.
2. Forward compatibility: an unknown key in the JSON is ignored, not fatal.
3. Deep link: state in the URL hash restores on load.
4. Undo/redo across ten mutations.

### 16.5 `a11y.spec.ts` — spec §10
1. `@axe-core/playwright` clean on the toolbar in both light and dark, single and comparison mode.
2. Every control reachable and operable by keyboard; tab order follows visual order.
3. Reduced motion: `prefers-reduced-motion` suppresses auto-hide transitions and the toolbar fade.
4. Canvas cells have accessible names identifying the plane.

### 16.6 `visual.spec.ts` — chromium-gpu, nightly
`toHaveScreenshot` on one canonical frame per phase, `maxDiffPixelRatio: 0.002`:
`ct` axial · `ct` mpr+3d · `cplx` magnitude · `cplx` phase (cyclic map) · `phase-ramp` full-range ·
comparison at divider 50 % · 3D with the default preset · toolbar in comparison mode, light and dark.
Snapshots are per-project (GPU-dependent) and only ever updated deliberately.

---

## 17. Sequencing — status

| Wave | Specs | Status |
|---|---|---|
| 1 | fixtures (§2), `zero-config`, `two-viewers`, `smoke` | **done** |
| 2 | `render-correctness`, `shadow-dom`, `toolbar`, `signal`, `dimensions` | **done** |
| 3 | `compare`, `motion`, `three-d`, `state` | **done** |
| 4 | `loading`, `http-backend`, `transport-parity` | **done** — the FastAPI backend runs as a second `webServer` on :8199 |
| 5 | `export-offline`, `a11y`, `visual` | **done** (`visual` is `@gpu`, so its snapshots are still unwritten); `frameworks` React + Vue done, Angular + SSR deliberately `fixme` (see §20) |

### What the harness actually looks like

One fixture page drives everything: `apps/playground/examples/fixture/index.html`, configured by query
parameters — `volume`, `volume2`, `compare`, `layout`, `layouts`, `viewers`, `transport`
(`inline|kernel|http|slow`), `delay`, `remote`, `base`, `hostcss`, `offset`, `button`, `mismatch`, and a
`#state=` deep link. A new assertion therefore needs a new spec, not a new page. Fixture volumes live in
`apps/playground/src/lib/volumes.ts` and the non-inline sources (the request-logging `ControllableSource`
and a fake kernel comm) in `apps/playground/src/lib/sources.ts`.

Two fixtures deviate from §2, both deliberately: `stride` encodes `x + 100y + 1000z` rather than
`10000z` (the original overflows uint16 at z=7), and `twelve` is 8×8×4 rather than 32×32×16 (2¹² groups
of the larger volume is 134 MB, and that fixture exists to stress the toolbar, not the renderer). `huge`
(§2's ≥4 GB streamed case) is not built.

## 18. CI

- PR: `chromium` project, everything except `visual` and the §11.6 perf gate — both carry a `@gpu` tag and
  the project's `grepInvert` drops them. ~5 min unsharded today.
- Nightly: `chromium-gpu` (visual + perf), `firefox`, `webkit` smoke, `export-offline` full.
- Traces `retain-on-failure`, screenshots + video on failure, HTML report as a CI artifact.
- Flake policy: `retries: 1` on CI, 0 locally; any test retried twice in a week is quarantined with an issue,
  not deleted.

## 19. Prerequisites — status

Writing the assertions surfaced four things the implementation did not have. All four are now built, so
every spec above is writable:

1. **Toolbar groups.** `layout`, `manipulation`, `measure`, `3d` and `output` are implemented alongside the
   existing `signal`, `dimensions`, `playback`, `compare`. Manipulation and Measure are one exclusive
   radio set over `ToolBinding.setPrimaryTool`; Output carries reset view, save image, and the animation
   export controls that used to be their own `export` group. Layout, Manipulation, Measure and Output are
   unconditional — the zero-config guarantee applies to the *data-driven* groups, which is what §3 asserts.
2. **Test hooks.** `data-group`, `data-tool`, `data-axis`, `data-cell`, `data-side`, `data-role`,
   `data-link`/`data-policy` are all present and documented in §1.3.
3. **Harness contract.** `apps/playground/src/lib/harness.ts` installs `window.__volview` with `ready`,
   `viewers` and the four probes; every example page calls it. The `__PHASEn_READY__` globals still fire
   (`legacyFlag`) so the current specs keep passing — delete that argument once they are converted.
4. **Cell addressing.** `data-cell="axial|coronal|sagittal|3d"` on each cell and `data-side="a|b"` on each
   viewport host, so `[data-cell="coronal"] [data-side="b"] canvas` resolves.

Two related gaps were closed while wiring the above, both of them assertions in this plan that had nothing
to assert against: the divider is now keyboard-operable (§9.3) and the session-annotation read/write API
exists on the element (§6.7–6.8).

5. **Host toolbar surface (spec §10 `toolbar: {...}`).** `<volume-viewer>.configureToolbar({ position,
   autoHide, groups, extra })` plus the `toolbar-position` / `toolbar-auto-hide` attributes. `position`
   floats the bar top or bottom; `autoHide` gives it a reduced-opacity resting state that returns to full
   on pointer or keyboard focus; `groups` is an allow-list that removes any group not named; `extra`
   appends host buttons in a `data-group="extra"` pill, a click emitting `vv-extra-action`. Every
   tool/output/play button now carries `aria-keyshortcuts`, and single-key shortcuts (`p z w s l a r e b`
   for the tools, `v i k` for reset/save/play) fire while the viewer holds focus. This closed §6.9–6.11
   and the last three `toolbar.spec.ts` fixmes.

The 3D group ships a preset menu, a single opacity-scale handle, **and** the draggable opacity transfer
*graph* of spec §10 (`data-role="opacity-graph"`, control points `data-role="opacity-point"`); the graph's
normalised points serialize as `ViewerState.opacityCurve`.

---

## 20. Assertions written but not yet asserting

Each is a `test.fixme` (or one `test.fail`) in the suite, carrying the reason at the point of use. They
are not silently missing: they turn red the day the feature lands and the marker is removed.

| Where | What is missing |
|---|---|
| `dimensions.spec.ts` | *(built)* twelve-axis overflow now collapses into a `<details data-role="dimensions-popover">` above `VolumeToolbar.DIM_INLINE_LIMIT` (4) selectors; the panel is absolutely positioned so it never widens the bar |
| `motion.spec.ts` | Stall-don't-skip buffering (needs a throttled source in the dynamic path). *(built)* export burn-in overlay: `FrameComposer.compose(layers, overlay?)` stamps a bottom-left plate; `<volume-viewer>.configureExport({burnIn})` + `getComposedFrame()`; fixture `?burnin=1` |
| `three-d.spec.ts` | *(built)* draggable SVG opacity transfer graph in the 3D group (`data-role="opacity-graph"` / `opacity-point`); `Block.setVolume3dOpacityCurve`, `ViewerState.opacityCurve` normalised `[x,y]` points |
| `state.spec.ts` | *(built)* `<volume-viewer>` keeps a `ViewerState` history off the coalesced `emitState`; `undo()`/`redo()`/`canUndo`/`canRedo` walk it and replay via a silent `applyState` |
| `loading.spec.ts` | *(built)* coarse-first progressive paint: `VolumeSource.pyramidLevels`; the static path paints `level=1` then `refineStaticVolume` swaps in `level=0` via `VolumeController.onVolumeRefined`; fixture `?transport=http&pyramid=1&delay=` |
| `export-offline.spec.ts` | *(built)* `export_notebook.py` now also writes `complex-viewer.html` (interleaved complex payload → offline representation switch) and `saved-view.html` (`view(compare=…, split=30, fps=24)` → the export opens on the serialized `ViewerState`) |
| `frameworks.spec.ts` | *(React + Vue built)* `examples/framework-{react,vue}/` are served by the playground Vite server (`@vitejs/plugin-{react,vue}`); the React and Vue specs are real + green. **Angular** stays `fixme`: Angular 19's compiler-cli refuses TypeScript ≥ 5.9 (repo is on 5.9.3). **SSR** stays `fixme`: the adapters `import "@volview/ui"` at module load, which calls `customElements.define` — needs deferred registration to be SSR-safe. |

## 21. Defects this suite found (and fixed)

Writing the assertions was worth it before a line of them passed:

1. **The whole zero-config case rendered black.** A locally created cornerstone volume never marks its
   streaming texture's frames dirty — no image "loads", so nothing invalidates it.
   `VolumeController.buildStaticVolume` now calls `volume.invalidate()`. Every `extra: []` volume — the
   commonest case in the spec — showed an empty viewport before this.
2. **`layout="mpr+3d"` before the first source hid the 3D group.** The layout path that refreshes the
   toolbar only runs on a *change*, so a layout chosen up front never reached it. `setSource` now
   refreshes it. (The `layout` attribute itself is new: the element had no reflected attributes.)
3. **`applyState` raced its own layout change.** A restore that changes layout rebuilt the cells
   asynchronously, so the divider position and link policies that followed landed on a split that was not
   up yet and were dropped. The rebuild is now awaited.
4. **Cells had no accessible name.** `Block` now sets `role="img"` and an `aria-label` naming the plane.
5. **An out-of-range typed index was clamped silently.** The Dimensions input now rejects a value outside
   `[0, size-1]`, marking itself `aria-invalid` and leaving the selection untouched instead of applying a
   clamped one the user never asked for.
6. **A closed host shadow root went undetected.** A host that mounts `<volume-viewer>` inside its own
   *closed* shadow root leaves everything outside it — devtools, analytics, this suite's own harness —
   with no way in; the element itself kept rendering fine (its own shadow root is open) but never said so.
   `connectedCallback` now checks `getRootNode()` and logs once via `console.error` when it lands inside a
   closed root.
7. **The exported HTML still needed the network to mount.** The viewer bundle was single-file, but
   nbconvert's `lab` shell fetched require.js, `@jupyter-widgets/html-manager` (embed-amd) and the
   anywidget front-end module from CDNs, so a fully offline open showed nothing. `export_notebook.py`
   now vendors all three into the HTML (require.js and embed-amd inline from `scripts/vendor/`,
   anywidget registered as a named AMD module from the installed package), and
   `export-offline.spec.ts` asserts a network-blocked open paints.
