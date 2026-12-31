import base64
import gzip

import numpy as np
import pytest

from kvader._encode import encode, slab_bytes


def _decode(enc):
    blob = base64.b64decode(enc.base64)
    return np.frombuffer(
        gzip.decompress(blob), dtype=np.float32 if "float32" in enc.encoding else None
    )


def test_plain_3d_has_no_extra_and_round_trips_layout():
    # voxel value encodes its own flat F-order index, so a stride mistake is visible
    x, y, z = 4, 3, 2
    arr = np.arange(x * y * z, dtype=np.uint16).reshape((x, y, z), order="F")
    enc = encode(arr, dims=[])
    assert enc.meta["extra"] == []
    assert enc.meta["dims"] == [4, 3, 2]
    raw = gzip.decompress(base64.b64decode(enc.base64))
    got = np.frombuffer(raw, dtype=np.uint16)
    assert np.array_equal(got, np.arange(x * y * z))


def test_extra_axis_declared_order_is_slowest():
    # group index = e0 + size0*e1 ; within a group x fastest (F order of X,Y,Z,S0,S1)
    x, y, z, s0, s1 = 2, 2, 2, 3, 2
    arr = np.arange(x * y * z * s0 * s1, dtype=np.float32).reshape((x, y, z, s0, s1), order="F")
    enc = encode(arr, dims=["echo", "channel"], exact=True)
    assert [d["name"] for d in enc.meta["extra"]] == ["echo", "channel"]
    got = np.frombuffer(gzip.decompress(base64.b64decode(enc.base64)), dtype=np.float32)
    assert np.array_equal(got, np.arange(arr.size))


def test_dims_length_mismatch_fails_loudly():
    arr = np.zeros((4, 4, 4, 5), dtype=np.uint16)
    with pytest.raises(ValueError, match="dims has 0 name"):
        encode(arr, dims=[])
    with pytest.raises(ValueError, match="dims has 2 name"):
        encode(arr, dims=["time", "echo"])


def test_complex_is_interleaved_re_im_and_delivers_complex():
    arr = (np.arange(8) + 1j * np.arange(8)).astype(np.complex128).reshape((2, 2, 2), order="F")
    enc = encode(arr, dims=[])
    assert enc.delivers_complex
    assert enc.meta["dtype"] == "complex128"
    assert enc.meta["valueRanges"]["phase"] == {
        "lower": pytest.approx(-np.pi),
        "upper": pytest.approx(np.pi),
    }
    got = np.frombuffer(gzip.decompress(base64.b64decode(enc.base64)), dtype=np.float32)
    assert np.array_equal(got[0::2], arr.ravel(order="F").real)
    assert np.array_equal(got[1::2], arr.ravel(order="F").imag)


def test_embed_auto_falls_back_to_kernel_when_large(monkeypatch):
    monkeypatch.setattr("kvader._encode.EMBED_WARN_BYTES", 8)
    arr = np.zeros((16, 16, 16), dtype=np.uint16)
    with pytest.warns(UserWarning, match="missing from an exported"):
        enc = encode(arr, dims=[], embed="auto")
    assert enc.base64 is None and enc.encoding is None


def test_embed_auto_skips_gzip_above_the_raw_ceiling(monkeypatch):
    monkeypatch.setattr("kvader._encode.EMBED_AUTO_RAW_CEILING", 8)
    calls = []
    real_compress = __import__("gzip").compress
    monkeypatch.setattr(
        "kvader._encode.gzip.compress",
        lambda *a, **k: (calls.append(1), real_compress(*a, **k))[1],
    )
    arr = np.zeros((16, 16, 16), dtype=np.uint16)
    with pytest.warns(UserWarning, match="missing from an exported"):
        enc = encode(arr, dims=[], embed="auto")
    assert enc.base64 is None
    assert calls == []  # never gzipped


def test_embed_true_warns_but_still_embeds(monkeypatch):
    monkeypatch.setattr("kvader._encode.EMBED_WARN_BYTES", 8)
    arr = np.zeros((16, 16, 16), dtype=np.uint16)
    with pytest.warns(UserWarning, match="embedding"):
        enc = encode(arr, dims=[], embed=True)
    assert enc.base64 is not None


def test_embed_false_keeps_raw_for_slab_server():
    arr = np.arange(2 * 2 * 2 * 3, dtype=np.float32).reshape((2, 2, 2, 3), order="F")
    enc = encode(arr, dims=["time"], embed=False)
    assert enc.base64 is None
    b = slab_bytes(enc.raw, {"time": 1}, ["time"])
    got = np.frombuffer(b, dtype=np.float32)
    assert np.array_equal(got, arr[:, :, :, 1].ravel(order="F"))


def test_slab_server_projects_complex_when_repr_given():
    arr = (np.ones((2, 2, 2)) + 1j * np.ones((2, 2, 2))).astype(np.complex64)
    b = slab_bytes(arr, {}, [], repr_="phase")
    got = np.frombuffer(b, dtype=np.float32)
    assert np.allclose(got, np.pi / 4)


