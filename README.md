# kvader

An embeddable volumetric medical image viewer. One library, published as a web component, that behaves
identically whether the data is embedded in the page, served over HTTP, or streamed from a live notebook kernel.

*Kváder* (say “KVAH-dehr”, /ˈkvaːdɛr/) is Hungarian for [ashlar](https://en.wikipedia.org/wiki/Ashlar), stone
cut into squared building blocks. The name nods to [Cornerstone3D](https://www.cornerstonejs.org), which the
viewer is built on: a cornerstone is one such block.

- Three spatial axes are fixed. Beyond them, an arbitrary list of **named** dimensions — `time`, `channel`,
  `echo`, `b-value`, whatever the acquisition produced. A plain CT renders with zero configuration.
- Complex-valued volumes are first class: magnitude, real, imaginary, phase, log-magnitude.
- Loading is lazy and prioritized. Nothing assumes the whole hypervolume fits in memory.
- The viewer **displays** data. It does not derive it — no reduction, combination or projection across an
  axis.

## Use

```ts
import "@kvader/ui";
import { inlineSourceFromTyped } from "@kvader/core";

const viewer = document.querySelector("kvader-viewer");
await viewer.setSource(inlineSourceFromTyped(meta, samples));
```

In a notebook:

```python
from kvader import view

view(ct, spacing=(1, 1, 1), layout="mpr+3d")
view(series, dims=["time"], fps=10)
```

The packages are not published yet.

## Layout

| Path | Contents |
|---|---|
| `packages/core` | Headless core: cornerstone, state, timing |
| `packages/ui` | The `<kvader-viewer>` element, its toolbar, and the notebook bundle |
| `packages/{react,vue,angular}` | Thin wrappers over the element |
| `packages/notebook-py` | Python/Jupyter binding (anywidget) |
| `packages/notebook-jl` | Julia/IJulia binding |
| `packages/server` | Reference HTTP backend (FastAPI) |
| `apps/playground` | [Examples](apps/playground/examples/README.md), browser tests |

[docs/architecture.md](docs/architecture.md) covers how it fits together, the constraints behind it, and the
known gaps. [docs/design.md](docs/design.md) covers what it is for, what it will not do, and what comes next.

## Develop

Needs Node 22+ and pnpm. The Python packages use [uv](https://docs.astral.sh/uv/).

```bash
pnpm install
pnpm build
pnpm test
pnpm --filter @kvader/playground dev
```

Browser tests start the reference backend, so create its environment first:

```bash
(cd packages/server && uv sync --extra dev)
pnpm --filter @kvader/playground exec playwright test --project chromium
```

The `offline` project also needs the widget bundle (`pnpm --filter @kvader/ui build:widget`) and an
environment in `packages/notebook-py`.

## License

[MIT](LICENSE)
