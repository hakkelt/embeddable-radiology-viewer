# Julia array -> metadata and samples for the browser.
#
# One documented layout rule, shared with `packages/core/src/model/group.ts`,
# `packages/notebook-py/_encode.py` and `packages/server/volume.py`: the flat
# sample buffer is **x fastest, then y, z, then the extra axes in declared
# order**. Julia arrays are column-major, so an array of size `(X, Y, Z, extra...)`
# already has that memory order. Complex data is interleaved `[re, im, ...]` with
# the component the very fastest axis, as `ComplexF32` is stored.
#
# Nothing is transposed, reduced or combined: the array is shown as handed.

const EMBED_WARN_BYTES = 10 * 1024 * 1024

# `embed="auto"` never inlines more than this, however well it compresses: the
# page holds the decoded samples.
const EMBED_AUTO_RAW_CEILING = 256 * 1024 * 1024

struct Axis
    name::String
    size::Int
    labels::Union{Nothing, Vector{String}}
    unit::Union{Nothing, String}
end

"""What the caller says about an array."""
struct Geometry
    spacing::NTuple{3, Float64}
    origin::Union{Nothing, NTuple{3, Float64}}
    direction::Union{Nothing, Vector{Float64}}
    extra::Vector{Axis}
end

"""`VolumeMeta` of `packages/core`."""
struct Meta
    dims::NTuple{3, Int}
    geometry::Geometry
    dtype::String
    ranges::Vector{Pair{String, NTuple{2, Float64}}}
    scale::Union{Nothing, NTuple{2, Float64}}  # slope and intercept, if packed
end

"""`raw` is what the kernel serves; `meta` and `base64` are of what the page holds."""
struct EncodedVolume{A <: AbstractArray}
    raw::A
    geometry::Geometry
    meta::Meta
    encoding::String
    base64::Union{Nothing, String}  # nothing: the samples stay in the kernel
    preview::Bool
end

delivers_complex(v::EncodedVolume) = eltype(v.raw) <: Complex
is_inlined(v::EncodedVolume) = v.base64 !== nothing
raw_meta(v::EncodedVolume) =
    v.preview || v.meta.scale !== nothing ? Meta(v.raw, v.geometry) : v.meta

function json(io::IO, axis::Axis)
    object = JSONObject(io)
    field!(object, "name", axis.name)
    field!(object, "size", axis.size)
    axis.labels === nothing || field!(object, "labels", axis.labels)
    axis.unit === nothing || field!(object, "unit", axis.unit)
    return finish!(object)
end

json(io::IO, range::NTuple{2, Float64}) = json(io, (; lower = range[1], upper = range[2]))

struct Ranges
    values::Vector{Pair{String, NTuple{2, Float64}}}
end

function json(io::IO, ranges::Ranges)
    object = JSONObject(io)
    for (name, range) in ranges.values
        field!(object, name, range)
    end
    return finish!(object)
end

function json(io::IO, meta::Meta)
    object = JSONObject(io)
    field!(object, "dims", meta.dims)
    field!(object, "spacing", meta.geometry.spacing)
    field!(object, "extra", meta.geometry.extra)
    field!(object, "dtype", meta.dtype)
    field!(object, "valueRanges", Ranges(meta.ranges))
    (; origin, direction) = meta.geometry
    origin === nothing || field!(object, "origin", origin)
    direction === nothing || field!(object, "direction", direction)
    if meta.scale !== nothing
        field!(object, "slope", meta.scale[1])
        field!(object, "intercept", meta.scale[2])
    end
    return finish!(object)
end

# ─── types ──────────────────────────────────────────────────────────────────

wire_type(::Type{T}) where {T <: Union{UInt8, Int16, UInt16}} = T
wire_type(::Type{Bool}) = UInt8
wire_type(::Type{Int8}) = Int16
wire_type(::Type{<:Real}) = Float32
wire_type(::Type{<:Complex}) = ComplexF32
wire_type(::Type{T}) where {T} =
    throw(ArgumentError("the values must be real or complex numbers, not $T"))

wire_name(::Type{UInt8}) = "uint8"
wire_name(::Type{Int16}) = "int16"
wire_name(::Type{UInt16}) = "uint16"
wire_name(::Type{Float32}) = "float32"
wire_name(::Type{ComplexF32}) = "complex64"

meta_name(::Type{T}) where {T} = wire_name(wire_type(T))
meta_name(::Type{<:Complex{<:Union{Float64, Integer}}}) = "complex128"

function wire_bytes(A::AbstractArray, ::Type{W}) where {W}
    io = IOBuffer(; sizehint = length(A) * sizeof(W))
    write(io, convert(Array{W}, A))
    return take!(io)
end

# ─── metadata ───────────────────────────────────────────────────────────────

lookup(::Nothing, ::String) = nothing
lookup(named::AbstractDict, name::String) = get(named, name, nothing)
texts(::Nothing) = nothing
texts(values) = String[string(v) for v in values]
text(::Nothing) = nothing
text(value) = string(value)
triple(::Nothing) = nothing
triple(v) = (Float64(v[1]), Float64(v[2]), Float64(v[3]))

