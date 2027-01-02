"""
Defaults for every later `view(...)` in this session: `Kvader.options.embed` and
`Kvader.options.keep`.
"""
Base.@kwdef mutable struct Options
    embed::Embed = "auto"
    keep::Union{Bool, String} = "browser"
end

const options = Options()

const STORED = Ref(false)

struct StoredCode end

"""
    store_code()

Store the viewer's code (1.3 MB) in the output of this cell. The notebook and its
exports then work without a network. Otherwise viewers load the code from
cdn.jsdelivr.net. Call it in a cell above the viewers.
"""
store_code() = StoredCode()

function Base.show(io::IO, ::MIME"text/html", ::StoredCode)
    STORED[] = true  # only now: this can be called without being shown
    return print(io, code_html())
end
Base.show(io::IO, ::MIME"text/plain", ::StoredCode) =
    print(io, "The code of the kvader viewers in this notebook.")

"""What `view` returns. `state` is JSON: how the viewer is set, as far as the page reports it."""
mutable struct KvaderViewer{P <: EncodedVolume, C <: Union{Nothing, EncodedVolume}}
    const primary::P
    const comparison::C
    const config::String
    const start::Start
    const keep::Union{Bool, String}
    state::String
end

is_inlined(w::KvaderViewer) = is_inlined(w.primary) && (w.comparison === nothing || is_inlined(w.comparison))
is_preview(w::KvaderViewer) = w.primary.preview
still_png(w::KvaderViewer) = still_png(w.primary, w.comparison, w.start)
keeps(w::KvaderViewer) = w.keep !== false

function title(w::KvaderViewer)
    raw = w.primary.raw
    return string("kvader viewer, ", join(size(raw), " × "), " ", eltype(raw))
end

new_id() = bytes2hex(rand(RandomDevice(), UInt8, 16))

side_json(::Nothing) = "null"
function side_json(v::EncodedVolume)
    io = IOBuffer()
    object = JSONObject(io)
    field!(object, "meta", v.meta)
    field!(object, "deliversComplex", delivers_complex(v))
    field!(object, "preview", v.preview)
    (; encoding, base64) = v
    base64 === nothing || field!(object, "embed", (; encoding, base64))
    finish!(object)
    return String(take!(io))
end

function first_state(start::Start, representation, fps::Int, compared::Bool, links)
    io = IOBuffer()
    object = JSONObject(io)
    field!(object, "version", 1)
    field!(object, "layout", start.layout)
    field!(object, "selection", start.select)
    representation === nothing || field!(object, "representation", representation)
    field!(object, "playback", (; fps, loop = "wrap"))
    if compared
        field!(object, "divider", start.split)
        links === nothing || field!(object, "links", links)
    end
    finish!(object)
    return String(take!(io))
end

"""
    kview(array; dims, spacing, origin, direction, labels, unit, select, repr,
          layout="mpr", fps=10, compare=nothing, split=50, links=nothing,
          embed="auto", exact=false, toolbar=nothing, keep="browser")

Show `array` in a notebook: Jupyter, Pluto, BonitoBook or VS Code.

`dims` names the axes after the first three, one name for each. `"time"` is the
one reserved name and arms the player. Arrays are taken in the axis order given:
nothing is transposed, reduced or combined. `select` is a place on these axes,
counted from 0 as in the viewer, such as `Dict("time" => 0)`.

Inlined real values may be rounded to 1/65534 of their range to halve the file;
`exact=true` keeps every bit.

`embed` is `"auto"`, `"preview"`, `true` or `false`: whether the samples are stored
in the notebook. Without it, `Kvader.options.embed` decides.

`toolbar` sets the colours, icons and placement of the controls, for example
`toolbar=Dict("theme" => "stone", "position" => "left")`.

`keep` is where measurements and other changes made in the viewer are stored:
`"browser"`, `"notebook"` (and the browser; only in Jupyter) or `false`. Without
it, `Kvader.options.keep` decides.
"""
function view(
        array::AbstractArray;
        dims = String[],
        spacing = (1.0, 1.0, 1.0),
        origin = nothing,
        direction = nothing,
        labels = nothing,
        unit = nothing,
        select::Union{Nothing, AbstractDict} = nothing,
        repr::Union{Nothing, String} = nothing,
        layout::String = "mpr",
        fps::Integer = 10,
        compare::Union{Nothing, AbstractArray} = nothing,
        split::Integer = 50,
        links = nothing,
        embed::Embed = options.embed,
        exact::Bool = false,
        toolbar = nothing,
        keep::Union{Bool, String} = options.keep,
    )
    embed isa Bool || embed in ("auto", "preview") ||
        throw(ArgumentError("embed is \"auto\", \"preview\", true or false, not \"$embed\""))
    keep === false || keep in ("browser", "notebook") ||
        throw(ArgumentError("keep is \"browser\", \"notebook\" or false, not $keep"))

    names = String[string(d) for d in dims]
    about = (; spacing, origin, direction, labels, unit, embed, exact)
    primary = encode(array, names; about...)
    comparison = compare === nothing ? nothing :
        encode(compare, ndims(compare) == 3 ? String[] : names; about...)

    config = string(
        "{\"primary\":", side_json(primary), ",\"comparison\":", side_json(comparison),
        ",\"layout\":", json_text(layout), ",\"toolbar\":", json_text(toolbar), "}",
    )
    start = Start(layout, places(select), repr === nothing ? "magnitude" : repr, Int(split))
    state = first_state(start, repr, Int(fps), comparison !== nothing, links)
    return KvaderViewer(primary, comparison, config, start, keep, state)
