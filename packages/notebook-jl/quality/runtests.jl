# Static checks. Separate from test/ so the package can be tested on Julia versions these tools do not support.
#
#   julia --project=packages/notebook-jl/quality -e 'using Pkg; Pkg.instantiate()'
#   julia --project=packages/notebook-jl/quality packages/notebook-jl/quality/runtests.jl
using Aqua: Aqua
using Bonito: Bonito # with IJulia, loads the extensions, so that they are checked too
using CodeComplexity: CodeComplexity, CognitiveComplexity, CyclomaticComplexity
using ExplicitImports: test_explicit_imports
using IJulia: IJulia
using JET: JET
using Kvader: Kvader
using Runic: Runic
using Test: @test, @testset

@testset "quality" begin
    @testset "Aqua" begin
        Aqua.test_all(Kvader)
    end
    @testset "ExplicitImports" begin
        # What the package's own extensions use of it, and what the notebooks document, or other
        # packages rely on, without marking it public. New names need a reason to be added here.
        own = (:CHANNEL_JS, :CODE_GZ, :StoredCode, :answer, :is_inlined, :is_preview, :json_text, :new_id, :notebook_html, :state_html)
        pluto = (:is_supported_by_display, :with_js_link)
        bonito = (:jsrender, :onload, :div)
        ijulia = (
            :Comm, :JSONText, :JSONX, :_default_kernel, :_display_dict, :display_dict,
            :msg_pub, :register_jsonmime, :send_comm, :send_ipython,
        )
        ignore = (own..., pluto..., bonito..., ijulia...)
        test_explicit_imports(
            Kvader;
            all_explicit_imports_are_public = (; ignore), all_qualified_accesses_are_public = (; ignore),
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
