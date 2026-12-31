"""NumPy array -> (VolumeMeta, inline payload) for the frontend.

One documented layout rule, shared with `packages/core/src/model/group.ts`:
the flat sample buffer is **x fastest, then y, z, then the extra axes in
declared order** — i.e. `numpy.ravel(order="F")` of an array shaped
`(X, Y, Z, *extra_sizes)`. Complex data is interleaved `[re, im, ...]` with
the component the very fastest axis. A silent stride mistake here produces a
plausible-looking wrong image, so this is asserted by a test on both sides.

No axis is transposed on the caller's behalf and nothing is reduced or
combined: `view()` displays exactly the array it is handed.
"""

from __future__ import annotations

import base64
import gzip
import warnings
from dataclasses import dataclass
from functools import cached_property
from typing import Any

import numpy as np

# numpy dtype -> (VolumeMeta.dtype, InlineEncoding stem, on-wire numpy dtype)
_REAL_DTYPES = {
    "uint8": ("uint8", "uint8", np.uint8),
    "int16": ("int16", "int16", np.int16),
    "uint16": ("uint16", "uint16", np.uint16),
    "int8": ("int16", "int16", np.int16),
    "int32": ("float32", "float32", np.float32),
    "uint32": ("float32", "float32", np.float32),
    "int64": ("float32", "float32", np.float32),
    "float16": ("float32", "float32", np.float32),
    "float32": ("float32", "float32", np.float32),
    "float64": ("float32", "float32", np.float32),
}

EMBED_WARN_BYTES = 10 * 1024 * 1024

# `embed="auto"` never inlines a volume whose *decoded* payload exceeds this,
# regardless of how well it gzips: InlineSource holds the decoded buffer
# resident in the page, so a highly compressible multi-GB array would still
# blow the browser. Above this the gzip pass is skipped entirely and the
# volume is served from the kernel.
EMBED_AUTO_RAW_CEILING = 256 * 1024 * 1024


def _wire_nbytes(arr: np.ndarray, is_complex: bool, wire_dtype) -> int:
    per = 8 if is_complex else np.dtype(wire_dtype).itemsize
    return int(arr.size) * per


@dataclass
class EncodedVolume:
    meta: dict
    encoding: str | None  # e.g. "gzip-uint16"; None when kept kernel-side
    base64: str | None
    delivers_complex: bool
    raw: np.ndarray  # kept for the kernel-mode slab server
    preview: bool = False  # `meta` and `base64` are a downsampled copy of `raw`
    # Set when `meta` does not describe `raw` (a preview, or packed to uint16):
    # the arguments that do.
    raw_meta_args: dict | None = None

    @cached_property
    def raw_meta(self) -> dict:
        """Metadata of `raw`, which is what the slab server sends. Built on demand: it walks the whole array."""
        if self.raw_meta_args is None:
            return self.meta
        return build_meta(self.raw, **self.raw_meta_args)[0]


def _spatial_and_extra(shape: tuple[int, ...], dims: list[str] | None):
    ndim = len(shape)
    if ndim < 3:
        raise ValueError(f"volume needs at least 3 dimensions (x, y, z); got shape {shape}")
    n_extra = ndim - 3
    names = list(dims) if dims is not None else []
    if len(names) != n_extra:
        raise ValueError(
            f"dims has {len(names)} name(s) but the array has {n_extra} axis/axes "
            f"beyond (x, y, z). Pass dims={['axis'] * n_extra!r} or similar."
        )
    return shape[:3], list(zip(names, shape[3:]))


def _flatten(arr: np.ndarray, is_complex: bool, wire_dtype) -> bytes:
    if is_complex:
        # A complex64 element *is* an interleaved [re, im] float32 pair, so
        # serialising in F order already gives the wire layout (component
        # fastest, then x, y, z) with one copy instead of three temporaries.
        return np.asarray(arr, dtype=np.complex64).tobytes(order="F")
    return np.ravel(arr.astype(wire_dtype), order="F").tobytes()


def _finite_range(values: np.ndarray) -> dict:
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


def _value_ranges(arr: np.ndarray, is_complex: bool) -> dict:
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


# The narrowest tenth of the samples must span this many steps to be packed.
_MIN_STEPS = 32