function check_dims(size::Dims, dims::Vector{String})
    length(size) < 3 &&
        throw(ArgumentError("a volume has at least 3 dimensions (x, y, z), not $(length(size))"))
    length(size) - 3 == length(dims) || throw(
        ArgumentError(
            "dims has $(length(dims)) name(s) but the array has $(length(size) - 3) axis/axes after (x, y, z)",
        ),
    )
    return
end

function Geometry(
        size::Dims, dims::Vector{String};
        spacing = (1.0, 1.0, 1.0), origin = nothing, direction = nothing, labels = nothing, unit = nothing,
    )
    check_dims(size, dims)
    extra = Axis[]
    for (i, name) in enumerate(dims)
        names = texts(lookup(labels, name))
        names === nothing || length(names) == size[3 + i] ||
            throw(ArgumentError("labels[$name] has $(length(names)) entries, the axis has $(size[3 + i])"))
        push!(extra, Axis(name, size[3 + i], names, text(lookup(unit, name))))
    end
    directions = direction === nothing ? nothing : Float64[d for d in direction]
    return Geometry(triple(spacing), triple(origin), directions, extra)
end

# Smallest and largest value, as a window that can be displayed. NaN and infinity
# are skipped: one masked voxel must not cost the rest of the volume its window.
function finite_range(f, A::AbstractArray)
    lo, hi = Inf, -Inf
    for a in A
        v = Float64(f(a))
        isfinite(v) || continue
        lo = min(lo, v)
        hi = max(hi, v)
    end
    lo > hi && return (0.0, 1.0)
    return (lo, hi > lo ? hi : lo + 1.0)
end

value_ranges(A::AbstractArray) = ["magnitude" => finite_range(identity, A)]
value_ranges(A::AbstractArray{<:Complex}) = [
    "magnitude" => finite_range(abs, A),
    "phase" => (-Float64(pi), Float64(pi)),
    "real" => finite_range(real, A),
    "imaginary" => finite_range(imag, A),
    "logMagnitude" => finite_range(log1p ∘ abs, A),
]

Meta(A::AbstractArray, geometry::Geometry) =
    Meta((size(A, 1), size(A, 2), size(A, 3)), geometry, meta_name(eltype(A)), value_ranges(A), nothing)

# ─── packing ────────────────────────────────────────────────────────────────

# The narrowest tenth of the samples must span this many steps to be packed.
const MIN_STEPS = 32

const Packed = Tuple{Array{UInt16}, Float64, Float64}

"""
    pack_uint16(A) -> (samples, slope, intercept), or nothing to leave it as it is

Whole numbers are packed only when that is exact: they may be labels. Other
values are rounded to 1/65534 of the full range, and only if that is fine enough
for the values that are there. One hot pixel can stretch the range until
everything else falls on a handful of steps, and it would show.
"""
pack_uint16(::AbstractArray) = nothing

function pack_uint16(A::AbstractArray{<:Union{Int32, UInt32, Int64, UInt64}})
    isempty(A) && return nothing
    return pack_whole(A, extrema(A)...)
end

function pack_uint16(A::AbstractArray{<:Union{Float32, Float64}})
    isempty(A) && return nothing
    lo, hi = extrema(A)
    isfinite(lo) && isfinite(hi) || return nothing
    return all(isinteger, A) ? pack_whole(A, lo, hi) : pack_rounded(A, Float64(lo), Float64(hi))
end

function pack_whole(A::AbstractArray, lo, hi)
    low, high = Float64(lo), Float64(hi)
    high - low > 65535 && return nothing
    max(abs(low), abs(high)) > 2.0^53 && return nothing
    return (UInt16[UInt16(a - lo) for a in A], 1.0, low)
end

function pack_rounded(A::AbstractArray, lo::Float64, hi::Float64)
    step = (hi - lo) / 65534
    isfinite(step) && step > 0 || return nothing
    fine_enough(A, lo, step) || return nothing
    # The origin is a whole number of steps from zero, so zero stays exactly zero.
    first = floor(lo / step)
    samples = UInt16[round(UInt16, clamp(Float64(a) / step - first, 0.0, 65535.0)) for a in A]
    return (samples, step, first * step)
end

# An even sample is enough to see how the values are spread. Background is left
# out: a constant loses nothing.
function fine_enough(A::AbstractArray, lo::Float64, step::Float64)
    values = Float64[]
    for (i, a) in enumerate(A)
        i % max(1, length(A) ÷ 1_000_000) == 0 || continue
        a == 0 || a == lo || push!(values, Float64(a))
    end
    length(values) < 100 && return false
    sort!(values)
    tenths = [quantile_sorted(values, i / 10) for i in 0:10]
    return all(tenths[i + 1] - tenths[i] >= MIN_STEPS * step for i in 1:10)
end

function quantile_sorted(values::Vector{Float64}, q::Float64)
    place = 1 + (length(values) - 1) * q
    i = clamp(floor(Int, place), 1, length(values) - 1)
    return values[i] + (place - i) * (values[i + 1] - values[i])
end

