"""`kvader.view(...)` and the anywidget it returns.

The frontend bundle (`static/widget.js`) is the single-file ESM built from
`packages/ui` — see that package's `vite.widget.config.ts` for why
it must be one file.
"""

from __future__ import annotations

import json
import pathlib
import uuid
from dataclasses import dataclass
from typing import Any

import anywidget
import numpy as np
import traitlets

from ._channel import Channel
from ._encode import EncodedVolume, encode, slab_bytes
from ._page import code_html, viewer_html
from ._still import still_png

_HERE = pathlib.Path(__file__).parent
_ESM = _HERE / "static" / "widget.js"


@dataclass
class Options:
    """Defaults for every later `view(...)` in this session."""

    embed: bool | str = "auto"
    keep: bool | str = "browser"


options = Options()

_stored = False


class _Code:
    def _repr_html_(self) -> str:
        global _stored
        _stored = True  # only now: this can be called without being shown
        return code_html(_ESM)

    def __repr__(self) -> str:
        return "The code of the kvader viewers in this notebook."


def store_code() -> _Code:
    """Store the viewer's code (1.3 MB) in the output of this cell.

    The notebook and its exports then work without a network. Otherwise viewers
    load the code from cdn.jsdelivr.net. Call it in a cell above the viewers.
    """
    return _Code()


class KvaderViewer(anywidget.AnyWidget):
    _esm = _ESM

    _config = traitlets.Dict().tag(sync=True)
    # StateCodec JSON, two-way: the frontend pushes user interactions here and
    # `view(select=..., repr=...)` seeds it. Also what an exported page reads.
    _state = traitlets.Unicode("").tag(sync=True)

    def __init__(
        self,
        config: dict[str, Any],
        sides: dict[str, tuple[EncodedVolume, list[str]]],
        keep: bool | str = "browser",
    ) -> None:
        super().__init__(_config=config)
        self._keep = keep
        self._sides = sides
        self.on_msg(self._answer)

    def __repr__(self) -> str:
        """Also what a reopened notebook shows where the viewer itself was not saved."""
        return f"{self._title()}. Run this cell to use it."

    def _title(self) -> str:
        raw = self._sides["primary"][0].raw
        return f"kvader viewer, {' × '.join(str(n) for n in raw.shape)} {raw.dtype}"

    def _repr_mimebundle_(self, **kwargs: Any) -> tuple[dict[str, Any], dict[str, Any]] | None:
        """Everything a notebook needs to show this viewer, now and when opened again.

        A widget is only as good as its host: VS Code never saves one, JupyterLab
        only when asked to, and both need more than this package to draw it. So
        it is used only where samples come from the kernel. Otherwise the viewer
        is a piece of HTML that needs nothing.
        """
        bundle = super()._repr_mimebundle_(**kwargs)
        if bundle is None:
            return None
        data, metadata = bundle
        state = json.loads(self._state)
        data["image/png"] = still_png(self._sides, state, state.get("divider", 50))
        encoded = [side for side, _ in self._sides.values()]
        if all(side.base64 is not None for side in encoded):
            text = f"{self._title()}. Trust this notebook, or run this cell, to use it."
            page_id = uuid.uuid4().hex
            if self._keep == "notebook":
                Channel(page_id, self._state).show()
            data["text/html"] = viewer_html(
                _ESM,
                self._config,
                self._state,
                data["image/png"],
                text,
                page_id=page_id,
                stored=_stored,
                keep=self._keep is not False,
            )
            if not any(side.preview for side in encoded):
                del data["application/vnd.jupyter.widget-view+json"]
        return data, metadata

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
    embed: bool | str | None = None,
    exact: bool = False,
    toolbar: dict[str, Any] | None = None,
    keep: bool | str | None = None,
) -> KvaderViewer:
    """Render `array` in a Jupyter notebook.

    `dims` names the axes after the first three; `len(dims)` must equal
    `array.ndim - 3` or the call fails rather than guessing. `"time"` is the one
    reserved name and arms the player. Arrays are taken in the axis order given
    — nothing is transposed, reduced, or combined.

    Inlined real values may be rounded to 1/65534 of their range to halve the
    file; `exact=True` keeps every bit.

    `embed` is "auto", "preview", True or False: whether the samples are stored in
    the notebook. Without it, `kvader.options.embed` decides.

    `toolbar` sets the colours, icons and placement of the controls, for example
    `toolbar={"theme": "stone", "position": "left"}`.

    `keep` is where measurements and other changes made in the viewer are stored:
    "browser", "notebook" (and the browser) or False. Without it,
    `kvader.options.keep` decides.
    """
    if keep is None:
        keep = options.keep
    if keep is True or keep not in ("browser", "notebook", False):
        raise ValueError(f'keep is "browser", "notebook" or False, not {keep!r}')
    if embed is None:
        embed = options.embed
    if embed not in ("auto", "preview", True, False):
        raise ValueError(f'embed is "auto", "preview", True or False, not {embed!r}')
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

    widget = KvaderViewer(config, sides, keep)
    widget._state = _initial_state(
        layout,
        select,
        repr,
        fps,
        split if comparison_present else None,
        links if comparison_present else None,
    )
    return widget
