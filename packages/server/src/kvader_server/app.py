"""FastAPI wiring. All volume logic is in `volume.py`; this file is only
routing, query parsing and error mapping.
"""

from __future__ import annotations

from collections.abc import Mapping

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .store import VolumeStore
from .volume import BadRequestError

_OCTET = "application/octet-stream"


def _parse_z(raw: str | None) -> int | tuple[int, int] | None:
    """`z=12` -> 12, `z=0-31` -> (0, 31). Non-negative ints only; anything else is a 400."""
    if raw is None:
        return None
    try:
        if "-" in raw:
            a, b = raw.split("-", 1)
            lo, hi = int(a), int(b)
            if lo < 0 or hi < 0 or lo > hi:
                raise ValueError
            return (lo, hi)
        z = int(raw)
        if z < 0:
            raise ValueError
        return z
    except ValueError as exc:
        raise BadRequestError(f"z={raw!r} must be a non-negative int or 'lo-hi' range") from exc


def _parse_selection(params: Mapping[str, str]) -> dict[str, int]:
    """`sel.<axis>=<index>` -> {axis: index}. A non-integer value is a 400."""
    sel: dict[str, int] = {}
    for key in params:
        if not key.startswith("sel."):
            continue
        axis = key[4:]
        try:
            sel[axis] = int(params[key])
        except ValueError as exc:
            raise BadRequestError(f"sel.{axis} must be an integer") from exc
    return sel


def _slab_params(
    request: Request,
) -> tuple[dict[str, int], int | tuple[int, int] | None, str | None, int]:
    params = request.query_params
    try:
        level = int(params.get("level", 0))
    except ValueError as exc:
        raise BadRequestError("level must be an integer") from exc
    return (
        _parse_selection(params),
        _parse_z(params.get("z")),
        params.get("repr"),
        level,
    )


def create_app(store: VolumeStore, *, cors_origins: list[str] | None = None) -> FastAPI:
    app = FastAPI(title="kvader-server", version="0.1.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins if cors_origins is not None else ["*"],
        allow_methods=["GET", "HEAD", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["Content-Length"],
    )

    @app.exception_handler(BadRequestError)
    async def _bad_request(_req: Request, exc: BadRequestError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @app.get("/v1/volumes")
    def list_volumes() -> dict[str, list[str]]:
        return {"volumes": store.ids()}

    @app.get("/v1/volumes/{volume_id}")
    def get_meta(volume_id: str) -> Response:
        vol = store.get(volume_id)
        if vol is None:
            return JSONResponse(status_code=404, content={"detail": "no such volume"})
        return JSONResponse(content=vol.meta())

    @app.get("/v1/volumes/{volume_id}/slab")
    def get_slab(volume_id: str, request: Request) -> Response:
        vol = store.get(volume_id)
        if vol is None:
            return JSONResponse(status_code=404, content={"detail": "no such volume"})
        sel, z, repr_, level = _slab_params(request)
        return Response(content=vol.slab(sel, z=z, repr_=repr_, level=level), media_type=_OCTET)

    @app.head("/v1/volumes/{volume_id}/slab")
    def head_slab(volume_id: str, request: Request) -> Response:
        vol = store.get(volume_id)
        if vol is None:
            return Response(status_code=404)
        sel, z, repr_, level = _slab_params(request)
        # Do not build the slab just to measure it — compute the length.
        nbytes = vol.slab_nbytes(sel, z=z, repr_=repr_, level=level)
        return Response(status_code=200, media_type=_OCTET, headers={"Content-Length": str(nbytes)})

    return app
