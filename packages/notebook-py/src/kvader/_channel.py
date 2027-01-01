"""How a viewer that is plain HTML tells the kernel what was changed in it.

Such a page cannot reach the kernel, but a widget can. This one shows nothing:
it hands its model to the page. Then the kernel puts the state in its place,
since a notebook is not sure to keep a widget. The model works on without a view.
"""

from __future__ import annotations

from typing import Any

import anywidget
import traitlets
from IPython.display import display, update_display

from ._page import state_html

_ESM = """
export default { render({ model }) {
  (window.__kvaderChannels ??= {})[model.get("page_id")] = model;
  model.send({ ready: true });
} };
"""


class Channel(anywidget.AnyWidget):
    _esm = _ESM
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
