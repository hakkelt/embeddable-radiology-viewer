"""How a viewer that is plain HTML tells the kernel what was changed in it.

Such a page cannot reach the kernel, but a widget can. This one shows nothing:
it hands the page a function that stores the state. Then the kernel puts the
state in its place, since a notebook is not sure to keep a widget. The model
works on without a view.

JupyterLab makes the model again when the page is reloaded and the kernel still
runs. But nobody knows then which output the kernel means, so the state is
written into the open notebook from here.
"""

from __future__ import annotations

import pathlib
from typing import Any

import anywidget
import traitlets
from IPython.display import display, update_display

from ._page import state_html


class Channel(anywidget.AnyWidget):
    _esm = pathlib.Path(__file__).parent / "channel.js"  # the Julia package has the same file
    page_id = traitlets.Unicode().tag(sync=True)
    state = traitlets.Unicode().tag(sync=True)

    def __init__(self, page_id: str, state: str) -> None:
        super().__init__(page_id=page_id, state=state)
        self.on_msg(self._ready)
        self.observe(self._store, "state")

    @property
    def _place(self) -> str:
        return f"kvader-{self.page_id}"

    def __repr__(self) -> str:
        return ""

    def show(self) -> None:
        display(self, display_id=self._place)  # type: ignore[no-untyped-call]

    def _ready(self, _widget: Any, _content: Any, _buffers: Any) -> None:
        self._store()

    def _store(self, _change: Any = None) -> None:
        html = state_html(self.page_id, self.state)
        update_display({"text/html": html}, raw=True, display_id=self._place)  # type: ignore[no-untyped-call]
