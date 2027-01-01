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

_HERE = pathlib.Path(__file__).parent


@cache
def _template(name: str) -> str:
    """The Julia package has the same files. They make the model that the bundle expects."""
    return (_HERE / name).read_text("utf-8")


@cache
def _source(bundle: pathlib.Path) -> tuple[str, str]:
    """Where npm has the same file, and the hash that proves it is the same."""
    digest = base64.b64encode(hashlib.sha384(bundle.read_bytes()).digest()).decode("ascii")
    return _URL.format(version("kvader")), f"sha384-{digest}"


def code_html(bundle: pathlib.Path) -> str:
    packed = gzip.compress(bundle.read_bytes(), 9)
    return _template("stored.html").replace("@CODE@", base64.b64encode(packed).decode("ascii"))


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
        _template("viewer.html")
        .replace("@ID@", page_id)
        .replace("@LINK@", "null")
        .replace("@STORE@", "kvader.store_code()")
        .replace("@TEXT@", text)
        .replace("@STILL@", still)
        .replace("@STORED@", json.dumps(stored))
        .replace("@KEEP@", json.dumps(keep))
        .replace("@URL@", url)
        .replace("@HASH@", digest)
        .replace("@VALUES@", values)
    )
