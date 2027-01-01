"""`kvader.view(...)` and the anywidget it returns.

The frontend bundle (`static/widget.js`) is the single-file ESM built from
`packages/ui` — see that package's `vite.widget.config.ts` for why
it must be one file.
"""

from __future__ import annotations

import json
import pathlib
from typing import Any

import anywidget
import numpy as np
import traitlets

from ._encode import EncodedVolume, encode, slab_bytes

_HERE = pathlib.Path(__file__).parent
_ESM = _HERE / "static" / "widget.js"


class KvaderViewer(anywidget.AnyWidget):
    _esm = _ESM

    _config = traitlets.Dict().tag(sync=True)
    # StateCodec JSON, two-way: the frontend pushes user interactions here and
    # `view(select=..., repr=...)` seeds it. Also what an exported page reads.
    _state = traitlets.Unicode("").tag(sync=True)

    def __init__(
        self, config: dict[str, Any], sides: dict[str, tuple[EncodedVolume, list[str]]]
    ) -> None:
        super().__init__(_config=config)
        self._sides = sides
        self.on_msg(self._answer)

    def __repr__(self) -> str:
        """Also what a reopened notebook shows where the viewer itself was not saved."""
        raw = self._sides["primary"][0].raw
        shape = " × ".join(str(n) for n in raw.shape)
        return f"kvader viewer, {shape} {raw.dtype}. Run this cell to show it."

    # ─── kernel-mode slab server ────────────────────────────────────────────
    # Not `_handle_msg`: that is how ipywidgets receives everything the page sends.
    def _answer(self, _widget: Any, content: Any, _buffers: Any) -> None:
        if not isinstance(content, dict):
            return
        op = content.get("op")
        if op not in ("getMeta", "getSlab"):
            return
        target = content.get("_target", "primary")
        entry = self._sides.get(target)
        if entry is None:
            return
        encoded, dims = entry
        reply_id = content.get("_id")

        if op == "getMeta":
            self.send({"_id": reply_id, "meta": encoded.raw_meta})
            return

        data = slab_bytes(
            encoded.raw,
            sel=content.get("sel", {}) or {},
            dims=dims,
            z=content.get("z"),
            repr_=content.get("repr"),
        )
        self.send({"_id": reply_id}, buffers=[data])


def _side_config(encoded: EncodedVolume) -> dict[str, Any]:
    return {
        "meta": encoded.meta,
        "deliversComplex": encoded.delivers_complex,
        "preview": encoded.preview,
        "embed": (
            None
            if encoded.base64 is None
            else {"encoding": encoded.encoding, "base64": encoded.base64}
        ),
    }


def _initial_state(
    layout: str,
    select: dict[str, int] | None,
    repr_: str | None,
    fps: int,
    split: int | None,
    links: dict[str, Any] | None,
) -> str:
    state: dict[str, Any] = {"version": 1, "layout": layout, "selection": select or {}}
    if repr_ is not None:
        state["representation"] = repr_
    state["playback"] = {"fps": int(fps), "loop": "wrap"}
    if split is not None:
        # A bare number, not a per-cell map: cell ids are generated per block in
        # the browser, so there is nothing here to key by. `StateCodec.migrate`
        # reads a scalar as "every cell at this position".
        state["divider"] = int(split)
    if links is not None:
        state["links"] = links
    return json.dumps(state)


def view(
    array: np.ndarray,
    *,
    dims: list[str] | None = None,
    spacing: tuple[float, float, float] = (1.0, 1.0, 1.0),
    origin: tuple[float, float, float] | None = None,
    direction: list[float] | None = None,
    labels: dict[str, list[Any]] | None = None,
    unit: dict[str, str] | None = None,
    select: dict[str, int] | None = None,
    repr: str | None = None,
    layout: str = "mpr",
    fps: int = 10,
    compare: np.ndarray | None = None,
    split: int = 50,
    links: dict[str, Any] | None = None,
    embed: bool | str = "auto",
    exact: bool = False,
    toolbar: dict[str, Any] | None = None,
) -> KvaderViewer:
    """Render `array` in a Jupyter notebook.

    `dims` names the axes after the first three; `len(dims)` must equal
    `array.ndim - 3` or the call fails rather than guessing. `"time"` is the one
    reserved name and arms the player. Arrays are taken in the axis order given
    — nothing is transposed, reduced, or combined.

    Inlined real values may be rounded to 1/65534 of their range to halve the
    file; `exact=True` keeps every bit.

    `toolbar` sets the colours, icons and placement of the controls, for example
    `toolbar={"theme": "stone", "position": "left"}`.
    """
    array = np.asarray(array)
    dims = list(dims) if dims is not None else []
    if array.ndim - 3 != len(dims):
        raise ValueError(f"array has {array.ndim - 3} axis/axes after (x, y, z) but dims={dims!r}")

    meta_kwargs = dict(
        dims=dims,
        spacing=spacing,
        origin=origin,
        direction=direction,
        labels=labels,
        unit=unit,
    )
    primary = encode(array, embed=embed, exact=exact, **meta_kwargs)

    config: dict[str, Any] = {
        "primary": _side_config(primary),
        "comparison": None,
        "layout": layout,
        "toolbar": toolbar,
    }
    sides: dict[str, tuple[EncodedVolume, list[str]]] = {"primary": (primary, dims)}

    comparison_present = compare is not None
    if comparison_present:
        cmp_arr = np.asarray(compare)
        cmp_dims = dims if cmp_arr.ndim - 3 == len(dims) else []
        cmp = encode(cmp_arr, embed=embed, exact=exact, **{**meta_kwargs, "dims": cmp_dims})
        config["comparison"] = _side_config(cmp)
        sides["comparison"] = (cmp, cmp_dims)

    widget = KvaderViewer(config, sides)
    widget._state = _initial_state(
        layout,
        select,
        repr,
        fps,
        split if comparison_present else None,
        links if comparison_present else None,
    )
    return widget
