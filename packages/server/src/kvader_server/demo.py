"""`python -m kvader_server.demo` (or the `kvader-server` script): a running
server with a few synthetic volumes, for the playground and for manual testing.

    kvader-server --host 127.0.0.1 --port 8000
"""

from __future__ import annotations

import argparse
from typing import Any

import numpy as np

from .app import create_app
from .store import VolumeStore
from .volume import ArrayVolume

Dims = tuple[int, int, int]


def _ct(dims: Dims = (96, 96, 64)) -> np.ndarray:
    x, y, z = dims
    gx, gy, gz = np.meshgrid(
        np.linspace(-1, 1, x),
        np.linspace(-1, 1, y),
        np.linspace(-1, 1, z),
        indexing="ij",
    )
    r = np.sqrt(gx**2 + gy**2 + gz**2)
    body = np.where(r < 0.85, 300, -1000).astype(np.int16)
    body += np.where(r < 0.25, 500, 0).astype(np.int16)
    return body


def _mese(
    dims: Dims = (64, 64, 48), echoes: int = 6
) -> tuple[np.ndarray, list[str], dict[str, list[Any]], dict[str, str]]:
    base = np.clip(_ct(dims).astype(np.float32) + 1000, 0, None)
    te = [10, 20, 30, 40, 50, 60][:echoes]
    out = np.stack([base * np.exp(-t / 80.0) for t in te], axis=-1).astype(np.float32)
    return out, ["echo"], {"echo": te}, {"echo": "ms"}


def _complex_multicoil(
    dims: Dims = (48, 48, 32), echoes: int = 3, coils: int = 4
) -> tuple[np.ndarray, list[str]]:
    mag, _, _, _ = _mese(dims, echoes)
    rng = np.random.default_rng(0)
    vol = np.empty((*dims, echoes, coils), dtype=np.complex64)
    for c in range(coils):
        phase = rng.uniform(-np.pi, np.pi, size=dims)[..., None]
        vol[..., c] = mag * np.exp(1j * (phase + 0.1 * c))
    return vol, ["echo", "channel"]


def build_store() -> VolumeStore:
    store = VolumeStore()
    store.add("ct", ArrayVolume(_ct(), dims=[], spacing=(1.0, 1.0, 1.5)))
    mese, dims, labels, unit = _mese()
    store.add("mese", ArrayVolume(mese, dims=dims, labels=labels, unit=unit))
    raw, cdims = _complex_multicoil()
    store.add("raw", ArrayVolume(raw, dims=cdims))
    return store


app = create_app(build_store())


def main() -> None:
    parser = argparse.ArgumentParser(prog="kvader-server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    import uvicorn

    uvicorn.run(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
