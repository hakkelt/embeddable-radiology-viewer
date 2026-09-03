# volview-server

Reference HTTP backend for the volumetric viewer. Fresh code — shares nothing
with the old `dataServer`.

## Run the demo

```bash
uv pip install -e ".[serve]"
volview-server --host 127.0.0.1 --port 8000
```

Synthetic volumes: `ct` (plain 3D `int16`), `mese` (6-echo `float32`),
`raw` (echo × channel complex64).

## API

```
GET  /v1/volumes                       -> { "volumes": [id, ...] }
GET  /v1/volumes/{id}                  -> VolumeMeta (JSON, named `extra` axes)
GET  /v1/volumes/{id}/slab             -> application/octet-stream (little-endian float32)
         ?sel.<axis>=<index>               one param per extra axis, by name
         &z=12  |  &z=0-31
         &repr=magnitude|real|imaginary|phase|logMagnitude
         &level=1                          resolution pyramid: spatial axes strided by 2**level
HEAD /v1/volumes/{id}/slab?...         -> Content-Length only, for client-side budgeting
```

- A non-complex volume's slab is always `float32`; `meta.dtype` still reports
  the source precision.
- Omit `repr` on a complex volume for raw interleaved `[re, im, ...]` samples;
  supply it for the projection. One rule, both sides of `deliversComplex`.
- An unknown axis name, an out-of-range index, or a bad `repr` is a `400` — a
  typo never silently returns index 0.

## Embed in an app

```python
from volview_server import ArrayVolume, VolumeStore, create_app

store = VolumeStore()
store.add("study1", ArrayVolume(my_array, dims=["time"], spacing=(1, 1, 1)))
app = create_app(store, cors_origins=["https://my-app.example"])
```

The frontend consumes it with `HttpSource` from `@volview/core`:

```ts
new HttpSource("http://127.0.0.1:8000", "study1", { deliversComplex: false })
```
