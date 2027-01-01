# Playground examples

Manual-test pages for `<kvader-viewer>` (`@kvaderjs/ui`). Every page mounts the
real custom element against a generated fixture volume and puts a control panel
in the top-left corner with notes and buttons for the feature it covers.

These are also where several e2e specs point (`fixture/`, `framework-react/`,
`framework-vue/`, `motion-3d/`) — see [`../tests`](../tests).

## Running

From the repo root:

```bash
pnpm -r --filter './packages/*' build   # playground resolves @kvaderjs/{core,ui} to dist
pnpm --filter @kvaderjs/playground dev    # Vite on http://localhost:5180
```

Open <http://localhost:5180/> for the launcher, or go straight to a page at
`/examples/<name>/`. Rebuild the packages whenever you change `@kvaderjs/core`
or `@kvaderjs/ui`.

The `transports` page and the HTTP fixture deep-links also need the reference
backend:

```bash
cd packages/server && uv run kvader-server --port 8000
```

## Showcase pages

| Page | Covers |
|---|---|
| [`basics/`](basics/) | Zero-config mount — one `setSource()` call. Buttons swap the four `ct` fixtures (full meta, anisotropic spacing, oblique direction cosines, minimal meta). Status line reports which toolbar groups appeared. |
| [`signal-ndim/`](signal-ndim/) | Complex signal representations (magnitude / phase / real / imaginary / logMagnitude) and the generated Dimensions controls. `twelve` overflows the axis row into the popover; `dup-time` has two `time` axes. |
| [`layouts/`](layouts/) | `single` / `mpr` / `mpr+3d` presets; `setLayouts([...])` allow-list (one entry hides the menu); a deliberately invalid `layout` attribute (warns once, falls back to `single`); a second viewer mounted on the same page. |
| [`compare/`](compare/) | Comparison split via `setComparisonSource`. Static, dual-time (offset policy), and shared-echo-axis scenarios; divider position; `clearComparison()`. Camera / VOI / representation / per-axis link toggles live in the toolbar Compare group. |
| [`motion-3d/`](motion-3d/) | `?scene=playback\|sweep\|dual-time\|orbit`. Playback (fps / loop / prefetch), divider sweep, dual time sliders, 3D orbit. APNG / frames export, burn-in overlay toggle, 3D presets, opacity scalar + transfer graph. |
| [`tools-measure/`](tools-measure/) | Primary-button tool radio set (`setPrimaryTool` / `getPrimaryTool`), draw annotations then `getAnnotations()` → `setAnnotations()` round-trip, `clearAnnotations()`, `resetView()`, `saveImage()`. |
| [`state-history/`](state-history/) | `getState()` / `applyState()`, `undo()` / `redo()` with `canUndo` / `canRedo`, the coalesced `kvader-state-change` event, and a `#state=` deep link (copy button → clipboard; reload restores). |
| [`toolbar-config/`](toolbar-config/) | `configureToolbar` live: theme, icons, shape, position, groups; your own colours and icons, host `extra` buttons emitting `kvader-extra-action`, and the single-key shortcut reference. |
| [`transports/`](transports/) | `inline` / `kernel` (`KernelSource`) / `http` (`HttpSource`) / `slow` (`ControllableSource`, gated) side by side. Live request count and slab-cache bytes from the test harness probes. `?pyramid=1` requests a coarse level first. `window.__releaseGate()` frees the gated frames. |

## Framework adapters

- [`framework-react/`](framework-react/) — `@kvaderjs/react` wrapper.
- [`framework-vue/`](framework-vue/) — `@kvaderjs/vue` wrapper.

## Fixture driver page

[`fixture/`](fixture/) is one page driven entirely by query params — the e2e
suite's single entry point. Common ones:

| Param | Values |
|---|---|
| `volume`, `volume2` | any fixture name (`ct`, `cplx-nd`, `twelve`, `dyn`, …) |
| `compare` | fixture name for the comparison side |
| `layout` | `single` / `mpr` / `mpr+3d` (invalid values are a test case) |
| `layouts` | comma list — the `setLayouts` allow-list |
| `viewers` | `2` for two viewers on the page |
| `transport` | `inline` / `kernel` / `http` / `slow` |
| `delay`, `concurrency`, `gate` | `ControllableSource` tuning |
| `pyramid` | `1` — coarse-first HTTP |
| `toolbar` (options as JSON), `toolbarautohide`, `toolbargroups`, `toolbarextra` | toolbar host config |
| `hostcss` | `1` — hostile host stylesheet |
| `#state=<param>` | deep-link restore on load |

Fixtures are defined in [`../src/lib/volumes.ts`](../src/lib/volumes.ts);
instrumented sources in [`../src/lib/sources.ts`](../src/lib/sources.ts).

## Adding a page

1. `mkdir examples/<name>` with an `index.html` (a `<kvader-viewer>` plus
   `<script type="module" src="./main.ts">`) and a `main.ts`.
2. Use `mountPanel()` from [`../src/lib/showcase.ts`](../src/lib/showcase.ts)
   for the control panel and `fixtureSource(name)` for data.
3. Call `installHarness({ ready, viewers })` so the page is inspectable.
4. Register the entry in [`../vite.config.ts`](../vite.config.ts)
   (`build.rolldownOptions.input`) and link it from
   [`../index.html`](../index.html).
