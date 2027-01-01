# kvader

[![CI](https://github.com/hakkelt/kvader/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hakkelt/kvader/actions/workflows/ci.yml)
[![Coverage](https://codecov.io/gh/hakkelt/kvader/graph/badge.svg)](https://codecov.io/gh/hakkelt/kvader)
[![Docs](https://img.shields.io/badge/docs-hakkelt.github.io%2Fkvader-blue)](https://hakkelt.github.io/kvader/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Checked with Biome](https://img.shields.io/badge/checked_with-Biome-60a5fa)](https://biomejs.dev)
[![Ruff](https://img.shields.io/badge/lint-Ruff-d7ff64)](https://github.com/astral-sh/ruff)
[![Checked with mypy](https://img.shields.io/badge/types-mypy%20strict-2a6db2)](https://mypy-lang.org)
[![code style: runic](https://img.shields.io/badge/code_style-%E1%9A%B1%E1%9A%A2%E1%9A%BE%E1%9B%81%E1%9A%B2-black)](https://github.com/fredrikekre/Runic.jl)
[![Aqua QA](https://img.shields.io/badge/Aqua.jl-tested-05c3dd)](https://github.com/JuliaTesting/Aqua.jl)
[![JET](https://img.shields.io/badge/JET.jl-tested-233f9a)](https://github.com/aviatesk/JET.jl)

An embeddable volumetric medical image viewer. One library, published as a web component, that behaves
identically whether the data is embedded in the page, served over HTTP, or streamed from a live notebook kernel.

_Kváder_ (say “KVAH-dehr”, /ˈkvaːdɛr/) is Hungarian for [ashlar](https://en.wikipedia.org/wiki/Ashlar), stone
cut into squared building blocks. The name nods to [Cornerstone3D](https://www.cornerstonejs.org), which the
viewer is built on: a cornerstone is one such block.

- Three spatial axes are fixed. Beyond them, an arbitrary list of **named** dimensions — `time`, `channel`,
  `echo`, `b-value`, whatever the acquisition produced. A plain CT renders with zero configuration.
- Complex-valued volumes are first class: magnitude, real, imaginary, phase, log-magnitude.
- Loading is lazy and prioritized. Nothing assumes the whole hypervolume fits in memory.
- The viewer **displays** data. It does not derive it — no reduction, combination or projection across an
  axis.

## Use

In a web page, after `npm install @kvaderjs/ui @kvaderjs/core`:

```ts
import "@kvaderjs/ui";
import { inlineSourceFromTyped } from "@kvaderjs/core";

const viewer = document.querySelector("kvader-viewer");
await viewer.setSource(inlineSourceFromTyped(meta, samples));
```

In a Jupyter notebook, after `pip install kvader`:

```python
from kvader import view

view(ct, spacing=(1, 1, 1), layout="mpr+3d")
view(series, dims=["time"], fps=10)
```

React and Vue have wrappers, `@kvaderjs/react` and `@kvaderjs/vue`. The [documentation](https://hakkelt.github.io/kvader/) has the full guide and
live examples.

## Layout

| Path                           | Contents                                                            |
| ------------------------------ | ------------------------------------------------------------------- |
| `packages/core`                | Headless core: cornerstone, state, timing                           |
| `packages/ui`                  | The `<kvader-viewer>` element, its toolbar, and the notebook bundle |
| `packages/{react,vue,angular}` | Thin wrappers over the element                                      |
| `packages/notebook-py`         | Python/Jupyter binding (anywidget)                                  |
| `packages/notebook-jl`         | Julia binding for Jupyter, Pluto and BonitoBook                     |
| `packages/server`              | Reference HTTP backend (FastAPI)                                    |
| `apps/playground`              | [Examples](apps/playground/examples/README.md), browser tests       |

[docs/architecture.md](docs/architecture.md) covers how it fits together, the constraints behind it, and the
known gaps. [docs/design.md](docs/design.md) covers what it is for, what it will not do, and what comes next.

## Develop

Needs Node 22+ and pnpm. The Python packages use [uv](https://docs.astral.sh/uv/).

```bash
pnpm install
pnpm build
pnpm test
pnpm --filter @kvaderjs/playground dev
```

Browser tests start the reference backend, so create its environment first:

```bash
(cd packages/server && uv sync --extra dev)
pnpm --filter @kvaderjs/playground exec playwright test --project chromium
```

The `offline` project also needs the widget bundle (`pnpm --filter @kvaderjs/ui build:widget`) and an
environment in `packages/notebook-py`. The `julia` project needs these two and its own environment
(`julia --project=apps/playground/tests/e2e-julia -e 'using Pkg; Pkg.instantiate()'`).

### Quality checks

CI runs these on every pull request. Functions over the complexity limit fail in all three languages.

| | Command | Checks |
|---|---|---|
| TypeScript | `pnpm lint` (fix: `pnpm format`), `pnpm knip`, `pnpm typecheck` | Style, complexity, unused code and dependencies, types |
| Python | `ruff check .`, `ruff format .`, `mypy` in the package | The same |
| Julia | `julia --project=packages/notebook-jl/quality packages/notebook-jl/quality/runtests.jl` | Aqua, ExplicitImports, JET, complexity, Runic format |
| Packages | `pnpm check:packages`, `pnpm test:install` | Entry points and types; a clean install outside the workspace that has to draw |

Coverage goes to [Codecov](https://codecov.io/gh/hakkelt/kvader). Set `COVERAGE=1` to collect it in the browser
tests.

### Release

1. Set the new version in every package (`pnpm check:versions` finds the ones that differ) and give it a section
   in [CHANGELOG.md](CHANGELOG.md), which becomes the release notes. Merge.
2. Push a tag `v<version>`. `release.yml` runs CI again, then publishes to PyPI, stages the npm
   packages and creates the GitHub release.
3. Approve the staged packages on npm, in the order `core`, `ui`, `react`, `vue`.
4. The Julia package takes the viewer's code from npm, so it comes last: run
   `julia packages/notebook-jl/update_artifact.jl <version>` and merge the change. Then comment
   `@JuliaRegistrator register subdir=packages/notebook-jl` on that commit. The Registrator app has to be installed
   on the repository.

## License

[MIT](LICENSE)
