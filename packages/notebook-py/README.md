# kvader

Embeddable N-dimensional volume viewer for Jupyter notebooks. An
[anywidget](https://anywidget.dev) frontend over `@kvaderjs/ui`.

```bash
pip install kvader
```

```python
import numpy as np
from kvader import view

# plain 3D — no dims argument, nothing extra rendered
view(ct, spacing=(1, 1, 1), layout="mpr+3d")

# extra axes named positionally after x, y, z
view(series, dims=["time"], fps=10)                    # arms the player
view(mese,   dims=["echo"], labels={"echo": [10, 20, 30]}, unit={"echo": "ms"})
view(raw,    dims=["echo", "channel"], select={"channel": 0}, repr="logMagnitude")
view(pre, compare=post, split=50, links={"voi": "offset"})
```

`dims` names the axes after the first three; `len(dims)` must equal
`array.ndim - 3` or the call fails. `"time"` is the one reserved name. Arrays
are taken in the axis order given — nothing is transposed, reduced, or
combined. Coil combination, repetition averaging and projection along an axis
are the caller's job in NumPy.

`compare=` takes a volume with the same axes, which may differ in length: the shorter
one stays on its last position. Or it takes a single volume, to hold against a series.

`direction` is the 3×3 direction cosine matrix, flattened row by row, in LPS
coordinates (SimpleITK's `GetDirection()`). With it, slices are placed as they
lie in the patient and labelled L/R, A/P and S/I; without it there are no labels.

NaN and infinite voxels are left out of the display range. NaN is drawn
like the lowest value, so as black, and a probe reads it as NaN.

## Look

`toolbar=` sets the colours, icons and placement of the controls:

```python
view(ct, toolbar={"theme": "stone", "icons": "tabler", "position": "left"})
view(ct, toolbar={"theme": {"base": "graphite", "accent": "#ff7ac6"}})
```

The [options](https://hakkelt.github.io/kvader/web#controls) are those of the web viewer.

## Embed policy (`embed=`)

| value       | behaviour |
|-------------|-----------|
| `"auto"`    | inline when the gzip-encoded payload is < 10 MB, else kernel-only with a warning |
| `True`      | always inline; warns with the measured encoded size when > 10 MB |
| `False`     | kernel-only — slabs fetched lazily while the kernel is alive |
| `"preview"` | inline a 2×-downsampled volume; a live kernel replaces it with the full one, an export keeps the preview |

`kvader.options.embed = False` sets the default for the rest of the session. A value given to `view(...)` wins.

Inlined `float32`, `float64`, `int32` and `int64` samples are packed to `uint16`,
which roughly halves noisy data. Whole numbers are packed only when nothing is lost.
Other values are rounded to 1/65534 of the volume's range, so a probe can differ
from the array in the fifth digit of that range. A volume where that would be too
coarse (one very bright pixel, for example) or that holds NaN is left as it is.
Pass `exact=True` to never round. The kernel always serves the array itself.

Complex multi-coil data embeds the raw complex samples (16× the real-`uint16`
size), so switching the representation and every axis position survive export.

## Saving and exporting

A viewer with inlined data is a piece of HTML, and the notebook keeps it. It works when you open
the notebook again in JupyterLab, Jupyter Notebook or VS Code, and in any HTML export, without a kernel:

```bash
jupyter nbconvert --to html notebook.ipynb
```

Measurements, windows and other settings you change in a viewer are kept too. `keep=` says where:

| value | behaviour |
|---|---|
| `"browser"` | in your browser, so they are there when you open the same page in it again, but not for someone else |
| `"notebook"` | also in the notebook, so they go where the file goes |
| `False` | nowhere |

`kvader.options.keep = "notebook"` sets the default for the rest of the session. Storing in the notebook needs the
kernel that ran the cell: save the notebook afterwards, and if the kernel was stopped, run the cell again before you
change more. In VS Code, run it again after reloading the window too. Running a cell again always starts afresh.

The notebook holds the data, but not the code of the viewer. The browser loads that (0.9 MB, then cached) from
[jsDelivr](https://www.jsdelivr.com), and uses it only if it is exactly the file that came with your
Python package. To work without a network, put this in a cell of its own above the viewers:

```python
kvader.store_code()  # adds 1.3 MB to the notebook, once
```

With `embed=False` the notebook keeps only a still picture. `embed="preview"` also keeps the preview for
exports and VS Code. JupyterLab shows it again only with "Save Widget State Automatically" in
its Settings menu.

Where scripts cannot run, you see the still picture. That is so on GitHub, and in a notebook that
Jupyter does not trust: choose "Trust Notebook" in the command palette, or run the cell.

## Widgets in VS Code

`embed=False` and `embed="preview"` use Jupyter widgets. VS Code downloads the code for those
from a public site, and asks first. The prompt may come late, or only at the next start. To allow it without the
prompt, add this to the settings, then reload the window:

```json
"jupyter.widgetScriptSources": ["jsdelivr.com", "unpkg.com"]
```

[More about widgets in VS Code](https://github.com/microsoft/vscode-jupyter/wiki/IPyWidget-Support-in-VS-Code-Python).
If a cell stays empty although others work, run it again.

## Development

The frontend is one file, `src/kvader/static/widget.js`, built from
`packages/ui`:

```bash
pnpm --filter @kvaderjs/ui build:widget
```

`pip install .` / `hatch build` run that automatically (see `hatch_build.py`);
set `KVADER_SKIP_JS_BUILD=1` to skip it when iterating on Python only.

```bash
uv run --extra dev pytest
```
