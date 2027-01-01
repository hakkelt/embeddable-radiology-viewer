# Kvader.jl

IJulia binding for the embeddable N-dimensional volume viewer. Reuses the
JavaScript bundle **unchanged** — this package is only the kernel side:
NumPy-free array encoding, an ipywidgets/anywidget comm shim, and a lazy slab
server.

There is no `AnyWidget.jl` in the General registry, so the shim talks the ipywidgets wire protocol directly (`comm_open` with the
anywidget model state, `update` / `request_state` / `custom` messages). The
**frontend** half is still anywidget's own runtime, so a notebook host needs
`anywidget` installed (`pip install anywidget`, or the JupyterLab extension).
It has not been tested in a live IJulia session or in VS Code yet, and it is not
in the General registry.

## Setup

In a clone of the [repository](https://github.com/hakkelt/kvader):

```julia
using Pkg
Pkg.develop(path="packages/notebook-jl")
Pkg.build("Kvader")   # vendors the JS bundle if it has been built
```

The bundle comes from `packages/ui`:

```bash
pnpm --filter @kvaderjs/ui build:widget
```

`Pkg.build` copies it into `assets/widget.js`. If it is not built, `Kvader`
reads it straight from `packages/notebook-py/src/kvader/static/widget.js`;
`ENV["KVADER_WIDGET_JS"]` overrides both.

## Use

```julia
using Kvader

view(ct; spacing=(1, 1, 1), layout="mpr+3d")            # plain 3D, no extra axes
view(series; dims=["time"], fps=10)                      # arms the player
view(mese;  dims=["echo"],
     labels=Dict("echo" => [10, 20, 30]), unit=Dict("echo" => "ms"))
view(raw;   dims=["echo", "channel"],
     select=Dict("channel" => 0), repr="logMagnitude")   # complex, 32 coils
view(pre;   compare=post, split=50, links=Dict("voi" => "offset"))
```

- `dims` names the axes after the first three; `length(dims)` must equal
  `ndims(array) - 3` or the call throws. `"time"` is the reserved name.
- Arrays are taken in the axis order given — the first three axes are `x, y, z`.
  Nothing is transposed, reduced, or combined; combine coils / average
  repetitions / project along an axis in Julia and pass the result.
- `Base` also exports `view`; `using Kvader` makes the name ambiguous, so call
  `Kvader.view(...)` or `import Kvader: view` explicitly.

### Look

`toolbar` sets the colours, icons and placement of the controls, for example
`view(ct; toolbar=Dict("theme" => "stone", "position" => "left"))`. The
[options](https://hakkelt.github.io/kvader/web#controls) are those of the web viewer.

### Embed policy

`embed="auto"` (default) inlines a volume under ~10 MB gzip-encoded (and never
one whose decoded size tops 256 MB); `true` always inlines, with a warning
quoting the measured size; `false` streams every slab from the kernel;
`"preview"` inlines a 2×-downsampled copy; full resolution is not shown. An inlined
volume keeps working after `nbconvert` with no kernel.
