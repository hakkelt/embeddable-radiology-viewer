using Test
using Base64
using CodecZlib
using JSON3
using Kvader

const E = Kvader  # internal module functions live in Kvader's scope

# ── helpers ────────────────────────────────────────────────────────────────
decode_f32(enc) = reinterpret(Float32, transcode(GzipDecompressor, base64decode(enc.base64)))
decode_u16(enc) = reinterpret(UInt16, transcode(GzipDecompressor, base64decode(enc.base64)))

@testset "encode: layout order" begin
    # voxel value == flat F-order index, so a stride mistake is visible
    X, Y, Z = 4, 3, 2
    A = reshape(collect(UInt16, 0:(X * Y * Z - 1)), X, Y, Z)
    enc = E.encode(A; dims = String[])
    @test enc.meta["extra"] == []
    @test enc.meta["dims"] == [4, 3, 2]
    @test enc.meta["dtype"] == "uint16"
    @test collect(decode_u16(enc)) == collect(0:(X * Y * Z - 1))
    @test enc.delivers_complex == false
end

@testset "value ranges skip what is not finite" begin
    for bad in (NaN32, Inf32, -Inf32)
        A = reshape(collect(Float32, 1:64), 4, 4, 4)
        A[2, 2, 2] = bad
        @test E.encode(A).meta["valueRanges"]["magnitude"] == Dict("lower" => 1.0, "upper" => 64.0)
        ranges = E.encode(ComplexF32.(A)).meta["valueRanges"]
        @test all(isfinite(v) for r in values(ranges) for v in values(r))
    end
    allnan = E.encode(fill(NaN32, 2, 2, 2)).meta["valueRanges"]["magnitude"]
    @test allnan == Dict("lower" => 0.0, "upper" => 1.0)
end

@testset "encode: declared extra-axis order is slowest" begin
    X, Y, Z, S0, S1 = 2, 2, 2, 3, 2
    A = reshape(collect(Float32, 0:(X * Y * Z * S0 * S1 - 1)), X, Y, Z, S0, S1)
    enc = E.encode(A; dims = ["echo", "channel"])
    @test [d["name"] for d in enc.meta["extra"]] == ["echo", "channel"]
    @test [d["size"] for d in enc.meta["extra"]] == [3, 2]
    @test collect(decode_f32(enc)) == collect(Float32, 0:(X * Y * Z * S0 * S1 - 1))
end

@testset "encode: complex is interleaved [re, im], component fastest" begin
    A = ComplexF32[1 + 10im 2 + 20im; 3 + 30im 4 + 40im]  # 2x2
    A = reshape(A, 2, 2, 1)
    enc = E.encode(A; dims = String[])
    @test enc.meta["dtype"] == "complex64"
    @test enc.delivers_complex == true
    got = collect(decode_f32(enc))
    @test got == Float32[1, 10, 3, 30, 2, 20, 4, 40]  # F-order of (re,im,x,y)
    vr = enc.meta["valueRanges"]
    @test vr["phase"]["lower"] ≈ -pi
    @test vr["phase"]["upper"] ≈ pi
    @test haskey(vr, "logMagnitude")
end

@testset "encode: embed policy" begin
    A = reshape(collect(Float32, 1:8), 2, 2, 2)
    @test E.encode(A; embed = false).base64 === nothing
    @test E.encode(A; embed = true).base64 !== nothing
    # a tiny array is well under the auto ceiling -> inlined
    @test E.encode(A; embed = "auto").base64 !== nothing
end

@testset "encode: auto says so when it does not embed" begin
    A = rand(Float32, 160, 160, 160)  # noise barely compresses: over 10 MB encoded
    enc = @test_logs (:warn, r"missing from an exported notebook") E.encode(A; embed = "auto")
    @test enc.base64 === nothing
end

@testset "encode: preview downsamples spatially" begin
    A = reshape(collect(Float32, 1:(4 * 4 * 4)), 4, 4, 4)
    enc = E.encode(A; embed = "preview", spacing = (1.0, 1.0, 3.0))
    @test enc.meta["dims"] == [2, 2, 2]
    @test enc.meta["spacing"] == [2.0, 2.0, 6.0]  # same physical size
    @test enc.base64 !== nothing
    @test enc.delivers_complex == false
end

