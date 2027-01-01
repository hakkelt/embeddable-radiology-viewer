"""A viewer as a piece of HTML that needs no kernel.

Hosts show it when the notebook is opened again, and nbconvert exports it. The
viewer's code is the npm copy of the bundle in this package, or the one that
`store_code()` put into the notebook.
"""

from __future__ import annotations

import base64
import gzip
import hashlib
import json
import pathlib
from functools import cache
from importlib.metadata import version
from typing import Any

_URL = "https://cdn.jsdelivr.net/npm/@kvaderjs/ui@{}/dist/widget.js"

# The bundle expects anywidget's model: here, one that nobody answers.
_VIEWER = """\
<div id="kvader-@ID@">
  <img src="data:image/png;base64,@STILL@" alt=""><br><span>@TEXT@</span>
</div>
<script>
(async (script) => {
  // The nearest one: an output can be on the page twice. Hosts move the script.
  let near = script ?? document;
  while (near.parentNode && !near.querySelector("#kvader-@ID@")) near = near.parentNode;
  const el = near.querySelector("#kvader-@ID@");
  const values = @VALUES@;
  // What the user changes is kept in this browser, and through the kernel in the notebook.
  const attempt = (access) => { try { return access(); } catch { return null; } };
  const inNotebook = () => document.getElementById("kvader-state-@ID@")?.textContent;
  values._state = (@KEEP@ && attempt(() => localStorage.getItem("kvader:@ID@")))
    || inNotebook() || values._state;
  let waiting, unsent = false;
  const send = () => {
    const store = window.__kvaderChannels?.["@ID@"];
    if (!store || !unsent) return;
    unsent = false;
    store(values._state);
  };
  // After a reload, the way to the kernel may come later than the first change.
  window.addEventListener("kvader-channel", send);
  const keep = () => {
    unsent = true;
    clearTimeout(waiting);
    waiting = setTimeout(send, 300);
    localStorage.setItem("kvader:@ID@", values._state);
  };
  const model = {
    get: (key) => values[key],
    set: (key, value) => { values[key] = value; },
    save_changes() { if (@KEEP@ && navigator.userActivation?.hasBeenActive) attempt(keep); },
    send() {}, on() {}, off() {},
  };
  const load = async (url, integrity) => {
    const answer = await fetch(url, { integrity });
    if (!answer.ok) throw new Error(`${answer.status} ${url}`);
    const text = new Blob([await answer.blob()], { type: "text/javascript" });
    return import(URL.createObjectURL(text));
  };
  const pause = () => new Promise((next) => setTimeout(next, 200));
  // The cell with the stored code may come onto the page later than this one.
  for (let i = 0; @STORED@ && !window.__kvaderCode && i < 25; i++) await pause();
  const code = (window.__kvaderCode ??= load("@URL@", "@HASH@"));
  const bundle = await code.catch(async (error) => {
    console.warn("kvader:", error);
    el.querySelector("span").textContent = "The viewer's code could not be loaded " +
      "from cdn.jsdelivr.net. Run kvader.store_code() in a cell of its own to store it here.";
    if (window.__kvaderCode === code) window.__kvaderCode = undefined;
    while (!window.__kvaderCode) await pause();
    return window.__kvaderCode;
  });
  el.textContent = "";
  bundle.default.render({ model, el });
})(document.currentScript);
</script>
"""

_STORED = """\
<div>The code of the kvader viewers in this notebook. Without it, they use the web.</div>
<script>
window.__kvaderCode ??= (async (packed) => {
  const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
  const text = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const code = new Blob([await new Response(text).blob()], { type: "text/javascript" });
  return import(URL.createObjectURL(code));
})("@CODE@");
</script>
"""


@cache
def _source(bundle: pathlib.Path) -> tuple[str, str]:
    """Where npm has the same file, and the hash that proves it is the same."""
    digest = base64.b64encode(hashlib.sha384(bundle.read_bytes()).digest()).decode("ascii")
    return _URL.format(version("kvader")), f"sha384-{digest}"


def code_html(bundle: pathlib.Path) -> str:
    packed = gzip.compress(bundle.read_bytes(), 9)
    return _STORED.replace("@CODE@", base64.b64encode(packed).decode("ascii"))


def state_html(page_id: str, state: str) -> str:
    """Where the viewer with this id finds what was changed in it."""
    state = state.replace("<", "\\u003c")
    return f'<script type="application/json" id="kvader-state-{page_id}">{state}</script>'


def viewer_html(
    bundle: pathlib.Path,
    config: dict[str, Any],
    state: str,
    still: str,
    text: str,
    *,
    page_id: str,
    stored: bool,
    keep: bool,
) -> str:
    """`still` (a PNG) and `text` are for where no script runs, as on GitHub."""
    url, digest = _source(bundle)
    # "<" is escaped so that no label can end the script.
    values = json.dumps({"_config": config, "_state": state}).replace("<", "\\u003c")
    return (
        _VIEWER.replace("@ID@", page_id)
        .replace("@TEXT@", text)
        .replace("@STILL@", still)
        .replace("@STORED@", json.dumps(stored))
        .replace("@KEEP@", json.dumps(keep))
        .replace("@URL@", url)
        .replace("@HASH@", digest)
        .replace("@VALUES@", values)
    )
