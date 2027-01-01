import json

import numpy as np
import pytest

from kvader import KvaderViewer, view


def test_view_plain_3d_builds_config_with_no_extra():
    w = view(np.zeros((8, 8, 4), dtype=np.uint16))
    assert isinstance(w, KvaderViewer)
    assert w._config["primary"]["meta"]["extra"] == []
    assert w._config["comparison"] is None
    state = json.loads(w._state)
    assert state["version"] == 1 and state["selection"] == {}


def test_repr_names_the_data_and_what_to_do():
    w = view(np.zeros((8, 8, 4), dtype=np.float32))
    assert repr(w) == "kvader viewer, 8 × 8 × 4 float32. Run this cell to show it."


def test_view_time_axis_and_initial_state():
    w = view(np.zeros((8, 8, 4, 6), dtype=np.uint16), dims=["time"], select={"time": 2}, fps=15)
    assert w._config["primary"]["meta"]["extra"][0]["name"] == "time"
    state = json.loads(w._state)
    assert state["selection"] == {"time": 2}
    assert state["playback"] == {"fps": 15, "loop": "wrap"}


def test_view_dims_mismatch_raises():
    with pytest.raises(ValueError, match="but dims="):
        view(np.zeros((8, 8, 4, 6), dtype=np.uint16), dims=[])


def test_compare_populates_both_sides_and_divider():
    a = np.zeros((8, 8, 4), dtype=np.uint16)
    w = view(a, compare=a, split=40, links={"voi": "offset"})
    assert w._config["comparison"] is not None
    state = json.loads(w._state)
    assert state["divider"] == 40 and state["links"] == {"voi": "offset"}


def from_browser(widget, data):
    """Deliver a message the way the comm does, through ipywidgets."""
    widget._handle_msg({"content": {"data": data}, "buffers": []})


def test_the_view_comes_back_from_the_browser():
    w = view(np.zeros((4, 4, 4), dtype=np.float32), embed=False)
    from_browser(w, {"method": "update", "state": {"_state": "new"}, "buffer_paths": []})
    assert w._state == "new"


def test_kernel_mode_slab_roundtrip_through_msg_handler():
    arr = np.arange(2 * 2 * 2 * 3, dtype=np.float32).reshape((2, 2, 2, 3), order="F")
    w = view(arr, dims=["time"], embed=False)
    assert w._config["primary"]["embed"] is None

    sent: list = []
    w.send = lambda content, buffers=None: sent.append((content, buffers))  # type: ignore

    from_browser(
        w, {"method": "custom", "content": {"op": "getMeta", "_id": 1, "_target": "primary"}}
    )
    assert sent[-1][0]["meta"]["extra"][0]["name"] == "time"

    from_browser(
        w,
        {
            "method": "custom",
            "content": {"op": "getSlab", "_id": 2, "_target": "primary", "sel": {"time": 1}},
        },
    )
    content, buffers = sent[-1]
    assert content == {"_id": 2}
    got = np.frombuffer(buffers[0], dtype=np.float32)
    assert np.array_equal(got, arr[:, :, :, 1].ravel(order="F"))


def test_preview_is_replaced_by_the_full_volume_while_the_kernel_lives():
    arr = np.arange(8 * 8 * 4, dtype=np.float32).reshape((8, 8, 4), order="F")
    w = view(arr, spacing=(1.0, 1.0, 3.0), embed="preview")
    side = w._config["primary"]
    assert side["preview"] is True and side["embed"] is not None
    assert side["meta"]["dims"] == [4, 4, 2] and side["meta"]["spacing"] == [2.0, 2.0, 6.0]

    sent: list = []
    w.send = lambda content, buffers=None: sent.append((content, buffers))  # type: ignore
    from_browser(
        w, {"method": "custom", "content": {"op": "getMeta", "_id": 1, "_target": "primary"}}
    )
    meta = sent[-1][0]["meta"]
    assert meta["dims"] == [8, 8, 4] and meta["spacing"] == [1.0, 1.0, 3.0]
    assert meta["valueRanges"]["magnitude"]["upper"] == arr.max()

    from_browser(
        w,
        {
            "method": "custom",
            "content": {"op": "getSlab", "_id": 2, "_target": "primary", "sel": {}},
        },
    )
    got = np.frombuffer(sent[-1][1][0], dtype=np.float32)
    assert np.array_equal(got, arr.ravel(order="F"))


def test_only_a_preview_is_marked_as_one():
    assert view(np.zeros((4, 4, 4), dtype=np.uint8))._config["primary"]["preview"] is False


def test_toolbar_options_reach_the_page():
    look = {"theme": {"base": "stone", "accent": "#ff7ac6"}, "position": "left"}
    assert view(np.zeros((4, 4, 2)), toolbar=look)._config["toolbar"] == look
    assert view(np.zeros((4, 4, 2)))._config["toolbar"] is None