@testset "encode: dims length mismatch is an error" begin
    A = reshape(collect(Float32, 1:8), 2, 2, 2)
    @test_throws ArgumentError E.encode(A; dims = ["time"])
end

@testset "slab_bytes: picks the right group, F-order" begin
    X, Y, Z, S0, S1 = 2, 2, 2, 3, 2
    A = reshape(collect(Float32, 0:(X * Y * Z * S0 * S1 - 1)), X, Y, Z, S0, S1)
    dims = ["echo", "channel"]
    # group index = echo + 3*channel (echo fastest)
    b = E.slab_bytes(A, Dict("echo" => 2, "channel" => 1), dims)
    vals = collect(reinterpret(Float32, b))
    voxels = X * Y * Z
    g = 2 + 3 * 1
    @test vals == collect(Float32, (g * voxels):((g + 1) * voxels - 1))
end

@testset "slab_bytes: z single and range" begin
    A = reshape(collect(Float32, 0:(4 * 3 * 2 - 1)), 4, 3, 2)
    one = collect(reinterpret(Float32, E.slab_bytes(A, Dict(), String[]; z = 1)))
    @test length(one) == 4 * 3
    @test one[1] == 12          # first voxel of z index 1
    rng = collect(reinterpret(Float32, E.slab_bytes(A, Dict(), String[]; z = (0, 1))))
    @test length(rng) == 4 * 3 * 2
end

@testset "slab_bytes: complex without/with repr" begin
    A = reshape(ComplexF32[1 + 100im, 2 + 101im, 3 + 102im, 4 + 103im], 2, 2, 1)
    raw = collect(reinterpret(Float32, E.slab_bytes(A, Dict(), String[])))
    @test raw == Float32[1, 100, 2, 101, 3, 102, 4, 103]
    mag = collect(reinterpret(Float32, E.slab_bytes(A, Dict(), String[]; repr_ = "magnitude")))
    @test mag ≈ Float32.(abs.(vec(A)))
    ph = collect(reinterpret(Float32, E.slab_bytes(A, Dict(), String[]; repr_ = "phase")))
    @test all(-pi .<= ph .<= pi)
end

@testset "slab_bytes: bad repr / missing selection" begin
    A = reshape(ComplexF32[1 + 1im], 1, 1, 1)
    @test_throws ArgumentError E.slab_bytes(A, Dict(), String[]; repr_ = "nonsense")
    B = reshape(collect(Float32, 1:2), 1, 1, 1, 2)
    @test_throws ArgumentError E.slab_bytes(B, Dict(), ["echo"])
end

@testset "view: builds config, state, sides without opening a comm" begin
    A = reshape(collect(Float32, 1:(2 * 2 * 2 * 3)), 2, 2, 2, 3)
    w = E.view(
        A;
        dims = ["echo"],
        labels = Dict("echo" => [10, 20, 30]),
        unit = Dict("echo" => "ms"),
        select = Dict("echo" => 1),
        repr = "magnitude",
        layout = "single",
        fps = 12,
        toolbar = Dict("theme" => "stone"),
    )
    @test w.comm === nothing
    @test w.config["layout"] == "single"
    @test w.config["toolbar"] == Dict("theme" => "stone")
    @test w.config["primary"]["deliversComplex"] == false
    @test w.config["comparison"] === nothing
    st = JSON3.read(w.state)
    @test st["layout"] == "single"
    @test st["selection"]["echo"] == 1
    @test st["representation"] == "magnitude"
    @test st["playback"]["fps"] == 12
    @test Set(keys(w.sides)) == Set(["primary"])
    @test occursin("kvader-viewer", w.esm) || length(w.esm) > 1000
end

@testset "view: comparison adds a second side + divider state" begin
    A = reshape(collect(Float32, 1:(2 * 2 * 2)), 2, 2, 2)
    w = E.view(A; compare = A, split = 40, links = Dict("voi" => "offset"))
    @test w.config["comparison"] !== nothing
    st = JSON3.read(w.state)
    @test st["divider"] == 40
    @test st["links"]["voi"] == "offset"
    @test Set(keys(w.sides)) == Set(["primary", "comparison"])
end

@testset "view: dims mismatch fails loudly" begin
    A = reshape(collect(Float32, 1:8), 2, 2, 2)
    @test_throws ArgumentError E.view(A; dims = ["time"])
end
