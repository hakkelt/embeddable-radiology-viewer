# A still picture of the first view, for pages that run no scripts, such as GitHub.

const PANE = 256  # pixels

# Of each view: the axis it cuts, those to the right and down, and whether down is upwards.
const VIEWS = ((3, 1, 2, false), (2, 1, 3, true), (1, 2, 3, true))

"""The state a viewer starts with, as far as the still picture shows it."""
struct Start
    layout::String
    select::Dict{String, Int}
    representation::String
    split::Int
end

function crc32(bytes::Vector{UInt8})::UInt32
    crc = 0xffffffff
    for byte in bytes
        crc ⊻= byte
        for _ in 1:8
            crc = (crc >> 1) ⊻ (0xedb88320 * (crc & 0x01))
        end
    end
    return ~crc
end

function png_chunk(io::IO, name::String, data::Vector{UInt8})
    named = vcat(Vector{UInt8}(codeunits(name)), data)
    write(io, hton(UInt32(length(data))))
    write(io, named)
    return write(io, hton(crc32(named)))
end

"""8-bit grey; `pixels[column, row]`, rows from the top."""
function png(pixels::Matrix{UInt8})
    width, height = size(pixels)
    rows = vcat(zeros(UInt8, 1, height), pixels)
    header = IOBuffer()
    write(header, hton(UInt32(width)))
    write(header, hton(UInt32(height)))
    write(header, UInt8[8, 0, 0, 0, 0])
    io = IOBuffer()
    write(io, UInt8[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    png_chunk(io, "IHDR", take!(header))
    png_chunk(io, "IDAT", transcode(ZlibCompressor, vec(rows)))
    png_chunk(io, "IEND", UInt8[])
    return take!(io)
end

"""What one picture shows: a volume at a place on the extra axes, and its window."""
struct Scene{B <: AbstractArray}
    block::B
    extent::NTuple{3, Float64}
    representation::String
    window::NTuple{2, Float64}
end

function Scene(volume::EncodedVolume, start::Start)
    place = Int[clamp(get(start.select, a.name, 0), 0, a.size - 1) for a in volume.geometry.extra]
    block = volume_at(volume.raw, place)
    wanted = eltype(block) <: Complex ? start.representation : "magnitude"
    ranges = volume.meta.ranges
    i = something(findfirst(r -> first(r) == wanted, ranges), 1)
    return Scene(block, size(block) .* volume.geometry.spacing, wanted, last(ranges[i]))
end

function grey(scene::Scene, place::NTuple{3, Int})
    low, high = scene.window
    value = 255 * (project(scene.block[place...], scene.representation) - low) / (high - low)
    return isnan(value) ? 0x00 : floor(UInt8, clamp(value, 0, 255))
end

"""Draw the middle slice of one plane into a square of the picture."""
function draw_pane!(square::AbstractMatrix{UInt8}, scene::Scene, (cut, right, down, upwards))
    sizes = size(scene.block)
    scale = PANE / maximum(scene.extent)
    width, height = (max(1, round(Int, scene.extent[a] * scale)) for a in (right, down))
    left, top = (PANE - width) ÷ 2, (PANE - height) ÷ 2
    middle = sizes[cut] ÷ 2 + 1
    for y in 0:(height - 1), x in 0:(width - 1)
        column = x * sizes[right] ÷ width + 1
        row = y * sizes[down] ÷ height + 1
        upwards && (row = sizes[down] + 1 - row)
        place = cut == 3 ? (column, row, middle) : cut == 2 ? (column, middle, row) : (middle, column, row)
        square[left + x + 1, top + y + 1] = grey(scene, place)
    end
    return
end

"""The middle slice of each plane, side by side."""
function panes(volume::EncodedVolume, start::Start, views::Int)
    scene = Scene(volume, start)
    picture = zeros(UInt8, PANE * views, PANE)
    for i in 1:views
        draw_pane!(Base.view(picture, ((i - 1) * PANE + 1):(i * PANE), :), scene, VIEWS[i])
    end
    return picture
end

function still_png(primary::EncodedVolume, comparison::Union{Nothing, EncodedVolume}, start::Start)
    views = start.layout == "single" ? 1 : 3
    picture = panes(primary, start, views)
    if comparison !== nothing
        other = panes(comparison, start, views)
        for x in axes(picture, 1)
            (x - 1) % PANE >= PANE * start.split / 100 && (picture[x, :] = other[x, :])
        end
    end
    return png(picture)
end