def pack_uint16(arr: np.ndarray) -> tuple[np.ndarray, float, float] | None:
    """`(packed, slope, intercept)` for a real array, or None to leave it as it is.

    Whole numbers are packed only when that is exact: they may be labels. Other
    values are rounded to 1/65534 of the full range, and only if that is fine
    enough for the values that are there. One hot pixel can stretch the range
    until everything else falls on a handful of steps, and it would show.
    """
    if arr.dtype.kind not in "iuf" or arr.dtype.itemsize < 4 or arr.size == 0:
        return None
    lo, hi = float(arr.min()), float(arr.max())
    if not (np.isfinite(lo) and np.isfinite(hi)):
        return None

    if arr.dtype.kind != "f" or np.array_equal(arr, np.rint(arr)):
        if hi - lo > 65535 or max(abs(lo), abs(hi)) > 2**53:
            return None
        return (arr - arr.min()).astype(np.uint16), 1.0, lo

    step = (hi - lo) / 65534
    if not np.isfinite(step) or step <= 0:
        return None
    # An even sample is enough to see how the values are spread. Background is
    # left out: a constant loses nothing.
    values = arr.ravel(order="K")[:: max(1, arr.size // 1_000_000)].astype(np.float64)
    values = values[(values != 0) & (values != lo)]
    if values.size < 100:
        return None
    if np.diff(np.quantile(values, np.linspace(0, 1, 11))).min() < _MIN_STEPS * step:
        return None
    # The origin is a whole number of steps from zero, so zero stays exactly zero.
    first = np.floor(lo / step)
    packed = np.rint(arr.astype(np.float64) / step - first)
    return np.clip(packed, 0, 65535).astype(np.uint16), step, float(first * step)


def build_meta(
    arr: np.ndarray,
    *,
    dims: list[str] | None = None,
    spacing: tuple[float, float, float] = (1.0, 1.0, 1.0),
    origin: tuple[float, float, float] | None = None,
    direction: list[float] | None = None,
    labels: dict[str, list] | None = None,
    unit: dict[str, str] | None = None,
) -> tuple[dict, bool, Any]:
    is_complex = np.iscomplexobj(arr)
    (x, y, z), extra_pairs = _spatial_and_extra(arr.shape, dims)

    if is_complex:
        meta_dtype = "complex64" if arr.dtype == np.complex64 else "complex128"
        wire_dtype = np.float32
    else:
        key = arr.dtype.name
        if key not in _REAL_DTYPES:
            raise TypeError(f"unsupported array dtype: {arr.dtype}")
        meta_dtype, _stem, wire_dtype = _REAL_DTYPES[key]

    extra = []
    labels = labels or {}
    unit = unit or {}
    for name, size in extra_pairs:
        entry: dict = {"name": name, "size": int(size)}
        if name in labels:
            if len(labels[name]) != size:
                raise ValueError(
                    f"labels[{name!r}] has {len(labels[name])} entries, axis has {size}"
                )
            entry["labels"] = [str(v) for v in labels[name]]
        if name in unit:
            entry["unit"] = str(unit[name])
        extra.append(entry)

    meta = {
        "dims": [int(x), int(y), int(z)],
        "spacing": [float(s) for s in spacing],
        "extra": extra,
        "dtype": meta_dtype,
        "valueRanges": _value_ranges(arr, is_complex),
    }
    if origin is not None:
        meta["origin"] = [float(v) for v in origin]
    if direction is not None:
        meta["direction"] = [float(v) for v in direction]
    return meta, is_complex, wire_dtype


def encode(
    arr: np.ndarray,
    *,
    embed: bool | str = "auto",
    exact: bool = False,
    **meta_kwargs,
) -> EncodedVolume:
    """Encode `arr` for the widget. `embed` is 'auto' | True | False | 'preview'.

    Inlined samples are packed to uint16 where `pack_uint16` allows it, unless
    `exact` is set. The kernel always serves the array itself.
    """
    delivers_complex = bool(np.iscomplexobj(arr))
    if delivers_complex:
        stem = "complex64"
    else:
        if arr.dtype.name not in _REAL_DTYPES:
            raise TypeError(f"unsupported array dtype: {arr.dtype}")
        stem = _REAL_DTYPES[arr.dtype.name][1]

    if embed == "preview":
        # Downsample every spatial axis by 2 for the inline copy.
        # The meta is built from the downsampled array only; a live kernel builds
        # the full one when the frontend asks for it (`raw_meta`).
        sl = tuple(slice(None, None, 2) for _ in range(3)) + tuple(
            slice(None) for _ in range(arr.ndim - 3)
        )
        small = np.ascontiguousarray(arr[sl])
        # Half the voxels at twice the spacing: the volume keeps its physical size.
        spacing = tuple(2.0 * s for s in meta_kwargs.get("spacing", (1.0, 1.0, 1.0)))
        prev_meta, is_complex, prev_wire = build_meta(
            small, **{**meta_kwargs, "spacing": spacing}
        )
        raw_bytes, prev_meta, stem, _ = _inline_bytes(
            small, prev_meta, stem, prev_wire, exact
        )
        blob = gzip.compress(raw_bytes, 5)
        return EncodedVolume(
            meta=prev_meta,
            encoding=f"gzip-{stem}",
            base64=base64.b64encode(blob).decode("ascii"),
            delivers_complex=delivers_complex,
            raw=arr,
            preview=True,
            raw_meta_args=meta_kwargs,
        )

    meta, is_complex, wire_dtype = build_meta(arr, **meta_kwargs)

    if embed is False:
        return EncodedVolume(meta, None, None, delivers_complex, arr)

    # Cheap pre-check: skip the full transposed copy + gzip of a volume that
    # `auto` could never inline anyway.
    if (
        embed == "auto"
        and _wire_nbytes(arr, is_complex, wire_dtype) > EMBED_AUTO_RAW_CEILING
    ):
        _warn_not_embedded(_wire_nbytes(arr, is_complex, wire_dtype), "uncompressed")
        return EncodedVolume(meta, None, None, delivers_complex, arr)

    raw_bytes, inline_meta, stem, packed = _inline_bytes(arr, meta, stem, wire_dtype, exact)
    blob = gzip.compress(raw_bytes, 5)
    encoded_len = len(blob)

    if embed == "auto" and encoded_len > EMBED_WARN_BYTES:
        _warn_not_embedded(encoded_len, "gzip-encoded")
        return EncodedVolume(meta, None, None, delivers_complex, arr)

    if embed is True and encoded_len > EMBED_WARN_BYTES:
        warnings.warn(
            f"embedding {encoded_len / 1e6:.1f} MB (gzip-encoded) into the notebook; "
            "the file will carry every sample. Use embed='preview' or embed=False "
            "to avoid this.",
            stacklevel=2,
        )

    return EncodedVolume(
        meta=inline_meta,
        encoding=f"gzip-{stem}",
        base64=base64.b64encode(blob).decode("ascii"),
        delivers_complex=delivers_complex,
        raw=arr,
        raw_meta_args=meta_kwargs if packed else None,
    )


def _inline_bytes(
    arr: np.ndarray, meta: dict, stem: str, wire_dtype, exact: bool
) -> tuple[bytes, dict, str, bool]:
    """Samples to inline, the metadata and encoding that go with them, and whether they were packed."""
    is_complex = np.iscomplexobj(arr)
    packed = None if exact or is_complex else pack_uint16(arr)
    if packed is None:
        return _flatten(arr, is_complex, wire_dtype), meta, stem, False
    samples, slope, intercept = packed
    meta = {**meta, "dtype": "uint16", "slope": slope, "intercept": intercept}
    return _flatten(samples, False, np.uint16), meta, "uint16", True


def _warn_not_embedded(nbytes: int, kind: str) -> None:
    warnings.warn(
        f"volume not embedded: {nbytes / 1e6:.1f} MB ({kind}) is over the automatic "
        "limit. It is served from the kernel and will be missing from an exported "
        "notebook. Pass embed=True to include it anyway, embed='preview' to include "
        "a downsampled copy, or embed=False to silence this warning.",
        stacklevel=4,
    )


def slab_bytes(
    arr: np.ndarray,
    sel: dict[str, int],
    dims: list[str],
    z: Any = None,
    repr_: str | None = None,
) -> bytes:
    """Kernel-mode slab server: one 3D volume (or z-range) at `sel`, F-order bytes."""
    idx: list[Any] = [slice(None), slice(None), slice(None)]
    for name in dims:
        idx.append(int(sel[name]))
    block = arr[tuple(idx)]  # (X, Y, Z)

    if z is not None:
        if isinstance(z, (list, tuple)):
            block = block[:, :, int(z[0]) : int(z[1]) + 1]
        else:
            block = block[:, :, int(z) : int(z) + 1]

    if np.iscomplexobj(block):
        if repr_ is None:
            # Same one-copy trick as `_flatten`: a complex64 element *is* an
            # interleaved [re, im] float32 pair, so F-order bytes are already
            # the wire layout — stacking real/imag first built three temporaries.
            return np.asarray(block, dtype=np.complex64).tobytes(order="F")
        block = _project(block, repr_)

    return np.ravel(np.asarray(block, dtype=np.float32), order="F").tobytes()


def _project(block: np.ndarray, repr_: str) -> np.ndarray:
    """Complex -> real, one representation.

    Mirrors `kvader_server.volume._project` (and `project()` in
    `core/src/signal/SignalTransform.ts`) deliberately: `kvader` and
    `kvader-server` are independent distributions sharing only numpy, so
    importing across them would drag fastapi into notebooks or anywidget into
    the server. Any change here belongs in all three — the wire-format tests
    on both sides assert they agree.
    """
    if repr_ == "real":
        return block.real
    if repr_ == "imaginary":
        return block.imag
    if repr_ == "magnitude":
        return np.abs(block)
    if repr_ == "logMagnitude":
        return np.log1p(np.abs(block))
    if repr_ == "phase":
        return np.angle(block)
    raise ValueError(f"unknown representation: {repr_}")
