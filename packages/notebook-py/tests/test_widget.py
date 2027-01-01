import base64
import hashlib
import json
import pathlib
import struct
import zlib

import numpy as np
import pytest

import kvader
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
    assert repr(w) == "kvader viewer, 8 × 8 × 4 float32. Run this cell to use it."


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


WIDGET = "application/vnd.jupyter.widget-view+json"


def test_inlined_samples_make_a_page_of_their_own():
    a = np.zeros((8, 8, 4), dtype=np.uint16)
    data, _ = view(a, toolbar={"extra": [{"label": "</script>"}]})._repr_mimebundle_()
    assert WIDGET not in data
    assert data["text/html"].count("</script>") == 1


def test_samples_in_the_kernel_need_the_widget():
    a = np.zeros((8, 8, 4), dtype=np.uint16)
    for w in (view(a, embed=False), view(a, compare=a, embed=False)):
        data, _ = w._repr_mimebundle_()
        assert WIDGET in data
        assert "text/html" not in data
    preview, _ = view(a, embed="preview")._repr_mimebundle_()
    assert WIDGET in preview
    assert "text/html" in preview


def pixels(w):
    """Decode the still picture: unfiltered 8-bit grey."""
    png = base64.b64decode(w._repr_mimebundle_()[0]["image/png"])
    width, height = struct.unpack(">II", png[16:24])
    start = png.index(b"IDAT")
    (size,) = struct.unpack(">I", png[start - 4 : start])
    rows = np.frombuffer(zlib.decompress(png[start + 4 : start + 4 + size]), np.uint8)
    return rows.reshape(height, width + 1)[:, 1:]


def test_the_still_picture_shows_the_three_planes():
    a = np.zeros((8, 4, 2), dtype=np.float32)
    a[0] = 1  # the side with low x
    a[:, :, 1] += 2  # the top
    a[7, 0, 0] = np.nan
    axial, coronal, sagittal = np.split(pixels(view(a, spacing=(1, 1, 2))), 3, axis=1)
    assert axial.shape == (256, 256)
    assert axial[128, 5] == 255 and axial[128, 250] == 170  # x runs right
    assert axial[60, 128] == 0 and axial[196, 128] == 0  # 8 mm wide, 4 mm high
    assert coronal[70, 250] == 170 and coronal[186, 250] == 0  # high z is up
    assert sagittal[70, 128] == 170 and sagittal[70, 60] == 0
    assert pixels(view(a, layout="single")).shape == (256, 256)


def test_the_still_picture_follows_the_arguments():
    a = np.zeros((4, 4, 4, 2), dtype=np.complex64)
    a[..., 1] = 1j
    w = view(a, dims=["time"], select={"time": 1}, repr="imaginary", layout="single")
    assert (pixels(w) == 255).all()
    assert (pixels(view(a, dims=["time"], repr="imaginary", layout="single")) == 0).all()
    w = view(a[..., 0], compare=a[..., 1], layout="single", split=25, embed=False)
    assert (pixels(w)[:, :64] == 0).all()


def test_the_default_for_embed_can_be_set(monkeypatch):
    a = np.zeros((8, 8, 4), dtype=np.uint16)
    monkeypatch.setattr(kvader.options, "embed", False)
    assert view(a)._config["primary"]["embed"] is None
    assert view(a, embed=True)._config["primary"]["embed"] is not None
    monkeypatch.setattr(kvader.options, "embed", "yes")
    with pytest.raises(ValueError, match="embed is"):
        view(a)


def test_viewers_load_the_same_bundle_from_npm():
    page = view(np.zeros((8, 8, 4), dtype=np.uint16))._repr_mimebundle_()[0]["text/html"]
    bundle = pathlib.Path(kvader.__file__).parent / "static" / "widget.js"
    digest = base64.b64encode(hashlib.sha384(bundle.read_bytes()).digest()).decode()
    assert f'"sha384-{digest}"' in page
    assert f"/npm/@kvaderjs/ui@{kvader.__version__}/dist/widget.js" in page
    assert len(page) < 10_000


def test_stored_code_counts_once_it_has_been_shown(monkeypatch):
    monkeypatch.setattr("kvader._widget._stored", False)
    a = np.zeros((8, 8, 4), dtype=np.uint16)

    def waits():
        return "= 0; true &&" in view(a)._repr_mimebundle_()[0]["text/html"]

    stored = kvader.store_code()
    assert not waits()
    assert "__kvaderCode ??=" in stored._repr_html_()
    assert waits()


def test_changes_are_kept_where_asked(monkeypatch):
    shown, updated = [], []
    monkeypatch.setattr("kvader._channel.display", lambda w, **_: shown.append(w))
    monkeypatch.setattr(
        "kvader._channel.update_display", lambda h, **_: updated.append(h["text/html"])
    )
    a = np.zeros((8, 8, 4), dtype=np.uint16)

    def page(**kwargs):
        return view(a, **kwargs)._repr_mimebundle_()[0]["text/html"]

    assert "if (false) attempt(keep)" in page(keep=False)
    assert "if (true) attempt(keep)" in page()
    assert not shown
    monkeypatch.setattr(kvader.options, "keep", "notebook")
    html = page()
    (channel,) = shown
    assert f"kvader-state-{channel.page_id}" in html
    channel.state = '{"label": "</script>"}'
    assert updated[-1].count("</script>") == 1
    with pytest.raises(ValueError, match="keep is"):
        view(a, keep=True)
