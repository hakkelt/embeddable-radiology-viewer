import json

import numpy as np
import pytest

from volview import VolumeViewer, view


def test_view_plain_3d_builds_config_with_no_extra():
    w = view(np.zeros((8, 8, 4), dtype=np.uint16))
    assert isinstance(w, VolumeViewer)
    assert w._config["primary"]["meta"]["extra"] == []
    assert w._config["comparison"] is None
    state = json.loads(w._state)
    assert state["version"] == 1 and state["selection"] == {}


def test_view_time_axis_and_initial_state():
    w = view(np.zeros((8, 8, 4, 6), dtype=np.uint16), dims=["time"], select={"time": 2}, fps=15)
    assert w._config["primary"]["meta"]["extra"][0]["name"] == "time"
    state = json.loads(w._state)
    assert state["selection"] == {"time": 2}
    assert state["playback"] == {"fps": 15, "loop": "wrap"}


def test_view_dims_mismatch_raises():
    with pytest.raises(ValueError):
        view(np.zeros((8, 8, 4, 6), dtype=np.uint16), dims=[])


def test_compare_populates_both_sides_and_divider():
    a = np.zeros((8, 8, 4), dtype=np.uint16)
    w = view(a, compare=a, split=40, links={"voi": "offset"})
    assert w._config["comparison"] is not None
    state = json.loads(w._state)
    assert state["divider"] == 40 and state["links"] == {"voi": "offset"}


def test_kernel_mode_slab_roundtrip_through_msg_handler():
    arr = np.arange(2 * 2 * 2 * 3, dtype=np.float32).reshape((2, 2, 2, 3), order="F")
    w = view(arr, dims=["time"], embed=False)
    assert w._config["primary"]["embed"] is None

    sent: list = []
    w.send = lambda content, buffers=None: sent.append((content, buffers))  # type: ignore

    w._handle_msg(w, {"op": "getMeta", "_id": 1, "_target": "primary"}, [])
    assert sent[-1][0]["meta"]["extra"][0]["name"] == "time"

    w._handle_msg(w, {"op": "getSlab", "_id": 2, "_target": "primary", "sel": {"time": 1}}, [])
    content, buffers = sent[-1]
    assert content == {"_id": 2}
    got = np.frombuffer(buffers[0], dtype=np.float32)
    assert np.array_equal(got, arr[:, :, :, 1].ravel(order="F"))
