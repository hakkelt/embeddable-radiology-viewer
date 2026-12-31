# IJulia.Comm shim speaking the ipywidgets + anywidget protocol, reusing the
# frontend bundle (`packages/notebook-py/src/kvader/static/widget.js`)
# unchanged. No AnyWidget.jl exists in the General registry (checked), so this
# talks the wire protocol directly:
#
#   comm_open  target "jupyter.widget", data.state = the anywidget model state
#   comm_msg   method "update"        -> a trait changed on the frontend
#              method "request_state" -> resend the full state
#              method "custom"        -> `model.send` / `model.on("msg:custom")`
#
# The frontend side is anywidget's own runtime (the `anywidget` labextension /
# `pip install anywidget`), which turns the ipywidgets WidgetModel into the
# `model` object `widget.js` expects. That dependency is the one open risk the
# spec flags for this phase.

const _ANYWIDGET_MODULE_VERSION = "~0.11.*"

"""Locate the single-file frontend bundle. Override with `ENV["KVADER_WIDGET_JS"]`."""
function _bundle_path()
    haskey(ENV, "KVADER_WIDGET_JS") && return ENV["KVADER_WIDGET_JS"]
    here = @__DIR__
    candidates = [
        joinpath(here, "..", "assets", "widget.js"),
        joinpath(here, "..", "..", "notebook-py", "src", "kvader", "static", "widget.js"),
    ]
    for c in candidates
        isfile(c) && return c
    end
    error(
        """
        kvader frontend bundle not found. Build it once:
            pnpm --filter @kvader/ui build:widget
        then either copy packages/notebook-py/src/kvader/static/widget.js to
        packages/notebook-jl/assets/widget.js, or set ENV["KVADER_WIDGET_JS"].
        """
    )
end

const _BUNDLE_CACHE = Ref{Union{Nothing, String}}(nothing)

"""The frontend bundle text, read from disk once per session and memoized —
it is ~1 MB and every `view()` embeds a copy in its widget state."""
function _read_bundle()
    if _BUNDLE_CACHE[] === nothing
        _BUNDLE_CACHE[] = read(_bundle_path(), String)
    end
    return _BUNDLE_CACHE[]::String
end

mutable struct KvaderViewer
    comm::Union{Comm, Nothing}
    model_id::String
    config::Dict{String, Any}
    state::String
    # one entry per side: (EncodedVolume, dims) — the kernel-mode slab server
    sides::Dict{String, Tuple{EncodedVolume, Vector{String}}}
    esm::String
end

function _model_state(w::KvaderViewer)
    return Dict{String, Any}(
        "_model_name" => "AnyModel",
        "_model_module" => "anywidget",
        "_model_module_version" => _ANYWIDGET_MODULE_VERSION,
        "_view_name" => "AnyView",
        "_view_module" => "anywidget",
        "_view_module_version" => _ANYWIDGET_MODULE_VERSION,
        "_dom_classes" => String[],
        "_anywidget_id" => "kvader.KvaderViewer",
        "_esm" => w.esm,
        "_css" => "",
        "_config" => w.config,
        "_state" => w.state,
    )
end

# ─── incoming comm messages ─────────────────────────────────────────────────

function _on_msg(w::KvaderViewer, msg)
    data = get(msg.content, "data", Dict())
    method = get(data, "method", nothing)

    if method == "request_state"
        _send(w, Dict("method" => "update", "state" => _model_state(w), "buffer_paths" => Any[]))
        return
    end

    if method == "update"
        st = get(data, "state", Dict())
        haskey(st, "_state") && (w.state = String(st["_state"]))
        return
    end

    if method == "custom"
        content = get(data, "content", Dict())
        _handle_custom(w, content, get(msg.content, "buffers", Vector{UInt8}[]))
        return
    end
end

"""The kernel-mode slab server — the Julia twin of notebook-py's `_handle_msg`."""
function _handle_custom(w::KvaderViewer, content, _buffers)
    op = get(content, "op", nothing)
    op in ("getMeta", "getSlab") || return
    target = get(content, "_target", "primary")
    haskey(w.sides, target) || return
    encoded, dims = w.sides[target]
    reply_id = get(content, "_id", nothing)

    if op == "getMeta"
        _send_custom(w, Dict("_id" => reply_id, "meta" => encoded.meta))
        return
    end

    z = get(content, "z", nothing)
    bytes =
        slab_bytes(encoded.raw, get(content, "sel", Dict()), dims; z = z, repr_ = get(content, "repr", nothing))
    return _send_custom(w, Dict("_id" => reply_id), [bytes])
end

function _send_custom(w::KvaderViewer, payload, buffers = Vector{UInt8}[])
    return _send(w, Dict("method" => "custom", "content" => payload), buffers)
end

# Nothing to answer before the widget is displayed: that is what opens the comm.
function _send(w::KvaderViewer, data, buffers = Vector{UInt8}[])
    comm = w.comm
    comm === nothing && return
    send_comm(comm, data, Dict{String, Any}(), buffers)
    return
end

# ─── open the comm / display ────────────────────────────────────────────────

function _open!(w::KvaderViewer)
    w.comm === nothing || return w
    id = string(uuid4())
    comm = Comm(
        "jupyter.widget",
        id,
        true;
        data = Dict("state" => _model_state(w), "buffer_paths" => Any[]),
        metadata = Dict("version" => "2.1.0"),
    )
    comm.on_msg = m -> _on_msg(w, m)
    w.comm = comm
    w.model_id = id
    return w
end

function Base.show(io::IO, ::MIME"application/vnd.jupyter.widget-view+json", w::KvaderViewer)
    _open!(w)
    return JSON3.write(io, Dict("version_major" => 2, "version_minor" => 0, "model_id" => w.model_id))
end

# a text fallback for non-Jupyter frontends
Base.show(io::IO, ::MIME"text/plain", w::KvaderViewer) =
    print(io, "KvaderViewer(", join(keys(w.sides), " + "), ")")

Base.showable(::MIME"application/vnd.jupyter.widget-view+json", ::KvaderViewer) = true
