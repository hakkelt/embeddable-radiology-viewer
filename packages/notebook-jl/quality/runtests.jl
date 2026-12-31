# Static checks. Separate from test/ so the package can be tested on Julia versions these tools do not support.
#
#   julia --project=packages/notebook-jl/quality -e 'using Pkg; Pkg.instantiate()'
#   julia --project=packages/notebook-jl/quality packages/notebook-jl/quality/runtests.jl
using Aqua: Aqua
using CodeComplexity: CodeComplexity, CognitiveComplexity, CyclomaticComplexity
using ExplicitImports: test_explicit_imports
using JET: JET
using Kvader: Kvader
using Runic: Runic
using Test: @test, @testset

@testset "quality" begin
    @testset "Aqua" begin
        Aqua.test_all(Kvader)
    end
    @testset "ExplicitImports" begin
        # Documented by JSON3 and IJulia, but not marked public.
        test_explicit_imports(
            Kvader;
            all_explicit_imports_are_public = (; ignore = (:Comm,)),
            all_qualified_accesses_are_public = (; ignore = (:write,)),
        )
    end
    @testset "JET" begin
        JET.test_package(Kvader; target_modules = (Kvader,))
    end
    @testset "complexity" begin
        for (metric, limit) in ((CyclomaticComplexity(), 10), (CognitiveComplexity(), 15))
            over = CodeComplexity.check_measure(metric, Kvader; max_value = limit, throw_on_violation = false)
            isempty(over) || foreach(println, over)
            @test isempty(over)
        end
    end
    @testset "format" begin
        # To fix: the same call with "--inplace" in place of "--check" and "--diff".
        @test Runic.main(["--check", "--diff", joinpath(@__DIR__, "..")]) == 0
    end
end
