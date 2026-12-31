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

## Use

```ts
import "@volview/ui";
import { inlineSourceFromTyped } from "@volview/core";

const viewer = document.querySelector("volume-viewer");
await viewer.setSource(inlineSourceFromTyped(meta, samples));
```

In a notebook:

```python
from volview import view

view(ct, spacing=(1, 1, 1), layout="mpr+3d")
view(series, dims=["time"], fps=10)
```

The packages are not published yet, and their `volview` names are provisional.

## Layout

| Path | Contents |
|---|---|
| `packages/core` | Headless core: cornerstone, state, timing |
| `packages/ui` | The `<volume-viewer>` element, its toolbar, and the notebook bundle |
| `packages/{react,vue,angular}` | Thin wrappers over the element |
| `packages/notebook-py` | Python/Jupyter binding (anywidget) |
| `packages/notebook-jl` | Julia/IJulia binding |
| `packages/server` | Reference HTTP backend (FastAPI) |
| `apps/playground` | [Examples](apps/playground/examples/README.md), browser tests, cornerstone experiments |

[docs/architecture.md](docs/architecture.md) covers how it fits together, the constraints behind it, and the
known gaps. [docs/SPEC.html](docs/SPEC.html) is the original design document.

## Develop

Needs Node 22+ and pnpm. The Python packages use [uv](https://docs.astral.sh/uv/).

```bash
pnpm install
pnpm build
pnpm test
pnpm --filter @volview/playground dev
```

Browser tests start the reference backend, so create its environment first:

```bash
(cd packages/server && uv sync --extra dev)
pnpm --filter @volview/playground exec playwright test --project chromium
```

The `offline` project also needs the widget bundle (`pnpm --filter @volview/ui build:widget`) and an
environment in `packages/notebook-py`.