# ─── inlining ───────────────────────────────────────────────────────────────

function warn_not_embedded(nbytes::Int, kind::String)
    return @warn "volume not embedded: $(megabytes(nbytes)) MB ($kind) is over the automatic limit. " *
        "It is served from the kernel and will be missing from an exported notebook. Pass embed=true to " *
        "include it anyway, embed=\"preview\" to include a downsampled copy, or embed=false to silence this."
end

megabytes(nbytes::Int) = round(nbytes / 1.0e6; digits = 1)

const Embed = Union{Bool, String}

"""
    encode(A, dims=String[]; embed="auto", exact=false, kwargs...) -> EncodedVolume

`embed` is `"auto"`, `true`, `false` or `"preview"`. Inlined samples are packed
where `pack_uint16` allows it, unless `exact` is set. The kernel always serves the
array itself.
"""
function encode(
        A::AbstractArray, dims::Vector{String} = String[];
        embed::Embed = "auto", exact::Bool = false, kwargs...,
    )
    Base.require_one_based_indexing(A)
    geometry = Geometry(size(A), dims; kwargs...)
    embed == "preview" && return encode_preview(A, geometry, exact)

    meta = Meta(A, geometry)
    wire = wire_type(eltype(A))
    in_kernel = EncodedVolume(A, geometry, meta, "", nothing, false)
    embed === false && return in_kernel

    raw_nbytes = length(A) * sizeof(wire)
    if embed == "auto" && raw_nbytes > EMBED_AUTO_RAW_CEILING
        warn_not_embedded(raw_nbytes, "uncompressed")
        return in_kernel
    end
    inlined = inline(A, A, geometry, meta, exact, false)
    nbytes = length(something(inlined.base64, "")) ÷ 4 * 3
    nbytes > EMBED_WARN_BYTES || return inlined
    if embed == "auto"
        warn_not_embedded(nbytes, "gzip-encoded")
        return in_kernel
    end
    @warn "embedding $(megabytes(nbytes)) MB (gzip-encoded) into the notebook; " *
        "the file will carry every sample. Use embed=\"preview\" or embed=false to avoid this."
    return inlined
end

"""Every spatial axis at half resolution; the kernel keeps the full array."""
function encode_preview(A::AbstractArray{T, N}, geometry::Geometry, exact::Bool) where {T, N}
    small = A[ntuple(i -> i <= 3 ? (1:2:size(A, i)) : (1:size(A, i)), Val(N))...]
    # Half the voxels at twice the spacing: the volume keeps its physical size.
    (; spacing, origin, direction, extra) = geometry
    coarse = Geometry(2 .* spacing, origin, direction, extra)
    return inline(small, A, geometry, Meta(small, coarse), exact, true)
end

function inline(shown::AbstractArray, raw::AbstractArray, geometry::Geometry, meta::Meta, exact::Bool, preview::Bool)
    packed = exact ? nothing : pack_uint16(shown)
    if packed === nothing
        wire = wire_type(eltype(shown))
        return EncodedVolume(raw, geometry, meta, "gzip-$(wire_name(wire))", gzip64(wire_bytes(shown, wire)), preview)
    end
    samples, slope, intercept = packed
    scaled = Meta(meta.dims, meta.geometry, "uint16", meta.ranges, (slope, intercept))
    return EncodedVolume(raw, geometry, scaled, "gzip-uint16", gzip64(wire_bytes(samples, UInt16)), preview)
end

gzip64(bytes::Vector{UInt8}) = base64encode(transcode(GzipCompressor, bytes))

# ─── slices from the kernel (as `slab_bytes` of notebook-py) ─────────────────

project(a::Real, ::String) = Float32(a)
function project(a::Complex, name::String)
    name == "magnitude" && return Float32(abs(a))
    name == "real" && return Float32(real(a))
    name == "imaginary" && return Float32(imag(a))
    name == "phase" && return Float32(angle(a))
    name == "logMagnitude" && return Float32(log1p(abs(a)))
    throw(ArgumentError("unknown representation: $name"))
end

"""The 3D volume at a place on the extra axes, counted from 0."""
volume_at(A::AbstractArray{T, N}, place::Vector{Int}) where {T, N} =
    Base.view(A, :, :, :, ntuple(i -> place[i] + 1, Val(N - 3))...)

"""
    slab_bytes(A, place; z=nothing, representation=nothing) -> Vector{UInt8}

One 3D volume, or its slices `z = (first, last)`: float32 for a real volume,
interleaved `[re, im]` float32 for a complex one served without a representation.
Everything is counted from 0, as in the browser.
"""
function slab_bytes(
        A::AbstractArray, place::Vector{Int};
        z::Union{Nothing, NTuple{2, Int}} = nothing, representation::Union{Nothing, String} = nothing,
    )
    slices = z === nothing ? (1:size(A, 3)) : ((z[1] + 1):(z[2] + 1))
    block = Base.view(volume_at(A, place), :, :, slices)
    representation === nothing && return wire_bytes(block, eltype(A) <: Complex ? ComplexF32 : Float32)
    return wire_bytes(project.(block, representation), Float32)
end
