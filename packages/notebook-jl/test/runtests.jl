using Base64: base64decode, base64encode
using CodecZlib: GzipDecompressor, ZlibDecompressor, transcode
using IJulia: IJulia
using JSON: JSON
using Kvader: Kvader, kview
using Test: @test, @test_logs, @test_throws, @testset

samples(T, v) = collect(reinterpret(T, transcode(GzipDecompressor, base64decode(v.base64))))
parsed(x) = JSON.parse(Kvader.json_text(x))
counting(T, size...) = reshape(collect(T, 0:(prod(size) - 1)), size...)  # a stride mistake shows
ask(w; request...) = Kvader.answer(w, Dict{String, Any}(string(k) => v for (k, v) in pairs(request)))

@testset "json" begin
    text = "quote \" back \\ line \n é </script>"
    @test !occursin('<', Kvader.json_text(text))
    @test parsed(text) == text
    @test parsed((; a = 1, b = [1.5, NaN], c = nothing, d = Dict("e" => (true, :f)))) ==
        Dict("a" => 1, "b" => [1.5, nothing], "c" => nothing, "d" => Dict("e" => [true, "f"]))
    @test parsed((;)) == Dict()
    @test parsed(Float32(1.0e10)) == 1.0e10
end

@testset "base64" begin
    for n in (0, 1, 2, 3, 4, 100)
        bytes = rand(UInt8, n)
        @test Kvader.base64encode(bytes) == base64encode(bytes)
    end
end

@testset "samples" begin
    @testset "x is fastest, extra axes follow in the order given" begin
        v = Kvader.encode(counting(UInt16, 4, 3, 2))
        @test samples(UInt16, v) == 0:23
        meta = parsed(v.meta)
        @test meta["dims"] == [4, 3, 2]
        @test meta["dtype"] == "uint16"
        @test meta["extra"] == []

        v = Kvader.encode(counting(Float32, 2, 2, 2, 3, 2), ["echo", "channel"]; exact = true)
        @test samples(Float32, v) == 0:47
        @test [(a["name"], a["size"]) for a in parsed(v.meta)["extra"]] == [("echo", 3), ("channel", 2)]
    end
    @testset "complex is [re, im], component fastest" begin
        v = Kvader.encode(reshape(ComplexF32[1 + 10im 2 + 20im; 3 + 30im 4 + 40im], 2, 2, 1))
        @test samples(Float32, v) == [1, 10, 3, 30, 2, 20, 4, 40]
        @test Kvader.delivers_complex(v)
        @test parsed(v.meta)["dtype"] == "complex64"
        @test Set(keys(parsed(v.meta)["valueRanges"])) == Set(["magnitude", "phase", "real", "imaginary", "logMagnitude"])
        @test parsed(Kvader.encode(ones(ComplexF64, 2, 2, 2)).meta)["dtype"] == "complex128"
    end
    @testset "$T is sent as $name" for (T, W, name) in (
            (UInt8, UInt8, "uint8"), (Int16, Int16, "int16"), (UInt16, UInt16, "uint16"), (Float32, Float32, "float32"),
            (Int8, Int16, "int16"), (Bool, UInt8, "uint8"), (Float16, Float32, "float32"), (Float64, Float32, "float32"),
            (Int64, Float32, "float32"), (Rational{Int}, Float32, "float32"),
        )
        A = T[x == y for x in 1:3, y in 1:2, z in 1:2]
        v = Kvader.encode(A; exact = true)
        @test v.encoding == "gzip-$name"
        @test parsed(v.meta)["dtype"] == name
        @test samples(W, v) == vec(A)
    end
    @testset "views and ranges are arrays too" begin
        A = counting(UInt16, 4, 4, 4)
        @test samples(UInt16, Kvader.encode(Base.view(A, 1:2, :, 2:3))) == vec(A[1:2, :, 2:3])
    end
    @testset "what cannot be shown" begin
        @test_throws "real or complex" Kvader.encode(fill("a", 2, 2, 2))
        @test_throws "at least 3" Kvader.encode(ones(2, 2))
        @test_throws "0 name(s) but the array has 1" Kvader.view(ones(2, 2, 2, 2))
        @test_throws "has 1 entries" Kvader.view(ones(2, 2, 2, 2); dims = ["t"], labels = Dict("t" => [1]))
    end
end

@testset "windows skip what is not finite" begin
    for bad in (NaN32, Inf32, -Inf32)
        A = reshape(collect(Float32, 1:64), 4, 4, 4)
        A[2, 2, 2] = bad
        @test Kvader.value_ranges(A) == ["magnitude" => (1.0, 64.0)]
        @test all(all(isfinite, r) for (_, r) in Kvader.value_ranges(ComplexF32.(A)))
    end
    @test Kvader.value_ranges(fill(NaN32, 2, 2, 2)) == ["magnitude" => (0.0, 1.0)]
