# Kvader.jl

Shows N-dimensional medical volumes in Julia notebooks: Jupyter (IJulia), VS Code, [Pluto](https://plutojl.org) and
[BonitoBook](https://github.com/SimonDanisch/BonitoBook.jl). It can also write a viewer to a web page.

The package is not in the General registry yet:

```julia
using Pkg
Pkg.add(url="https://github.com/hakkelt/kvader", subdir="packages/notebook-jl")
```

It downloads the viewer's code from npm, so there is nothing to build.

## Use

```julia
using Kvader

kview(ct; spacing=(1, 1, 1), layout="mpr+3d")     # plain 3D, no extra axes
kview(series; dims=["time"], fps=10)              # arms the player
kview(mese; dims=["echo"],
      labels=Dict("echo" => [10, 20, 30]), unit=Dict("echo" => "ms"))
kview(raw; dims=["echo", "channel"],
      select=Dict("channel" => 0), repr="logMagnitude")   # complex, 32 coils
kview(pre; compare=post, split=50, links=Dict("voi" => "offset"))
```

- `kview` is the function that Python calls `view`. `Kvader.view` works too, but is not exported, as `Base` has a `view`.
- `dims` names the axes after the first three, one name for each. `"time"` is the reserved name.
- Arrays are taken in the axis order given: the first three axes are `x, y, z`. Nothing is transposed, reduced or
  combined. Combine coils or average repetitions in Julia and pass the result.
- Places on an axis, as in `select`, are counted from 0, as the viewer's state does.
- `toolbar` sets the colours, icons and placement of the controls, for example
  `toolbar=Dict("theme" => "stone", "position" => "left")`. The
  [options](https://hakkelt.github.io/kvader/web#controls) are those of the web viewer.

## Where the samples are

| `embed` | |
| --- | --- |
| `"auto"` (default) | in the notebook, if under about 10 MB compressed and 256 MB in memory; otherwise as `false` |
| `true` | in the notebook, whatever the size |
| `"preview"` | a copy at half the resolution in the notebook; while Julia runs, the full volume replaces it |
| `false` | in Julia, which sends each slice when it is needed |

A viewer with its samples in the notebook is a piece of HTML. Saved and exported notebooks keep it, and it works without
Julia. Real values may be rounded to 1/65534 of their range to halve the file; `exact=true` keeps every bit.

| | Jupyter | Pluto | BonitoBook |
| --- | --- | --- | --- |
| `embed=false` and `"preview"` | needs `pip install anywidget` where Jupyter runs | yes | yes |
| The notebook file holds the viewer | yes | no, only the code; its HTML export does | no, only the code; its HTML export does |
| `keep="notebook"` | needs `anywidget` too | as `"browser"` | as `"browser"` |

In VS Code, a Jupyter kernel (IJulia) does all that Jupyter does. The kernel of the Julia extension, listed as "Julia 1.x",
cannot send samples to a viewer: there `embed=false` shows a still picture, `"preview"` stays a preview, and
`keep="notebook"` acts as `"browser"`. Pass `embed=true` for volumes above the limit.

`Kvader.options.embed` and `Kvader.options.keep` set the defaults for the rest of the session.

## Measurements

Measurements and other changes you make in a viewer are kept in the browser. `keep="notebook"` stores them in the Jupyter
notebook too, and `keep=false` nowhere. In Pluto, a cell that runs again makes a new viewer without them.

## Without a network

Viewers load their code from cdn.jsdelivr.net. `Kvader.store_code()`, in a cell above them, puts the code (1.3 MB) into the
notebook instead.

## Web pages and compiled programs

```julia
Kvader.save_html("ct.html", kview(ct; embed=true); offline=true)
```

With `offline=true` the page also holds the viewer's code. This works in programs compiled with `juliac --trim`, on
Julia 1.12 or later. There, pass options whose types are known, such as `toolbar=(; theme="stone")` or a
`Dict{String,String}`, not a `Dict{String,Any}`. [`trim`](https://github.com/hakkelt/kvader/tree/main/packages/notebook-jl/trim) has an example.

In a clone of the repository, the package uses the code built by `pnpm --filter @kvaderjs/ui build:widget`, if there is one.
