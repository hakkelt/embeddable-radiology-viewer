"""FastAPI wiring. All volume logic is in `volume.py`; this file is only
routing, query parsing and error mapping.
"""

from __future__ import annotations

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .store import VolumeStore
from .volume import BadRequest

_OCTET = "application/octet-stream"


def _parse_z(raw: str | None):
    if raw is None:
        return None
    if "-" in raw:
        a, b = raw.split("-", 1)
        return (int(a), int(b))
    return int(raw)


def _parse_selection(params) -> dict[str, int]:
    """`sel.<axis>=<index>` -> {axis: index}. A non-integer value is a 400."""
    sel: dict[str, int] = {}
    for key in params:
        if not key.startswith("sel."):
            continue
        axis = key[4:]
        try:
            sel[axis] = int(params[key])
        except ValueError as exc:
            raise BadRequest(f"sel.{axis} must be an integer") from exc
    return sel


def create_app(store: VolumeStore, *, cors_origins: list[str] | None = None) -> FastAPI:
    app = FastAPI(title="volview-server", version="0.1.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins if cors_origins is not None else ["*"],
        allow_methods=["GET", "HEAD", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["Content-Length"],
    )

    @app.exception_handler(BadRequest)
    async def _bad_request(_req: Request, exc: BadRequest) -> JSONResponse:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @app.get("/v1/volumes")
    def list_volumes() -> dict:
        return {"volumes": store.ids()}

    @app.get("/v1/volumes/{volume_id}")
    def get_meta(volume_id: str) -> Response:
        vol = store.get(volume_id)
        if vol is None:
            return JSONResponse(status_code=404, content={"detail": "no such volume"})
        return JSONResponse(content=vol.meta())

    def _slab_bytes(volume_id: str, request: Request) -> bytes:
        vol = store.get(volume_id)
        if vol is None:
            raise BadRequest("no such volume")  # 400 keeps one error path; 404 also fine
        params = request.query_params
        sel = _parse_selection(params)
        z = _parse_z(params.get("z"))
        repr_ = params.get("repr")
        level = int(params.get("level", 0))
        return vol.slab(sel, z=z, repr_=repr_, level=level)

    @app.get("/v1/volumes/{volume_id}/slab")
    def get_slab(volume_id: str, request: Request) -> Response:
        if store.get(volume_id) is None:
            return JSONResponse(status_code=404, content={"detail": "no such volume"})
        data = _slab_bytes(volume_id, request)
        return Response(content=data, media_type=_OCTET)

    @app.head("/v1/volumes/{volume_id}/slab")
    def head_slab(volume_id: str, request: Request) -> Response:
        if store.get(volume_id) is None:
            return Response(status_code=404)
        data = _slab_bytes(volume_id, request)
        return Response(
            status_code=200,
            media_type=_OCTET,
            headers={"Content-Length": str(len(data))},
        )

    return app
