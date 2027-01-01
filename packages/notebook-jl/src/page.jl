# A viewer as a piece of HTML. Python has the same files and explains them.

const VIEWER_HTML = read(joinpath(@__DIR__, "viewer.html"), String)
const STORED_HTML = read(joinpath(@__DIR__, "stored.html"), String)
const CHANNEL_JS = read(joinpath(@__DIR__, "channel.js"), String)
foreach(name -> include_dependency(joinpath(@__DIR__, name)), ("viewer.html", "stored.html", "channel.js"))

# The viewer's code: as built in a clone of the repository, otherwise the
# published npm package, which Pkg downloads as an artifact. It is read while the
# package is precompiled, so nothing looks for a file later.
function find_code()
    python = normpath(joinpath(@__DIR__, "..", "..", "notebook-py", "src", "kvader"))
    built = joinpath(python, "static", "widget.js")
    isfile(built) && return built, string(pkgversion(@__MODULE__))
    isdir(python) && include_dependency(python)  # for when it is built later
    package = joinpath(artifact"kvader_ui", "package")
    # Between a release and the next update of Artifacts.toml, this is the older one.
    found = match(r"\"version\":\s*\"([^\"]+)\"", read(joinpath(package, "package.json"), String))::RegexMatch
    return joinpath(package, "dist", "widget.js"), String(something(found[1]))
end

const CODE_PATH, CODE_VERSION = find_code()
include_dependency(CODE_PATH)
const CODE_GZ = transcode(GzipCompressor, read(CODE_PATH))
# Where npm has the same file, and the hash that proves it is the same.
const CODE_URL = "https://cdn.jsdelivr.net/npm/@kvaderjs/ui@$CODE_VERSION/dist/widget.js"
const CODE_HASH = "sha384-" * base64encode(sha384(read(CODE_PATH)))

code_html() = replace(STORED_HTML, "@CODE@" => base64encode(CODE_GZ))

"""
    viewer_html(viewer, text; id, stored, keep, link="null")

`text` is shown with the still picture until the viewer's code runs. `link` is
JavaScript: a function that asks the kernel, as `answer` in `viewer.jl` expects.
"""
function viewer_html(viewer, text::String; id::String, stored::Bool, keep::Bool, link::String = "null")
    values = string("{\"_config\":", viewer.config, ",\"_state\":", json_text(viewer.state), "}")
    # One pass: what is put in is not searched again.
    return replace(
        VIEWER_HTML,
        "@ID@" => id,
        "@TEXT@" => text,
        "@STILL@" => base64encode(still_png(viewer)),
        "@STORED@" => string(stored),
        "@KEEP@" => string(keep),
        "@URL@" => CODE_URL,
        "@HASH@" => CODE_HASH,
        "@STORE@" => "Kvader.store_code()",
        "@LINK@" => link,
        "@VALUES@" => values,
    )
end

"""Where the viewer with this id finds what was changed in it."""
state_html(id::String, state::String) =
    string("<script type=\"application/json\" id=\"kvader-state-", id, "\">", replace(state, "<" => "\\u003c"), "</script>")
