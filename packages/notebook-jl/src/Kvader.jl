"""
    Kvader

IJulia binding for the embeddable N-dimensional volume viewer. Reuses the
JavaScript bundle unchanged; this package is the kernel side — array
encoding, an ipywidgets/anywidget comm shim, and a lazy slab server.

```julia
using Kvader

view(ct; spacing=(1, 1, 1), layout="mpr+3d")          # plain 3D
view(series; dims=["time"], fps=10)                     # arms the player
view(mese;  dims=["echo"], labels=Dict("echo"=>[10,20,30]), unit=Dict("echo"=>"ms"))
view(raw;   dims=["echo","channel"], select=Dict("channel"=>0), repr="logMagnitude")
view(pre;   compare=post, split=50, links=Dict("voi"=>"offset"))
```

`dims` names the axes after the first three; `length(dims)` must equal
`ndims(array) - 3`. `"time"` is the reserved name. Arrays are taken in the axis
order given — nothing is transposed, reduced or combined.
"""
module Kvader

using Base64: base64encode
using CodecZlib: GzipCompressor
using IJulia: Comm
using IJulia.CommManager: send_comm
using JSON3: JSON3
using UUIDs: uuid4

export view

include("encode.jl")
include("widget.jl")

function _initial_state(layout, select, repr_, fps, split, links)
    st = Dict{String, Any}(
        "version" => 1,
        "layout" => layout,
        "selection" => select === nothing ? Dict{String, Any}() : select,
    )
    repr_ === nothing || (st["representation"] = repr_)
    st["playback"] = Dict("fps" => Int(fps), "loop" => "wrap")
    split === nothing || (st["divider"] = Int(split))
    links === nothing || (st["links"] = links)
    return JSON3.write(st)
end

_side_config(e::EncodedVolume) = Dict{String, Any}(
    "meta" => e.meta,
    "deliversComplex" => e.delivers_complex,
    "embed" => e.base64 === nothing ? nothing : Dict("encoding" => e.encoding, "base64" => e.base64),
)

"""
    view(array; dims, spacing, origin, direction, labels, unit, select, repr,
         layout="mpr", fps=10, compare=nothing, split=50, links=nothing, embed="auto",
         toolbar=nothing)

Render `array` in a Jupyter notebook and return the widget.

`toolbar` sets the colours, icons and placement of the controls, for example
`toolbar=Dict("theme" => "stone", "position" => "left")`.
"""
function view(
        array::AbstractArray;
        dims::AbstractVector = String[],
        spacing = (1.0, 1.0, 1.0),
        origin = nothing,
        direction = nothing,
        labels::Dict = Dict(),
        unit::Dict = Dict(),
        select::Union{Nothing, Dict} = nothing,
        repr::Union{Nothing, String} = nothing,
        layout::String = "mpr",
        fps::Integer = 10,
        compare::Union{Nothing, AbstractArray} = nothing,
        split::Integer = 50,
        links::Union{Nothing, Dict} = nothing,
        embed::Union{Bool, String} = "auto",
        toolbar::Union{Nothing, AbstractDict} = nothing,
    )

    dims = String[string(d) for d in dims]
    ndims(array) - 3 == length(dims) ||
        throw(ArgumentError("array has $(ndims(array) - 3) axis/axes after (x, y, z) but dims=$dims"))

    mk = (; dims, spacing, origin, direction, labels, unit)
    primary = encode(array; embed = embed, mk...)

    config = Dict{String, Any}("primary" => _side_config(primary), "comparison" => nothing, "layout" => layout, "toolbar" => toolbar)
    sides = Dict{String, Tuple{EncodedVolume, Vector{String}}}("primary" => (primary, dims))

    if compare !== nothing
        cmp_dims = ndims(compare) - 3 == length(dims) ? dims : String[]
        cmp = encode(
            compare;
            embed = embed,
            dims = cmp_dims,
            spacing = spacing,
            origin = origin,
            direction = direction,
            labels = labels,
            unit = unit,
        )
        config["comparison"] = _side_config(cmp)
        sides["comparison"] = (cmp, cmp_dims)
    end

    state = _initial_state(
        layout,
        select,
        repr,
        fps,
        compare === nothing ? nothing : split,
        compare === nothing ? nothing : links,
    )

    return KvaderViewer(nothing, "", config, state, sides, _read_bundle())
end

end # module
