# Vendor the single-file frontend bundle into `assets/` if it has been built.
# The bundle is produced by `pnpm --filter @kvaderjs/ui build:widget` and shared
# verbatim with `packages/notebook-py`. This build step is best-effort: if the
# bundle is absent (a fresh checkout with no JS build), `Kvader` falls back to
# reading it straight from the notebook-py tree, and `ENV["KVADER_WIDGET_JS"]`
# overrides both.

const HERE = @__DIR__
const SRC = normpath(joinpath(HERE, "..", "..", "notebook-py", "src", "kvader", "static", "widget.js"))
const DEST_DIR = normpath(joinpath(HERE, "..", "assets"))
const DEST = joinpath(DEST_DIR, "widget.js")

if isfile(SRC)
    isdir(DEST_DIR) || mkpath(DEST_DIR)
    cp(SRC, DEST; force = true)
    @info "Kvader: vendored widget bundle" bytes = filesize(DEST)
else
    @info "Kvader: no prebuilt widget bundle found; will read it from the notebook-py tree at runtime" expected =
        SRC
end
