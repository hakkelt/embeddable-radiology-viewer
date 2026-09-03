"""Reference HTTP backend for the volumetric viewer.

`create_app(store)` returns a FastAPI application exposing:

    GET  /v1/volumes/{id}                 -> VolumeMeta (JSON, with named `extra` axes)
    GET  /v1/volumes/{id}/slab            -> application/octet-stream
             ?sel.<axis>=<index>              one param per extra axis, by name
             &z=12  |  &z=0-31
             &repr=magnitude|real|imaginary|phase|logMagnitude
             &level=1
    HEAD /v1/volumes/{id}/slab?...        -> Content-Length only

One rule on both sides of `deliversComplex`: omit `repr` on a complex volume
and you get raw interleaved complex samples; supply it and you get the
projection. An unknown axis name is a 400, never a silent index 0.
"""

from .app import create_app
from .store import VolumeStore
from .volume import ArrayVolume, Volume

__all__ = ["create_app", "VolumeStore", "ArrayVolume", "Volume"]
__version__ = "0.1.0"
