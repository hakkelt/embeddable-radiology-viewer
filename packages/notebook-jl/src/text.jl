# JSON and base64, without dynamic dispatch, so that `juliac --trim` can compile
# them. That rules out JSON packages, and the standard library's Base64.

function base64encode(bytes::Vector{UInt8})
    digits = codeunits("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")
    n = length(bytes)
    out = Vector{UInt8}(undef, 4 * cld(n, 3))
    at(i) = i <= n ? UInt32(bytes[i]) : UInt32(0)
    for group in 1:cld(n, 3)
        i = 3 * (group - 1) + 1
        bits = at(i) << 16 | at(i + 1) << 8 | at(i + 2)
        for k in 1:4
            # The last group says with "=" how many bytes it lacks.
            lacks = i + k - 2 > n
            out[4 * (group - 1) + k] = lacks ? UInt8('=') : digits[(bits >> (24 - 6k) & 0x3f) + 1]
        end
    end
    return String(out)
end

json(io::IO, ::Nothing) = print(io, "null")
json(io::IO, x::Union{Bool, Integer}) = print(io, x)
json(io::IO, x::Real) = json(io, Float64(x))
json(io::IO, x::Float64) = isfinite(x) ? print(io, x) : print(io, "null")
json(io::IO, x::Symbol) = json(io, String(x))

function json(io::IO, x::AbstractString)
    print(io, '"')
    for c in String(x)::String
        if c == '"' || c == '\\'
            print(io, '\\', c)
        elseif c < ' ' || c == '<'  # "<", so that no text can end a script that holds it
            print(io, "\\u", string(UInt32(c); base = 16, pad = 4))
        else
            print(io, c)
        end
    end
    return print(io, '"')
end

function json(io::IO, x::Union{AbstractVector, Tuple})
    print(io, '[')
    first = true
    for v in x
        first || print(io, ',')
        first = false
        json(io, v)
    end
    return print(io, ']')
end

function json(io::IO, x::AbstractDict)
    object = JSONObject(io)
    for (k, v) in x
        field!(object, string(k), v)
    end
    return finish!(object)
end

function json(io::IO, x::NamedTuple)
    object = JSONObject(io)
    map((k, v) -> (field!(object, String(k), v); nothing), keys(x), values(x))
    return finish!(object)
end

"""Writes an object field by field, each of its own type."""
mutable struct JSONObject{I <: IO}
    const io::I
    empty::Bool
end

JSONObject(io::IO) = (print(io, '{'); JSONObject(io, true))

function field!(object::JSONObject, name::String, value)
    object.empty || print(object.io, ',')
    object.empty = false
    json(object.io, name)
    print(object.io, ':')
    json(object.io, value)
    return
end

finish!(object::JSONObject) = print(object.io, '}')

function json_text(x)
    io = IOBuffer()
    json(io, x)
    return String(take!(io))
end
