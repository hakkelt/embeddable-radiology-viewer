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

from typing import Any

import anywidget
import traitlets
from IPython.display import display, update_display

from ._page import state_html

_ESM = """
const write = (notebook, id, html) => {
  for (const cell of notebook?.cells ?? [])
    for (let i = 0; i < (cell.outputs?.length ?? 0); i++) {
      const output = cell.outputs.get(i);
      if (String(output.data["text/html"]).includes(`id="${id}"`))
        output.setData({ data: { "text/html": html } });
    }
};
const shown = new Set();
export default {
  initialize({ model }) {
    const id = model.get("page_id");
    (window.__kvaderChannels ??= {})[id] = (state) => {
      model.set("state", state);
      model.save_changes();
      if (shown.has(id)) return;
      const holder = document.createElement("script");
      holder.type = "application/json";
      holder.id = `kvader-state-${id}`;
      holder.textContent = state.replaceAll("<", "\\u003c");
      write(model.widget_manager?.context?.model, holder.id, holder.outerHTML);
    };
    window.dispatchEvent(new Event("kvader-channel"));
  },
  render({ model }) {
    shown.add(model.get("page_id"));
    model.send({ ready: true });
  },
};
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
