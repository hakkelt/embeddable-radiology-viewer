# Serves one notebook in Pluto or BonitoBook, or installs the kernel for Jupyter:
#
#   julia --project=. serve.jl pluto 8878 notebook.jl
#   julia --project=. serve.jl bonitobook 8879 notebook.md
#   julia --project=. serve.jl kernel
if ARGS[1] == "pluto"
    using Pluto: Pluto
    Pluto.run(;
        port = parse(Int, ARGS[2]), notebook = ARGS[3], launch_browser = false, dismiss_update_notification = true,
        require_secret_for_access = false,
    )
elseif ARGS[1] == "bonitobook"
    using BonitoBook: BonitoBook
    server = BonitoBook.book(ARGS[3]; port = parse(Int, ARGS[2]), openbrowser = false)
    println("ready")
    flush(stdout)
    wait(server)
else
    using IJulia: IJulia
    IJulia.installkernel("kvader", "--project=$(Base.active_project())"; specname = "kvader-julia")
end