end

@testset "packing to uint16" begin
    unpack((samples, slope, intercept)) = samples .* slope .+ intercept
    smooth = Float32[sin(x / 9) * y + z for x in 1:20, y in 1:20, z in 1:9]
    @test maximum(abs, unpack(Kvader.pack_uint16(smooth)) .- smooth) <= (maximum(smooth) - minimum(smooth)) / 65534
    # Labels stay exact, and zero stays zero.
    labels = rand(Int64[-3, 0, 60000], 5, 5, 5)
    @test unpack(Kvader.pack_uint16(labels)) == labels
    @test unpack(Kvader.pack_uint16(Float64.(labels))) == labels
    smooth[1] = 0
    @test unpack(Kvader.pack_uint16(smooth))[1] == 0
    # Not where it would be coarse, wrong, or of no use.
    hot = copy(smooth)
    hot[7] = 1.0f9
    wide = [0, 70000, 1]
    for A in (hot, reshape(wide, 3, 1, 1), fill(NaN32, 3, 3, 3), fill(0.5, 3, 3, 3), rand(Float16, 9, 9, 9), ones(ComplexF32, 2, 2, 2))
        @test Kvader.pack_uint16(A) === nothing
    end
    v = Kvader.encode(smooth)
    @test v.encoding == "gzip-uint16"
    @test parsed(v.meta)["slope"] > 0
    @test !haskey(parsed(Kvader.raw_meta(v)), "slope")
    @test Kvader.encode(smooth; exact = true).encoding == "gzip-float32"
end

@testset "what is inlined" begin
    A = counting(Float32, 4, 4, 4)
    @test !Kvader.is_inlined(Kvader.encode(A; embed = false))
    @test Kvader.is_inlined(Kvader.encode(A; embed = true))
    @test Kvader.is_inlined(Kvader.encode(A; embed = "auto"))
    noise = rand(Float32, 160, 160, 160)  # barely compresses: over 10 MB encoded
    v = @test_logs (:warn, r"missing from an exported notebook") Kvader.encode(noise; exact = true)
    @test !Kvader.is_inlined(v)

    v = Kvader.encode(A; embed = "preview", spacing = (1, 1, 3))
    meta, full = parsed(v.meta), parsed(Kvader.raw_meta(v))
    @test (meta["dims"], meta["spacing"]) == ([2, 2, 2], [2, 2, 6])  # the same size in space
    @test (full["dims"], full["spacing"]) == ([4, 4, 4], [1, 1, 3])
end

@testset "slices from the kernel" begin
    floats(a) = collect(reinterpret(Float32, a.bytes))
    A = counting(Float32, 2, 2, 2, 3, 2)
    w = Kvader.view(A; dims = ["echo", "channel"], embed = false)
    sel = Dict{String, Any}("echo" => 2, "channel" => 1)
    @test floats(ask(w; op = "getSlab", _id = 7, sel)) == 40:47  # group 2 + 3 * 1
    @test JSON.parse(ask(w; op = "getSlab", _id = 7, sel).reply) == Dict("_id" => 7)
    @test floats(ask(w; op = "getSlab", sel, z = 1)) == 44:47
    @test floats(ask(w; op = "getSlab", sel, z = Any[0, 1])) == 40:47
    @test_throws "missing selection" ask(w; op = "getSlab", sel = Dict("echo" => 0))
    @test JSON.parse(ask(w; op = "getMeta", _id = 1).reply)["meta"]["dims"] == [2, 2, 2]
    @test ask(w; op = "nothing we know") === nothing
    @test ask(w; op = "getMeta", _target = "comparison") === nothing

    C = reshape(ComplexF32[1 + 100im, 2 + 101im, 3 + 102im, 4 + 103im], 2, 2, 1)
    w = Kvader.view(C; embed = false)
    @test floats(ask(w; op = "getSlab")) == [1, 100, 2, 101, 3, 102, 4, 103]
    for (name, f) in ("magnitude" => abs, "phase" => angle, "real" => real, "imaginary" => imag, "logMagnitude" => log1p ∘ abs)
        @test floats(ask(w; op = "getSlab", repr = name)) ≈ f.(vec(C))
    end
    @test_throws "unknown representation" ask(w; op = "getSlab", repr = "nonsense")
end

