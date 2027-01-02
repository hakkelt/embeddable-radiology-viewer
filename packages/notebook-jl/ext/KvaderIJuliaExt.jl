"""
Jupyter. Inlined viewers are plain HTML and need nothing from here. Two things
need the kernel, and reach it through a widget: samples that are not inlined, and
`keep="notebook"`.

There is no AnyWidget.jl, so this speaks the protocol of ipywidgets itself. The
browser's half is anywidget's, which has to be installed for Jupyter
(`pip install anywidget`).
"""
module KvaderIJuliaExt

using CodecZlib: GzipDecompressor
using IJulia: IJulia, Comm
using IJulia.CommManager: send_comm
using Kvader: Kvader, KvaderViewer

const WIDGET = MIME"application/vnd.jupyter.widget-view+json"

"""The model of one widget. `receive(widget, data)` gets what the page sends."""
struct Widget
    id::String
    state::Dict{String, Any}
    receive::Function
end

const ANYWIDGET = Dict{String, Any}(
    "_model_name" => "AnyModel",
    "_model_module" => "anywidget",
    "_model_module_version" => "~0.11.*",
    "_view_name" => "AnyView",
    "_view_module" => "anywidget",
    "_view_module_version" => "~0.11.*",
    "_dom_classes" => String[],
    "_css" => "",
)

function open_widget(receive, name::String, code::String, state::Pair...)
    id = Kvader.new_id()
    widget = Widget(id, merge(ANYWIDGET, Dict("_anywidget_id" => name, "_esm" => code), Dict(state...)), receive)
    comm = Comm(
        "jupyter.widget", id, true;
        data = Dict("state" => widget.state, "buffer_paths" => Any[]), metadata = Dict("version" => "2.1.0"),
    )
    comm.on_msg = message -> on_message(widget, comm, message.content["data"])
    IJulia._default_kernel.comms[id] = comm
    return widget
end

function on_message(widget::Widget, comm::Comm, data)
    method = get(data, "method", "")
    if method == "request_state"
        send_comm(comm, Dict("method" => "update", "state" => widget.state, "buffer_paths" => Any[]))
    elseif method == "update"
        merge!(widget.state, data["state"])
        widget.receive(comm, widget.state, nothing)
    elseif method == "custom"
        widget.receive(comm, widget.state, data["content"])
    end
    return
end

widget_json(widget::Widget) =
    Kvader.json_text((; version_major = 2, version_minor = 0, model_id = widget.id))

# ─── samples from the kernel ────────────────────────────────────────────────

needs_kernel(w::KvaderViewer) = !Kvader.is_inlined(w) || Kvader.is_preview(w)

Base.showable(::WIDGET, w::KvaderViewer) = needs_kernel(w)

function Base.show(io::IO, ::WIDGET, w::KvaderViewer)
    code = String(transcode(GzipDecompressor, Kvader.CODE_GZ))
    config = IJulia.JSONX.JSONText(w.config)
    widget = open_widget("kvader.KvaderViewer", code, "_config" => config, "_state" => w.state) do comm, state, request
        if request === nothing
            w.state = state["_state"]
            return
        end
        answer = Kvader.answer(w, request)
        answer === nothing && return
        content = IJulia.JSONX.JSONText(answer.reply)
        buffers = isempty(answer.bytes) ? Vector{UInt8}[] : [answer.bytes]
        send_comm(comm, Dict("method" => "custom", "content" => content), Dict{String, Any}(), buffers)
    end
    return print(io, widget_json(widget))
end

# ─── `keep="notebook"`: `_channel.py` explains it ───────────────────────────

function show_channel(w::KvaderViewer, id::String)
    place = Dict("display_id" => "kvader-$id")
    store(_, state, _) = begin
        w.state = state["state"]
        publish("update_display_data", Dict("text/html" => Kvader.state_html(id, w.state)), place)
    end
    widget = open_widget(store, "kvader.Channel", Kvader.CHANNEL_JS, "page_id" => id, "state" => w.state)
    view = IJulia.JSONX.JSONText(widget_json(widget))
    return publish("display_data", Dict("application/vnd.jupyter.widget-view+json" => view, "text/plain" => ""), place)
end

function publish(type::String, data::Dict, transient::Dict)
    kernel = IJulia._default_kernel
    content = Dict("data" => data, "metadata" => Dict{String, Any}(), "transient" => transient)
    return IJulia.send_ipython(kernel.publish[], kernel, IJulia.msg_pub(kernel.execute_msg, type, content))
end

function IJulia.display_dict(w::KvaderViewer)
    data = IJulia._display_dict(w)
    needs_kernel(w) && !Kvader.is_preview(w) && delete!(data, "text/html")
    if w.keep == "notebook" && Kvader.is_inlined(w)
        id = Kvader.new_id()
        show_channel(w, id)
        data["text/html"] = Kvader.notebook_html(w, id, "null")
    end
    return data
end

__init__() = IJulia.register_jsonmime(WIDGET())

end