def test_preview_downsamples_spatial_axes():
    arr = np.zeros((8, 8, 8, 2), dtype=np.uint16)
    enc = encode(arr, dims=["time"], embed="preview", spacing=(1.0, 1.0, 3.0))
    assert enc.meta["dims"] == [4, 4, 4]
    assert list(enc.meta["spacing"]) == [2.0, 2.0, 6.0]  # same physical size
    assert enc.base64 is not None


def _unpack(enc):
    raw = np.frombuffer(gzip.decompress(base64.b64decode(enc.base64)), dtype=np.uint16)
    return raw * enc.meta["slope"] + enc.meta["intercept"]


def _map(shape=(24, 24, 12)):
    rng = np.random.default_rng(0)
    arr = 80 + 10 * rng.standard_normal(shape)
    arr[:4] = 0  # background
    return arr


def test_fractional_values_are_packed_within_half_a_step():
    arr = _map()
    enc = encode(arr, dims=[])
    assert enc.encoding == "gzip-uint16" and enc.meta["dtype"] == "uint16"
    flat = arr.ravel(order="F")
    back = _unpack(enc)
    assert np.abs(back - flat).max() <= enc.meta["slope"] * 0.501
    assert np.all(back[flat == 0] == 0)
    assert enc.meta["valueRanges"]["magnitude"]["upper"] == arr.max()
    assert len(enc.base64) < 0.7 * len(encode(arr, dims=[], exact=True).base64)


def test_zero_stays_zero_when_the_range_spans_it():
    arr = _map() - 80
    arr[:4] = 0
    enc = encode(arr, dims=[])
    assert enc.encoding == "gzip-uint16"
    assert np.all(_unpack(enc)[arr.ravel(order="F") == 0] == 0)


@pytest.mark.parametrize("dtype", [np.int32, np.int64, np.float32, np.float64])
def test_whole_numbers_are_packed_exactly(dtype):
    arr = np.arange(-1000, -1000 + 4 * 4 * 4 * 7, 7).reshape((4, 4, 4)).astype(dtype)
    enc = encode(arr, dims=[])
    assert enc.encoding == "gzip-uint16"
    assert np.array_equal(_unpack(enc), arr.ravel(order="F"))


def test_int32_extremes_do_not_wrap():
    arr = np.full((4, 4, 4), np.iinfo(np.int32).min, dtype=np.int32)
    arr[0, 0, 0] += 5
    assert np.array_equal(_unpack(encode(arr, dims=[])), arr.ravel(order="F"))


def _hot_pixel():
    arr = _map()
    arr[10, 10, 5] = 1e6
    return arr


def _two_scales():
    arr = _map()
    arr[12:] *= 1e6
    return arr


def _with_nan():
    arr = _map()
    arr[0, 0, 0] = np.nan
    return arr


@pytest.mark.parametrize(
    "arr",
    [
        _hot_pixel(),
        _two_scales(),
        _with_nan(),
        np.arange(64, dtype=np.int32).reshape((4, 4, 4)) * 5000,  # labels: exact or not at all
        _map().astype(np.complex64),
        np.full((4, 4, 4), 0.5),
    ],
    ids=["hot pixel", "two scales", "nan", "wide integers", "complex", "constant"],
)
def test_data_that_would_suffer_is_not_packed(arr):
    enc = encode(arr, dims=[])
    assert "uint16" not in enc.encoding and "slope" not in enc.meta


def test_exact_turns_packing_off():
    assert encode(_map(), dims=[], exact=True).encoding == "gzip-float32"


def test_the_kernel_describes_and_serves_the_array_itself():
    arr = _map().astype(np.float32)
    enc = encode(arr, dims=[])
    assert enc.raw_meta["dtype"] == "float32" and "slope" not in enc.raw_meta
    got = np.frombuffer(slab_bytes(enc.raw, sel={}, dims=[]), dtype=np.float32)
    assert np.array_equal(got, arr.ravel(order="F"))


def test_a_packed_preview_is_still_marked_as_one():
    enc = encode(_map(), dims=[], embed="preview")
    assert enc.preview and enc.encoding == "gzip-uint16"
    assert enc.raw_meta["dims"] == [24, 24, 12] and enc.raw_meta["dtype"] == "float32"


@pytest.mark.parametrize("bad", [np.nan, np.inf, -np.inf])
def test_the_display_range_skips_what_is_not_finite(bad):
    arr = np.linspace(-3, 5, 64).reshape((4, 4, 4))
    arr[1, 1, 1] = bad
    assert encode(arr, dims=[]).meta["valueRanges"]["magnitude"] == {"lower": -3.0, "upper": 5.0}

    cplx = encode(arr.astype(np.complex64), dims=[]).meta["valueRanges"]
    assert all(np.isfinite([r["lower"], r["upper"]]).all() for r in cplx.values())
    assert cplx["magnitude"]["upper"] == 5.0


def test_a_volume_of_only_nan_still_has_a_range():
    enc = encode(np.full((2, 2, 2), np.nan), dims=[])
    assert enc.meta["valueRanges"]["magnitude"] == {"lower": 0.0, "upper": 1.0}
