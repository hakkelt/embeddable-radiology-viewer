"""
A program that writes a viewer to a web page. CI compiles it with
`juliac --trim=safe`, which fails if Kvader calls anything it cannot resolve.
"""
module KvaderTrim

using Kvader: Kvader

function (@main)(args::Vector{String})::Cint
    length(args) == 1 || return 1
    series = Float32[sin(x / 5) * y + z * t for x in 1:32, y in 1:32, z in 1:16, t in 1:3]
    viewer = Kvader.view(
        series; dims = ["time"], spacing = (1.0, 1.0, 2.0), labels = Dict("time" => [0, 10, 20]),
        unit = Dict("time" => "s"), select = Dict("time" => 1), compare = ComplexF32.(series), toolbar = (; theme = "stone"),
    )
    Kvader.save_html(args[1], viewer; offline = true)
    println(Core.stdout, args[1])
    return 0
end

end
