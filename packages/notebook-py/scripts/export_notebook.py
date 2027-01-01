"""Produce the exported single-file HTML the offline e2e specs open.

    python scripts/export_notebook.py <out-dir>

Writes `one-viewer.html` and `two-viewers.html`: a notebook executed with
nbclient, then converted by nbconvert to standalone HTML. That file is the
product claim — a view that survives the kernel — so the suite
opens the real artifact rather than a hand-built page.

Kept as a script rather than folded into `tests/test_static_export.py` so both
the pytest acceptance test and the Playwright `offline` project can produce the
same thing without one importing the other.
"""

from __future__ import annotations

import base64
import io
import pathlib
import re
import sys
import textwrap

import nbformat
import numpy as np
from nbclient import NotebookClient
from nbconvert import HTMLExporter

# nbconvert's "lab" shell pulls three scripts from CDNs before any widget can
# mount: require.js, @jupyter-widgets/html-manager (embed-amd) and the anywidget
# front-end module. The viewer bundle itself is already single-file, so these
# are the only thing standing between the export and a genuinely offline open
# . We vendor all three into the HTML: require.js and embed-amd from
# scripts/vendor/, anywidget straight out of the installed package.
_VENDOR = pathlib.Path(__file__).parent / "vendor"
_REQUIRE_CDN = (
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/require.js/2.1.10/'
    'require.min.js"></script>'
)
_EMBED_CDN = "https://unpkg.com/@jupyter-widgets/html-manager@*/dist/embed-amd.js"


def _anywidget_amd() -> str:
    """The installed anywidget front-end module, as a *named* AMD define.

    The nbextension build ends with an anonymous `define([...], factory)` that
    requirejs only names when it fetches the file by module id. We register it
    under the id `anywidget` up front so requirejs never goes looking for
    `anywidget.js` next to the document (or its CDN fallback)."""
    import anywidget

    src = (pathlib.Path(anywidget.__file__).parent / "nbextension" / "index.js").read_text(
        encoding="utf-8"
    )
    patched, n = re.subn(r"\bdefine\(\[", 'define("anywidget", [', src, count=1)
    if n != 1:
        raise RuntimeError("anywidget nbextension bundle has no define([...]) to name")
    return patched


def _vendor_offline(html: str) -> str:
    """Rewrite the exported HTML so it needs no network to mount the viewer."""
    require_js = (_VENDOR / "require.min.js").read_text(encoding="utf-8")
    embed_amd = (_VENDOR / "embed-amd.js").read_text(encoding="utf-8")

    if _REQUIRE_CDN not in html:
        raise RuntimeError("export shell no longer loads require.js from the CDN")
    html = html.replace(
        _REQUIRE_CDN,
        f"<script>\n{require_js}\n</script>\n<script>\n{_anywidget_amd()}\n</script>",
        1,
    )

    if _EMBED_CDN not in html:
        raise RuntimeError("export shell no longer names the embed-amd CDN URL")
    embed_uri = "data:application/javascript;base64," + base64.b64encode(
        embed_amd.encode("utf-8")
    ).decode("ascii")
    html = html.replace(_EMBED_CDN, embed_uri)
    return html


def _volume_b64(n: int = 24, shift: float = 0.0) -> str:
    grid = np.linspace(-1, 1, n)
    zz, yy, xx = np.meshgrid(grid, grid, grid, indexing="ij")
    r = (xx - shift) ** 2 + yy**2 + zz**2
    vol = np.where(r < 0.5, 1400, 120).astype(np.uint16)
    buf = io.BytesIO()
    np.save(buf, vol)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _cell(shift: float) -> str:
    return textwrap.dedent(
        f"""
        import base64, io
        import numpy as np
        from kvader import view
        vol = np.load(io.BytesIO(base64.b64decode("{_volume_b64(shift=shift)}")))
        view(vol, spacing=(1, 1, 1), layout="single", embed=True)
        """
    )


def _complex_volume_b64(n: int = 24) -> str:
    """A complex64 phase ramp: magnitude a sphere, phase sweeping -pi..pi in x."""
    grid = np.linspace(-1, 1, n)
    zz, yy, xx = np.meshgrid(grid, grid, grid, indexing="ij")
    mag = np.where(xx**2 + yy**2 + zz**2 < 0.5, 1.0, 0.15)
    phase = xx * np.pi
    vol = (mag * np.exp(1j * phase)).astype(np.complex64)
    buf = io.BytesIO()
    np.save(buf, vol)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _complex_cell() -> str:
    """The export carries the *complex* payload, so a representation
    switch (magnitude -> phase -> ...) works offline with no kernel."""
    return textwrap.dedent(
        f"""
        import base64, io
        import numpy as np
        from kvader import view
        cvol = np.load(io.BytesIO(base64.b64decode("{_complex_volume_b64()}")))
        view(cvol, spacing=(1, 1, 1), layout="single", embed=True)
        """
    )


def _float_cell() -> str:
    """Fractional values from -2 to 2 along x, which are inlined as uint16."""
    return textwrap.dedent(
        """
        import numpy as np
        from kvader import view
        ramp = np.linspace(-2, 2, 24)[:, None, None]
        view(np.broadcast_to(ramp, (24, 24, 24)), layout="single", embed=True)
        """
    )


def _masked_cell() -> str:
    """A cylinder of ones to twos in a NaN background, as a fitted map has."""
    return textwrap.dedent(
        """
        import numpy as np
        from kvader import view
        x, y, z = np.meshgrid(*[np.linspace(-1, 1, 24)] * 3, indexing="ij")
        masked = np.where(np.hypot(x, y) < 0.7, 1.5 + x / 2, np.nan)
        view(masked, layout="single", embed=True)
        """
    )


def _saved_view_cell() -> str:
    """`view(...)` writes a serialized ViewerState into the export, so the
    page opens on the author's layout / divider / playback rate, not the
    defaults."""
    return textwrap.dedent(
        f"""
        import base64, io
        import numpy as np
        from kvader import view
        vol = np.load(io.BytesIO(base64.b64decode("{_volume_b64(shift=0.0)}")))
        cmp = np.load(io.BytesIO(base64.b64decode("{_volume_b64(shift=0.45)}")))
        view(
            vol,
            spacing=(1, 1, 1),
            layout="single",
            compare=cmp,
            split=30,
            fps=24,
            embed=True,
        )
        """
    )


def _export(cells: list[str], out: pathlib.Path) -> None:
    nb = nbformat.v4.new_notebook()
    for source in ["import kvader; kvader.store_code()", *cells]:
        nb.cells.append(nbformat.v4.new_code_cell(source))
    NotebookClient(nb, timeout=300, kernel_name="python3").execute()
    html, _ = HTMLExporter(template_name="lab").from_notebook_node(nb)
    html = _vendor_offline(html)
    out.write_text(html, encoding="utf-8")
    print(f"wrote {out} ({len(html)} chars)")


def main() -> int:
    out_dir = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    _export([_cell(0.0)], out_dir / "one-viewer.html")
    _export([_cell(0.0), _cell(0.45)], out_dir / "two-viewers.html")
    _export([_complex_cell()], out_dir / "complex-viewer.html")
    _export([_float_cell(), _masked_cell()], out_dir / "float-viewer.html")
    _export([_saved_view_cell()], out_dir / "saved-view.html")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