@testset "view" begin
    @test kview === Kvader.view
    A = counting(Float32, 2, 2, 2, 3)
    w = Kvader.view(
        A; dims = ["echo"], labels = Dict("echo" => [10, 20, 30]), unit = Dict("echo" => "ms"),
        origin = (1, 2, 3), direction = [1, 0, 0, 0, 1, 0, 0, 0, 1], select = Dict("echo" => 1), repr = "magnitude",
        layout = "single", fps = 12, toolbar = Dict("theme" => "stone", "hide" => ["save"]),
    )
    config = JSON.parse(w.config)
    @test config["layout"] == "single"
    @test config["toolbar"] == Dict("theme" => "stone", "hide" => ["save"])
    @test config["comparison"] === nothing
    meta = config["primary"]["meta"]
    @test meta["extra"] == [Dict("name" => "echo", "size" => 3, "labels" => ["10", "20", "30"], "unit" => "ms")]
    @test (meta["origin"], length(meta["direction"])) == ([1, 2, 3], 9)
    state = JSON.parse(w.state)
    @test state["selection"] == Dict("echo" => 1)
    @test state["playback"] == Dict("fps" => 12, "loop" => "wrap")
    @test !haskey(state, "divider")

    w = Kvader.view(A; dims = ["echo"], compare = A[:, :, :, 1], split = 40, links = Dict("voi" => "offset"))
    @test JSON.parse(w.config)["comparison"]["meta"]["extra"] == []
    @test JSON.parse(w.state)["divider"] == 40
    @test JSON.parse(w.state)["links"] == Dict("voi" => "offset")

    ask(w; op = "state", state = "{}")
    @test w.state == "{}"
    @test_throws "embed is" Kvader.view(A; dims = ["echo"], embed = "never")
    @test_throws "keep is" Kvader.view(A; dims = ["echo"], keep = true)
end

@testset "still picture" begin
    A = zeros(UInt8, 8, 8, 8)
    A[1:4, :, :] .= 200
    w = Kvader.view(A; layout = "single")
    bytes = repr(MIME"image/png"(), w)
    @test bytes[1:8] == [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    picture = Kvader.panes(w.primary, w.start, 1)
    @test (picture[1, 1], picture[128, 100], picture[129, 100], picture[256, 256]) == (255, 255, 0, 0)
    # The right part shows the other volume.
    other = Kvader.view(A; layout = "single", compare = 200 .- A, split = 50)
    data = Kvader.still_png(other)
    start = first(findfirst(codeunits("IDAT"), data)) + 4
    rows = reshape(transcode(ZlibDecompressor, data[start:(end - 16)]), 257, 256)
    @test (rows[2, 1], rows[129, 1], rows[130, 1]) == (255, 255, 255)
    # The known value of this chunk, which every PNG ends with.
    @test Kvader.crc32(Vector{UInt8}("IEND")) == 0xae426082
end

@testset "html" begin
    A = counting(Float32, 4, 4, 4, 2)
    hostile = Dict("t" => ["</script><b>", "\"@ID@"])
    w = Kvader.view(A; dims = ["t"], labels = hostile)
    html = repr(MIME"text/html"(), w)
    @test !occursin(r"@[A-Z]+@", replace(html, "\\\"@ID@" => ""))
    @test count("</script>", html) == 1
    @test occursin("const link = null;", html)
    @test occursin("@$(Kvader.CODE_VERSION)/dist/widget.js", html)
    values = match(r"const values = (.*);\n", html)[1]
    @test JSON.parse(values)["_config"]["primary"]["meta"]["extra"][1]["labels"] == hostile["t"]
    @test repr(MIME"text/html"(), w) != html  # an id of its own
    @test occursin("pass embed=true", repr(MIME"text/html"(), Kvader.view(A; dims = ["t"], embed = false)))

    @test !Kvader.STORED[]
    Kvader.store_code()
    @test !Kvader.STORED[]
    code = match(r"\"([A-Za-z0-9+/=]{1000,})\"", repr(MIME"text/html"(), Kvader.store_code()))[1]
    @test transcode(GzipDecompressor, base64decode(code)) == read(Kvader.CODE_PATH)
    @test Kvader.STORED[]
    Kvader.STORED[] = false

    path = Kvader.save_html(tempname() * ".html", w)
    @test filesize(path) < 100_000
    @test filesize(Kvader.save_html(path, w; offline = true)) > 1_000_000
    @test_throws "no samples" Kvader.save_html(path, Kvader.view(A; dims = ["t"], embed = false))
end

@testset "the page's files are those of the Python package" begin
    python = joinpath(@__DIR__, "..", "..", "notebook-py", "src", "kvader")
    for name in ("viewer.html", "stored.html", "channel.js")
        @test read(joinpath(@__DIR__, "..", "src", name)) == read(joinpath(python, name))
    end
end

@testset "what Jupyter gets" begin
    widget = MIME"application/vnd.jupyter.widget-view+json"()
    A = counting(Float32, 4, 4, 4)
    inlined, in_kernel, preview = (Kvader.view(A; embed) for embed in (true, false, "preview"))
    @test !showable(widget, inlined)
    @test showable(widget, in_kernel)
    @test showable(widget, preview)
    @test Set(keys(IJulia.display_dict(inlined))) == Set(["text/plain", "text/html", "image/png"])
end
