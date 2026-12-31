# Julia array -> (VolumeMeta, inline payload) for the frontend.
#
# One documented layout rule, shared with `packages/core/src/model/group.ts`,
# `packages/notebook-py/_encode.py` and `packages/server/volume.py`: the flat
# sample buffer is **x fastest, then y, z, then the extra axes in declared
# order**. Julia arrays are column-major, so an array shaped `(X, Y, Z, extra...)`
# already has that memory order — `vec(A)` is the buffer. Complex data is
# interleaved `[re, im, ...]` with the component the very fastest axis, which is
# exactly `reinterpret(Float32, vec(ComplexF32.(A)))`.
#
# Nothing is transposed, reduced, or combined: `view()` displays the array as
# handed.

const EMBED_WARN_BYTES = 10 * 1024 * 1024
const EMBED_AUTO_RAW_CEILING = 256 * 1024 * 1024

const _REAL_WIRE = Dict(
    UInt8 => ("uint8", "uint8"),
    Int16 => ("int16", "int16"),
    UInt16 => ("uint16", "uint16"),
    Float32 => ("float32", "float32"),
)

struct EncodedVolume
    meta::Dict{String, Any}
    encoding::Union{String, Nothing}   # e.g. "gzip-uint16"; nothing when kernel-only
    base64::Union{String, Nothing}
    delivers_complex::Bool
    raw::AbstractArray                 # kept for the kernel-mode slab server
    dims::Vector{String}
end

_iscomplex(A::AbstractArray{<:Complex}) = true
_iscomplex(A::AbstractArray) = false

function _wire_eltype(A::AbstractArray)
    _iscomplex(A) && return (Float32, "complex64", "complex64", true)
    et = eltype(A)
    if haskey(_REAL_WIRE, et)
        name, stem = _REAL_WIRE[et]
        return (et, name, stem, false)
    end
    # widen anything else (Int32/Int64/Float64/Bool/...) to float32 on the wire
    return (Float32, "float32", "float32", false)
end

function _spatial_and_extra(sz::NTuple{N, Int}, dims::Vector{String}) where {N}
    N < 3 && throw(ArgumentError("volume needs at least 3 dimensions (x, y, z); got size $sz"))
    n_extra = N - 3
    length(dims) == n_extra || throw(
        ArgumentError(
            "dims has $(length(dims)) name(s) but the array has $n_extra axis/axes beyond (x, y, z)",
        ),
    )
    return sz[1:3], collect(zip(dims, sz[4:end]))
end

function _flatten(A::AbstractArray, is_complex::Bool, wire::Type)::Vector{UInt8}
    if is_complex
        c = ComplexF32.(A)
        return reinterpret(UInt8, vec(collect(reinterpret(Float32, vec(c))))) |> collect
    end
    return reinterpret(UInt8, vec(convert(Array{wire}, A))) |> collect
end

# Smallest and largest value, as a window that can be displayed. NaN and infinity
# are skipped: one masked voxel must not cost the rest of the volume its window.
function _finite_range(values)
    lo, hi = Inf, -Inf
    for v in values
        isfinite(v) || continue
        lo = min(lo, Float64(v))
        hi = max(hi, Float64(v))
    end
    lo > hi && return Dict("lower" => 0.0, "upper" => 1.0)
    return Dict("lower" => lo, "upper" => hi > lo ? hi : lo + 1.0)
end

function _value_ranges(A::AbstractArray, is_complex::Bool)
    is_complex || return Dict("magnitude" => _finite_range(A))
    mag = abs.(A)
    return Dict(
        "magnitude" => _finite_range(mag),
        "phase" => Dict("lower" => -Float64(pi), "upper" => Float64(pi)),
        "real" => _finite_range(real(A)),
        "imaginary" => _finite_range(imag(A)),
        "logMagnitude" => _finite_range(log1p.(mag)),
    )
end

function _extra_axis(name::String, sz::Int, labels::Dict, unit::Dict)
    entry = Dict{String, Any}("name" => name, "size" => sz)
    if haskey(labels, name)
        length(labels[name]) == sz ||
            throw(ArgumentError("labels[$name] has $(length(labels[name])) entries, axis has $sz"))
        entry["labels"] = String[string(v) for v in labels[name]]
    end
    haskey(unit, name) && (entry["unit"] = string(unit[name]))
    return entry
end

function build_meta(
        A::AbstractArray;
        dims::Vector{String} = String[],
        spacing = (1.0, 1.0, 1.0),
        origin = nothing,
        direction = nothing,
        labels::Dict = Dict(),
        unit::Dict = Dict(),
    )

    is_complex = _iscomplex(A)
    (x, y, z), extra_pairs = _spatial_and_extra(size(A), dims)
    _, meta_dtype, _, _ = _wire_eltype(A)
    if is_complex
        meta_dtype = eltype(A) == ComplexF32 ? "complex64" : "complex128"
    end

    extra = [_extra_axis(name, sz, labels, unit) for (name, sz) in extra_pairs]

    meta = Dict{String, Any}(
        "dims" => [Int(x), Int(y), Int(z)],
        "spacing" => Float64[Float64(s) for s in spacing],
        "extra" => extra,
        "dtype" => meta_dtype,
        "valueRanges" => _value_ranges(A, is_complex),
    )
    origin === nothing || (meta["origin"] = Float64[Float64(v) for v in origin])
    direction === nothing || (meta["direction"] = Float64[Float64(v) for v in direction])
    return meta, is_complex
