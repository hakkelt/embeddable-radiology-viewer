# embeddable-radiology-viewer

An embeddable volumetric medical image viewer built on cornerstone3D. One library, published as a web
component, that behaves identically whether the data is embedded in the page, served over HTTP, or streamed
from a live notebook kernel.

- Three spatial axes are fixed. Beyond them, an arbitrary list of **named** dimensions — `time`, `channel`,
  `echo`, `b-value`, whatever the acquisition produced. A plain CT renders with zero configuration.
- Complex-valued volumes are first class: magnitude, real, imaginary, phase, log-magnitude.
- Loading is lazy and prioritized. Nothing assumes the whole hypervolume fits in memory.
- The viewer **displays** data. It does not derive it — no reduction, combination or projection across an
  axis.

## Documents

| | |
|---|---|
| [docs/SPEC.html](docs/SPEC.html) | Architecture spec. Also published at <https://claude.ai/code/artifact/ac877c6c-4878-4fb8-be73-349af79743c8> |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | Phased plan, from the phase 0 spikes onward |
| [docs/SPIKE_RESULTS.md](docs/SPIKE_RESULTS.md) | What the six phase 0 spikes answered, and what changed because of them |

## Layout

```
packages/core          @volview/core     headless: cornerstone, state, timing, no chrome
packages/ui            @volview/ui       <volume-viewer> element, toolbar, sliders
packages/angular       @volview/angular  hand-written wrapper (the committed target)
packages/react         @volview/react    generated from the custom-elements manifest
packages/vue           @volview/vue      generated
packages/notebook-py   volview           anywidget binding for Python kernels
packages/notebook-jl   VolView.jl        IJulia binding (phase 7)
packages/server                          reference backend
apps/playground                          examples, and the phase 0 spikes
fixtures                                 generated test volumes, not committed
```

`packages/notebook-py`, `packages/notebook-jl` and `packages/server` are outside the pnpm workspace — they
have their own toolchains (uv/hatchling and Julia's Pkg).

## Prototypes

`../dataClient2`, `../dataServer` and `../image-view` sit outside this repository. They are the two earlier
attempts this project replaces; `image-view` is the source of the code that seeds `packages/core`. They are
deliberately not tracked here.

## Status

Phase 0 complete. The six blocking spikes have been run and answered — see
[docs/SPIKE_RESULTS.md](docs/SPIKE_RESULTS.md). Nothing in `packages/` is implemented yet; phase 1 is next.

```bash
pnpm install
pnpm spikes                                        # the five browser spikes
pnpm --filter @volview/playground spikes:notebook  # the JupyterLab half (needs uv)
```
