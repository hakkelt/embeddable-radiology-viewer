import numpy as np
import pytest
from fastapi.testclient import TestClient

from kvader_server import ArrayVolume, VolumeStore, create_app


@pytest.fixture
def client() -> TestClient:
    store = VolumeStore()

    # voxel value == flat F-order index, so a stride mistake is visible
    x, y, z = 4, 3, 2
    ct = np.arange(x * y * z, dtype=np.uint16).reshape((x, y, z), order="F")
    store.add("ct", ArrayVolume(ct, dims=[], spacing=(1.0, 1.0, 2.0)))

    # (X, Y, Z, echo, channel): value encodes its own flat index
    xe = 2 * 2 * 2 * 3 * 2
    raw = np.arange(xe, dtype=np.float32).reshape((2, 2, 2, 3, 2), order="F")
    store.add(
        "mc",
        ArrayVolume(
            raw, dims=["echo", "channel"], labels={"echo": [10, 20, 30]}, unit={"echo": "ms"}
        ),
    )

    cx = np.arange(2 * 2 * 2 * 2, dtype=np.float32).reshape((2, 2, 2, 2), order="F")
    cvol = (cx + 1j * (cx + 100)).astype(np.complex64)
    store.add("cx", ArrayVolume(cvol, dims=["echo"]))

    return TestClient(create_app(store))


def test_meta_names_extra_axes(client):
    m = client.get("/v1/volumes/mc").json()
    assert m["dims"] == [2, 2, 2]
    assert m["extra"] == [
        {"name": "echo", "size": 3, "labels": ["10", "20", "30"], "unit": "ms"},
        {"name": "channel", "size": 2},
    ]
    assert m["dtype"] == "float32"


def test_ct_slab_is_float32_f_order(client):
    r = client.get("/v1/volumes/ct/slab")
    assert r.headers["content-type"] == "application/octet-stream"
    got = np.frombuffer(r.content, dtype=np.float32)
    assert np.array_equal(got, np.arange(4 * 3 * 2))


def test_z_single_and_range(client):
    one = np.frombuffer(client.get("/v1/volumes/ct/slab?z=1").content, dtype=np.float32)
    assert one.size == 4 * 3  # one XY slice
    assert one[0] == 4 * 3  # first voxel of z=1

    rng = np.frombuffer(client.get("/v1/volumes/ct/slab?z=0-1").content, dtype=np.float32)
    assert rng.size == 4 * 3 * 2


def test_malformed_z_is_400_not_500(client):
    for bad in ("-1", "3-", "1-2-3", "abc", "1-0"):
        r = client.get(f"/v1/volumes/ct/slab?z={bad}")
        assert r.status_code == 400, bad


def test_head_does_not_build_the_slab(client, monkeypatch):
    import kvader_server.volume as vol_mod

    def boom(*a, **k):
        raise AssertionError("HEAD built the slab bytes")

    monkeypatch.setattr(vol_mod.ArrayVolume, "slab", boom)
    r = client.head("/v1/volumes/ct/slab?z=0-1")
    assert r.status_code == 200
    assert int(r.headers["content-length"]) == 4 * 3 * 2 * 4


def test_level_then_z_addresses_z_in_full_res_coords(client):
    # ct is 4x3x2; level=1 strides x,y,z by 2 -> 2x2x1. z is full-res: z=0 valid, z=2 rejected.
    half = np.frombuffer(client.get("/v1/volumes/ct/slab?level=1&z=0").content, dtype=np.float32)
    assert half.size == 2 * 2 * 1
    assert client.get("/v1/volumes/ct/slab?level=1&z=1").status_code == 200
    assert client.get("/v1/volumes/ct/slab?level=1&z=2").status_code == 400


def test_selection_picks_the_right_group(client):
    # group index = echo + 3*channel ; F-order X,Y,Z,echo,channel
    block = np.frombuffer(
        client.get("/v1/volumes/mc/slab?sel.echo=2&sel.channel=1").content, dtype=np.float32
    )
    voxels = 2 * 2 * 2
    group = 2 + 3 * 1
    assert np.array_equal(block, np.arange(group * voxels, (group + 1) * voxels))


def test_unknown_axis_is_400_not_silent(client):
    r = client.get("/v1/volumes/mc/slab?sel.echo=0&sel.channel=0&sel.bogus=1")
    assert r.status_code == 400
    assert "bogus" in r.json()["detail"]


def test_out_of_range_index_is_400(client):
    assert client.get("/v1/volumes/mc/slab?sel.echo=9&sel.channel=0").status_code == 400


def test_complex_slab_without_repr_is_interleaved(client):
    body = np.frombuffer(client.get("/v1/volumes/cx/slab?sel.echo=0").content, dtype=np.float32)
    voxels = 2 * 2 * 2
    assert body.size == voxels * 2
    re, im = body[0::2], body[1::2]
    assert np.array_equal(re, np.arange(voxels, dtype=np.float32))
    assert np.array_equal(im, np.arange(voxels, dtype=np.float32) + 100)


def test_complex_slab_with_repr_is_projected_real(client):
    mag = np.frombuffer(
        client.get("/v1/volumes/cx/slab?sel.echo=0&repr=magnitude").content, dtype=np.float32
    )
    voxels = 2 * 2 * 2
    assert mag.size == voxels
    expected = np.abs(np.arange(voxels) + 1j * (np.arange(voxels) + 100))
    assert np.allclose(mag, expected)

    ph = np.frombuffer(
        client.get("/v1/volumes/cx/slab?sel.echo=1&repr=phase").content, dtype=np.float32
    )
    assert np.all(ph >= -np.pi) and np.all(ph <= np.pi)


def test_bad_repr_is_400(client):
    assert client.get("/v1/volumes/cx/slab?sel.echo=0&repr=nonsense").status_code == 400


def test_level_downsamples(client):
    full = np.frombuffer(client.get("/v1/volumes/ct/slab").content, dtype=np.float32)
    half = np.frombuffer(client.get("/v1/volumes/ct/slab?level=1").content, dtype=np.float32)
    assert full.size == 4 * 3 * 2
    assert half.size == 2 * 2 * 1  # ceil-strided by 2 on each axis


def test_head_reports_content_length_without_body(client):
    r = client.head("/v1/volumes/ct/slab?z=0")
    assert r.status_code == 200
    assert int(r.headers["content-length"]) == 4 * 3 * 4  # 12 float32
    assert r.content == b""


def test_missing_volume_is_404(client):
    assert client.get("/v1/volumes/nope").status_code == 404
    assert client.get("/v1/volumes/nope/slab").status_code == 404


@pytest.mark.parametrize("dtype", [np.float32, np.complex64])
def test_a_masked_volume_is_served_with_a_finite_range(dtype):
    vol = np.linspace(1, 5, 64).reshape((4, 4, 4)).astype(dtype)
    vol[1, 1, 1] = np.nan
    vol[2, 2, 2] = np.inf
    store = VolumeStore()
    store.add("t2", ArrayVolume(vol, dims=[]))
    res = TestClient(create_app(store)).get("/v1/volumes/t2")
    assert res.status_code == 200
    ranges = res.json()["valueRanges"]
    assert ranges["magnitude"] == {"lower": 1.0, "upper": 5.0}
    assert all(np.isfinite([r["lower"], r["upper"]]).all() for r in ranges.values())
