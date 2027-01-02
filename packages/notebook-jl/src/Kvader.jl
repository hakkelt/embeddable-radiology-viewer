"""
    Kvader

Shows N-dimensional medical volumes in Jupyter, Pluto, BonitoBook and VS Code
notebooks, or writes them to a web page.

```julia
using Kvader

kview(ct; spacing=(1, 1, 1), layout="mpr+3d")
kview(series; dims=["time"], fps=10)                # arms the player
kview(mese; dims=["echo"], labels=Dict("echo" => [10, 20, 30]), unit=Dict("echo" => "ms"))
kview(raw; dims=["echo", "channel"], repr="logMagnitude")
kview(pre; compare=post, split=50, links=Dict("voi" => "offset"))
Kvader.save_html("ct.html", kview(ct))
```

`kview` is `Kvader.view`, which is not exported, as `Base` has a `view` too.
"""
module Kvader

using AbstractPlutoDingetjes: is_supported_by_display
using AbstractPlutoDingetjes.Display: with_js_link
using Artifacts: @artifact_str
using Base: Dims
using CodecZlib: GzipCompressor, ZlibCompressor
using Random: RandomDevice
using SHA: sha384

include("text.jl")
include("encode.jl")
include("still.jl")
include("page.jl")
include("viewer.jl")

export kview

# `public` is a syntax error before Julia 1.11.
VERSION >= v"1.11" && eval(Expr(:public, :view, :options, :store_code, :save_html, :KvaderViewer))

end
