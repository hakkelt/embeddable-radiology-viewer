"""anywidget wrapper around the phase 0 environment probe.

The ESM bundle is built by `vite build -c vite.widget.config.ts` in the playground
and lands in ./static/probe.js. It is loaded from disk so the notebook exercises
exactly the bytes a published wheel would ship.
"""

import pathlib

import anywidget
import traitlets

HERE = pathlib.Path(__file__).parent
BUNDLE = HERE / "static" / "probe.js"


class ProbeWidget(anywidget.AnyWidget):
    _esm = BUNDLE
    result = traitlets.Unicode("").tag(sync=True)
