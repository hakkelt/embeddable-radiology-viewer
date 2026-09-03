# Vendor the single-file frontend bundle into `assets/` if it has been built.
# The bundle is produced by `pnpm --filter @volview/ui build:widget` and shared
# verbatim with `packages/notebook-py`. This build step is best-effort: if the
# bundle is absent (a fresh checkout with no JS build), `VolView` falls back to
# reading it straight from the notebook-py tree, and `ENV["VOLVIEW_WIDGET_JS"]`
# overrides both.

const HERE = @__DIR__
const SRC = normpath(joinpath(HERE, "..", "..", "notebook-py", "src", "volview", "static", "widget.js"))
const DEST_DIR = normpath(joinpath(HERE, "..", "assets"))
const DEST = joinpath(DEST_DIR, "widget.js")

if isfile(SRC)
    isdir(DEST_DIR) || mkpath(DEST_DIR)
    cp(SRC, DEST; force=true)
    @info "VolView: vendored widget bundle" bytes = filesize(DEST)
else
    @info "VolView: no prebuilt widget bundle found; will read it from the notebook-py tree at runtime" expected = SRC
end
