"""In-memory volume registry. Swap for a real store (object storage, a DB of
file handles, an on-the-fly reconstruction service) without touching `app.py`.
"""

from __future__ import annotations

from .volume import Volume


class VolumeStore:
    def __init__(self) -> None:
        self._volumes: dict[str, Volume] = {}

    def add(self, volume_id: str, volume: Volume) -> None:
        self._volumes[volume_id] = volume

    def get(self, volume_id: str) -> Volume | None:
        return self._volumes.get(volume_id)

    def ids(self) -> list[str]:
        return list(self._volumes)
