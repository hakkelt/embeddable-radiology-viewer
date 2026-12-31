"""A server-side volume: metadata + lazy slab extraction.

The flat slab buffer follows the one documented layout rule, shared with
`packages/core/src/model/group.ts` and `packages/notebook-py/_encode.py`:
**x fastest, then y, z** — i.e. ``numpy.ravel(order="F")`` of an ``(X, Y, Z)``
block. Complex data is interleaved ``[re, im]`` with the component the very
fastest axis. Nothing is transposed, reduced, or combined across an axis.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from typing import Any, Protocol

import numpy as np

_REAL_WIRE = {
    "uint8": np.uint8,
    "int16": np.int16,
    "uint16": np.uint16,
    "float32": np.float32,
}


class BadRequestError(ValueError):
    """Raised for an unknown axis, out-of-range index, or bad repr — maps to HTTP 400."""


class Volume(Protocol):
    def meta(self) -> dict[str, Any]: ...

    def slab(
        self,
        sel: dict[str, int],
        z: int | tuple[int, int] | None = None,
        repr_: str | None = None,
        level: int = 0,
    ) -> bytes: ...

    def slab_nbytes(
        self,
        sel: dict[str, int],
        z: int | tuple[int, int] | None = None,
        repr_: str | None = None,
        level: int = 0,
    ) -> int: ...


_PROJECTIONS: dict[str, Callable[[np.ndarray], Any]] = {
    "magnitude": np.abs,
    "real": np.real,
    "imaginary": np.imag,
    "phase": np.angle,
    "logMagnitude": lambda block: np.log1p(np.abs(block)),
}


def _project(block: np.ndarray, repr_: str) -> np.ndarray:
    """Complex -> real, one representation.

    Mirrors `kvader._encode._project` deliberately: the two packages are
    independent distributions sharing only numpy (see the note there).
    """
    if repr_ not in _PROJECTIONS:
        raise BadRequestError(f"unknown representation: {repr_!r}")
    return np.asarray(_PROJECTIONS[repr_](block))


def _finite_range(values: np.ndarray) -> dict[str, Any]:
    """Smallest and largest value, as a window that can be displayed.

    NaN and infinity are skipped: one masked voxel must not cost the rest of the
    volume its window.
    """
    lo, hi = float(values.min()), float(values.max())
    if not (np.isfinite(lo) and np.isfinite(hi)):
        finite = np.isfinite(values)
        if not finite.any():
            return {"lower": 0.0, "upper": 1.0}
        lo = float(values.min(where=finite, initial=np.inf))
        hi = float(values.max(where=finite, initial=-np.inf))
    return {"lower": lo, "upper": hi if hi > lo else lo + 1.0}


def _value_ranges(arr: np.ndarray, is_complex: bool) -> dict[str, Any]:
    if not is_complex:
        return {"magnitude": _finite_range(arr)}
    mag = np.abs(arr)
    return {
        "magnitude": _finite_range(mag),
        "phase": {"lower": -float(np.pi), "upper": float(np.pi)},
        "real": _finite_range(arr.real),
        "imaginary": _finite_range(arr.imag),
        "logMagnitude": _finite_range(np.log1p(mag)),
    }


class ArrayVolume:
    """A `Volume` backed by an in-memory NumPy array.

    `array` is `(X, Y, Z, *extra_sizes)` in the axis order given — the first
    three axes are spatial, `dims` names the rest. `len(dims)` must equal
    `array.ndim - 3`.
    """

    def __init__(
        self,
        array: np.ndarray,
        *,
        dims: Iterable[str] | None = None,
        spacing: tuple[float, float, float] = (1.0, 1.0, 1.0),
        origin: tuple[float, float, float] | None = None,
        direction: list[float] | None = None,
        labels: dict[str, list[Any]] | None = None,
        unit: dict[str, str] | None = None,
    ) -> None:
        self.array = np.asarray(array)
        if self.array.ndim < 3:
            raise ValueError(f"volume needs >= 3 dimensions; got shape {self.array.shape}")
        self.dims = list(dims) if dims is not None else []
        n_extra = self.array.ndim - 3
        if len(self.dims) != n_extra:
            raise ValueError(
                f"dims has {len(self.dims)} name(s), array has {n_extra} axis/axes after (x, y, z)"
            )
        self._axis_of = {name: 3 + i for i, name in enumerate(self.dims)}
        self.spacing = tuple(float(s) for s in spacing)
        self.origin = None if origin is None else [float(v) for v in origin]
        self.direction = None if direction is None else [float(v) for v in direction]
        self.labels = labels or {}
        self.unit = unit or {}
        self._ranges: dict[str, Any] | None = None

        self.is_complex = bool(np.iscomplexobj(self.array))
        if self.is_complex:
            self.dtype = "complex64" if self.array.dtype == np.complex64 else "complex128"
        else:
            key = self.array.dtype.name
            self.dtype = key if key in _REAL_WIRE else "float32"

    @property
    def value_ranges(self) -> dict[str, Any]:
        """Per-representation ranges, computed once.

        `_value_ranges` walks the whole hypervolume (and, for complex data,
        builds two full-size temporaries); the array never changes after
        construction, so recomputing it on every `GET /v1/volumes/{id}` is pure
        waste.
        """
        if self._ranges is None:
            self._ranges = _value_ranges(self.array, self.is_complex)
        return self._ranges

    # ─── metadata ──────────────────────────────────────────────────────────
    def meta(self) -> dict[str, Any]:
        x, y, z = (int(v) for v in self.array.shape[:3])
        extra = []
        for name in self.dims:
            size = int(self.array.shape[self._axis_of[name]])
            entry: dict[str, Any] = {"name": name, "size": size}
            if name in self.labels:
                if len(self.labels[name]) != size:
                    raise ValueError(f"labels[{name!r}] length != axis size {size}")
                entry["labels"] = [str(v) for v in self.labels[name]]
            if name in self.unit:
                entry["unit"] = str(self.unit[name])
            extra.append(entry)
        m: dict[str, Any] = {
            "dims": [x, y, z],
            "spacing": list(self.spacing),
            "extra": extra,
            "dtype": self.dtype,
            "valueRanges": self.value_ranges,
        }
        if self.origin is not None:
            m["origin"] = self.origin
        if self.direction is not None:
            m["direction"] = self.direction
        return m

    @property
    def delivers_complex(self) -> bool:
        return self.is_complex

    # ─── slab ──────────────────────────────────────────────────────────────
    def _select_block(self, sel: dict[str, int]) -> np.ndarray:
        idx: list[Any] = [slice(None), slice(None), slice(None)]
        for name in self.dims:
            if name not in sel:
                raise BadRequestError(f"missing selection for axis {name!r}")
            i = int(sel[name])
            size = self.array.shape[self._axis_of[name]]
            if i < 0 or i >= size:
                raise BadRequestError(f"sel.{name}={i} out of range [0, {size})")
            idx.append(i)
        for name in sel:
            if name not in self._axis_of:
                raise BadRequestError(f"unknown axis {name!r}")
        return np.asarray(self.array[tuple(idx)])  # (X, Y, Z)

    def _slab_block(
        self,
        sel: dict[str, int],
        z: int | tuple[int, int] | None,
        level: int,
    ) -> np.ndarray:
        """(X, Y, Z) block for one selection. `z` is applied in full-resolution
        coordinates *before* the `level` pyramid stride, so a client always
        addresses z the same way regardless of `level`."""
        block = self._select_block(sel)

        if z is not None:
            zdim = block.shape[2]
            if isinstance(z, tuple):
                z0, z1 = int(z[0]), int(z[1])
            else:
                z0 = z1 = int(z)
            if z0 < 0 or z1 >= zdim or z0 > z1:
                raise BadRequestError(f"z={z} out of range [0, {zdim})")
            block = block[:, :, z0 : z1 + 1]

        if level and int(level) > 0:
            step = 2 ** int(level)
            block = block[::step, ::step, ::step]
        return block

    def _components(self, block: np.ndarray, repr_: str | None) -> int:
        """2 for a complex block served without a projection, else 1."""
        return 2 if (np.iscomplexobj(block) and repr_ is None) else 1

    def slab_nbytes(
        self,
        sel: dict[str, int],
        z: int | tuple[int, int] | None = None,
        repr_: str | None = None,
        level: int = 0,
    ) -> int:
        block = self._slab_block(sel, z, level)
        if repr_ is not None and repr_ not in _PROJECTIONS:
            raise BadRequestError(f"unknown representation: {repr_!r}")
        return int(block.size) * self._components(block, repr_) * 4  # float32

    def slab(
        self,
        sel: dict[str, int],
        z: int | tuple[int, int] | None = None,
        repr_: str | None = None,
        level: int = 0,
    ) -> bytes:
        block = self._slab_block(sel, z, level)

        if np.iscomplexobj(block):
            if repr_ is None:
                # A complex64 element *is* an interleaved [re, im] float32 pair,
                # so serialising the block in F order gives exactly the wire
                # layout (component fastest, then x, y, z) with one copy —
                # stacking real/imag first would build three full-size temporaries.
                return np.asarray(block, dtype=np.complex64).tobytes(order="F")
            block = _project(block, repr_)
            return np.ravel(np.asarray(block, dtype=np.float32), order="F").tobytes()

        if repr_ is not None and repr_ not in _PROJECTIONS:
            raise BadRequestError(f"unknown representation: {repr_!r}")
        # The slab wire format for a non-complex volume is always float32 — the
        # same contract the kernel slab server (`notebook-py/_encode.py`) and
        # both JS sources (`KernelSource`, `HttpSource`) rely on. `meta.dtype`
        # still reports the source precision for callers that care.
        return np.ravel(np.asarray(block, dtype=np.float32), order="F").tobytes()
