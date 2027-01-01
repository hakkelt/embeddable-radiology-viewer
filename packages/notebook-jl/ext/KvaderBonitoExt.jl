"""
Bonito, and so BonitoBook: the same HTML, with two observables between the page
and Julia.
"""
module KvaderBonitoExt

using Bonito: Bonito, DOM, Observable, on, onload, @js_str
using Kvader: Kvader, KvaderViewer, StoredCode

# The browser does not run scripts that come with `innerHTML`, but copies of them.
const INSERT = js"""(element, html) => {
    element.innerHTML = html;
    for (const script of element.querySelectorAll("script")) {
        const copy = document.createElement("script");
        copy.textContent = script.textContent;
        script.replaceWith(copy);
    }
}"""

function Bonito.jsrender(session::Bonito.Session, ::StoredCode)
    element = DOM.div()
    html = repr(MIME"text/html"(), Kvader.store_code())
    onload(session, element, js"element => ($(INSERT))(element, $(html))")
    return Bonito.jsrender(session, element)
end

function Bonito.jsrender(session::Bonito.Session, w::KvaderViewer)
    id = Kvader.new_id()
    questions = Observable{Any}(nothing)
    answers = Observable{Any}(nothing)
    on(session, questions) do question
        question === nothing && return
        (; reply, bytes) = something(Kvader.answer(w, question["request"]), (; reply = "{}", bytes = UInt8[]))
        answers[] = Dict("number" => question["number"], "reply" => reply, "bytes" => bytes)
    end
    html = Kvader.notebook_html(w, id, "window.__kvaderLinks['$id']")
    element = DOM.div()
    onload(
        session, element, js"""element => {
            const waiting = new Map();
            let number = 0;
            $(answers).on((answer) => {
                waiting.get(answer.number)?.(answer);
                waiting.delete(answer.number);
            });
            (window.__kvaderLinks ??= {})[$(id)] = (request) => new Promise((resolve) => {
                waiting.set(++number, resolve);
                $(questions).notify({ number, request });
            });
            ($(INSERT))(element, $(html));
        }"""
    )
    return Bonito.jsrender(session, element)
end

end
