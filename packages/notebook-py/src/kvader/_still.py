"""A still picture of the first view, for pages that run no scripts, such as GitHub."""

from __future__ import annotations

import base64
import struct
import zlib
from typing import Any

import numpy as np

from ._encode import EncodedVolume, _project

_PANE = 256  # pixels

# Of each view: the axis it cuts, those to the right and down, and whether down is upwards.
_VIEWS = [(2, 0, 1, False), (1, 0, 2, True), (0, 1, 2, True)]


def _png(pixels: np.ndarray) -> bytes:
    """8-bit grey, rows from the top."""
    height, width = pixels.shape
    rows = np.concatenate([np.zeros((height, 1), np.uint8), pixels], axis=1)

    def chunk(name: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows.tobytes(), 9))
        + chunk(b"IEND", b"")
    )


def _panes(
    volume: EncodedVolume, dims: list[str], selection: dict[str, int], repr_: str, views: int
) -> np.ndarray:
    """The middle slice of each plane, side by side, as 0..255."""
    sizes = dict(zip(dims, volume.raw.shape[3:], strict=True))
    block = volume.raw[(..., *(min(selection.get(d, 0), sizes[d] - 1) for d in dims))]
    window = volume.meta["valueRanges"][repr_ if np.iscomplexobj(block) else "magnitude"]
    low, high = window["lower"], window["upper"]
    spacing = [
        # A preview describes half the voxels at twice the spacing.
        s * small / n
        for s, small, n in zip(
            volume.meta["spacing"], volume.meta["dims"], block.shape, strict=True
        )
    ]
    scale = _PANE / max(n * s for n, s in zip(block.shape, spacing, strict=True))

    picture = np.zeros((_PANE, _PANE * views), np.uint8)
    for i, (cut, right, down, upwards) in enumerate(_VIEWS[:views]):
        plane = np.take(block, block.shape[cut] // 2, axis=cut).T  # rows run down
        if np.iscomplexobj(plane):
            plane = _project(plane, repr_)
        if upwards:
            plane = plane[::-1]
        size = [max(1, round(block.shape[a] * spacing[a] * scale)) for a in (down, right)]
        rows, columns = (np.arange(p) * n // p for p, n in zip(size, plane.shape, strict=True))
        values = (plane[np.ix_(rows, columns)].astype(np.float64) - low) / ((high - low) or 1)
        grey = np.nan_to_num(np.clip(values, 0, 1) * 255).astype(np.uint8)
        top, left = ((_PANE - p) // 2 for p in size)
        picture[top : top + size[0], i * _PANE + left : i * _PANE + left + size[1]] = grey
    return picture


def still_png(
    sides: dict[str, tuple[EncodedVolume, list[str]]], state: dict[str, Any], split: int
) -> str:
    """Base64. `state` is the one the viewer starts with."""
    views = 1 if state["layout"] == "single" else 3
    selection = state.get("selection", {})
    repr_ = state.get("representation") or "magnitude"
    picture = _panes(*sides["primary"], selection, repr_, views)
    if "comparison" in sides:
        other = _panes(*sides["comparison"], selection, repr_, views)
        right = np.arange(picture.shape[1]) % _PANE >= _PANE * split / 100
        picture[:, right] = other[:, right]
    return base64.b64encode(_png(picture)).decode("ascii")