end

function _warn_not_embedded(nbytes, kind)
    return @warn "volume not embedded: $(round(nbytes / 1.0e6; digits = 1)) MB ($kind) is over the automatic limit. " *
        "It is served from the kernel and will be missing from an exported notebook. Pass embed=true to " *
        "include it anyway, embed=\"preview\" to include a downsampled copy, or embed=false to silence this."
end

"""
    encode(A; embed="auto", dims=String[], kwargs...) -> EncodedVolume

`embed` is `"auto"` | `true` | `false` | `"preview"`.
"""
function encode(
        A::AbstractArray;
        embed::Union{Bool, String} = "auto",
        dims::Vector{String} = String[],
        spacing = (1.0, 1.0, 1.0),
        kwargs...,
    )

    embed == "preview" && return _encode_preview(A; dims, spacing, kwargs...)

    meta, is_complex = build_meta(A; dims, spacing, kwargs...)
    wire, _, stem, delivers_complex = _wire_eltype(A)
    kernel_only = EncodedVolume(meta, nothing, nothing, delivers_complex, A, dims)
    embed === false && return kernel_only

    raw_nbytes = length(A) * (is_complex ? 8 : sizeof(wire))
    if embed == "auto" && raw_nbytes > EMBED_AUTO_RAW_CEILING
        _warn_not_embedded(raw_nbytes, "uncompressed")
        return kernel_only
    end

    blob = transcode(GzipCompressor, _flatten(A, is_complex, wire))
    if length(blob) > EMBED_WARN_BYTES
        if embed == "auto"
            _warn_not_embedded(length(blob), "gzip-encoded")
            return kernel_only
        end
        @warn "embedding $(round(length(blob) / 1.0e6; digits = 1)) MB (gzip-encoded) into the notebook; " *
            "the file will carry every sample. Use embed=\"preview\" or embed=false to avoid this."
    end
    return EncodedVolume(meta, "gzip-$stem", base64encode(blob), delivers_complex, A, dims)
end

function _encode_preview(A::AbstractArray; dims::Vector{String}, spacing, kwargs...)
    idx = (ntuple(i -> 1:2:size(A, i), 3)..., ntuple(_ -> Colon(), ndims(A) - 3)...)
    small = A[idx...]
    # Half the voxels at twice the spacing: the volume keeps its physical size.
    meta, is_complex = build_meta(small; dims, spacing = 2 .* Tuple(spacing), kwargs...)
    wire, _, stem, delivers_complex = _wire_eltype(small)
    blob = transcode(GzipCompressor, _flatten(small, is_complex, wire))
    return EncodedVolume(meta, "gzip-$stem", base64encode(blob), delivers_complex, A, dims)
end

# ─── kernel-mode slab server (mirrors notebook-py `slab_bytes`) ──────────────

function _project(block::AbstractArray, repr_::String)
    repr_ == "real" && return real(block)
    repr_ == "imaginary" && return imag(block)
    repr_ == "magnitude" && return abs.(block)
    repr_ == "logMagnitude" && return log1p.(abs.(block))
    repr_ == "phase" && return angle.(block)
    throw(ArgumentError("unknown representation: $repr_"))
end

"""
    slab_bytes(A, sel, dims; z=nothing, repr_=nothing) -> Vector{UInt8}

One 3D volume (or z slice/range) at `sel`, F-order little-endian bytes:
float32 for a real volume, interleaved `[re, im]` float32 for a complex one
served without `repr_`.
"""
function slab_bytes(
        A::AbstractArray,
        sel::AbstractDict,
        dims::Vector{String};
        z = nothing,
        repr_ = nothing,
    )::Vector{UInt8}

    idx = Any[Colon(), Colon(), Colon()]
    for name in dims
        haskey(sel, name) || throw(ArgumentError("missing selection for axis $name"))
        i = Int(sel[name])
        push!(idx, i + 1)  # 0-based on the wire, 1-based in Julia
    end
    block = A[idx...]  # (X, Y, Z)

    if z !== nothing
        if z isa AbstractVector || z isa Tuple
            block = block[:, :, (Int(z[1]) + 1):(Int(z[2]) + 1)]
        else
            block = block[:, :, (Int(z) + 1):(Int(z) + 1)]
        end
    end

    if eltype(block) <: Complex
        if repr_ === nothing
            c = ComplexF32.(block)
            return collect(reinterpret(UInt8, collect(reinterpret(Float32, vec(c)))))
        end
        block = _project(block, String(repr_))
    end
    return collect(reinterpret(UInt8, vec(convert(Array{Float32}, block))))
end