end

# `view` itself cannot be exported: `Base` has one.
const kview = view

places(::Nothing) = Dict{String, Int}()
places(select::AbstractDict) = Dict{String, Int}(string(k) => Int(v) for (k, v) in select)

# ─── the kernel's side ──────────────────────────────────────────────────────

const Answer = @NamedTuple{reply::String, bytes::Vector{UInt8}}

"""
    answer(viewer, request) -> Answer, or nothing

What the page asks (`op`), however the notebook brought it here. `reply` is JSON.
"""
function answer(w::KvaderViewer, request::AbstractDict)::Union{Nothing, Answer}
    op = get(request, "op", nothing)
    if op == "state"
        w.state = String(request["state"])
        return (; reply = "{}", bytes = UInt8[])
    end
    volume = get(request, "_target", "primary") == "primary" ? w.primary : w.comparison
    volume === nothing && return nothing
    id = Int(get(request, "_id", 0))
    op == "getMeta" && return (; reply = json_text((; _id = id, meta = raw_meta(volume))), bytes = UInt8[])
    op == "getSlab" && return (; reply = json_text((; _id = id)), bytes = slab(volume, request))
    return nothing
end

function slab(volume::EncodedVolume, request::AbstractDict)
    sel = get(request, "sel", Dict{String, Int}())
    place = Int[]
    for axis in volume.geometry.extra
        haskey(sel, axis.name) || throw(ArgumentError("missing selection for axis $(axis.name)"))
        push!(place, Int(sel[axis.name]))
    end
    z = get(request, "z", nothing)
    slices = z === nothing ? nothing : z isa Number ? (Int(z), Int(z)) : (Int(z[1]), Int(z[2]))
    representation = get(request, "repr", nothing)
    return slab_bytes(volume.raw, place; z = slices, representation = representation === nothing ? nothing : String(representation))
end

# ─── showing it ─────────────────────────────────────────────────────────────

Base.show(io::IO, ::MIME"text/plain", w::KvaderViewer) = print(io, title(w), ". Run this cell to use it.")
Base.show(io::IO, w::KvaderViewer) = print(io, title(w))

Base.show(io::IO, ::MIME"image/png", w::KvaderViewer) = (write(io, still_png(w)); nothing)

"""The HTML for one place on a page. It has its own id, as a viewer can be shown twice."""
function Base.show(io::IO, ::MIME"text/html", w::KvaderViewer)
    return print(io, notebook_html(w, new_id(), pluto_link(io, w)))
end

function notebook_html(w::KvaderViewer, id::String, link::String)
    if link == "null" && !is_inlined(w)
        return string(
            "<img src=\"data:image/png;base64,", base64encode(still_png(w)), "\" alt=\"\"><br>", title(w),
            ". Its samples are not in the notebook, and Julia cannot send them here. To use it, pass embed=true.",
        )
    end
    text = string(title(w), ". Trust this notebook, or run this cell, to use it.")
    return viewer_html(w, text; id, stored = STORED[], keep = keeps(w), link)
end

"""A JavaScript function that calls `answer`, where the page is one of Pluto's."""
function pluto_link(io::IO, w::KvaderViewer)
    is_supported_by_display(io, with_js_link) || return "null"
    return sprint(show, MIME"text/javascript"(), with_js_link(request -> pluto_answer(w, request)); context = io)
end

pluto_answer(w::KvaderViewer, request) = something(answer(w, request), (; reply = "{}", bytes = UInt8[]))

"""
    save_html(path, viewer; offline=false)

Write a page that holds the viewer and its samples. It loads the viewer's code
from cdn.jsdelivr.net, or holds that too (1.3 MB) if `offline` is set.

This needs no notebook, and can be compiled with `juliac --trim`.
"""
function save_html(path::String, w::KvaderViewer; offline::Bool = false)
    is_inlined(w) || throw(ArgumentError("the page would have no samples: pass embed=true to view()"))
    name = title(w)
    open(path, "w") do io
        print(io, "<!doctype html>\n<meta charset=\"utf-8\">\n<title>", name, "</title>\n")
        offline && print(io, "<div hidden>", code_html(), "</div>\n")
        print(io, viewer_html(w, name; id = new_id(), stored = offline, keep = keeps(w)))
    end
    return path
end
