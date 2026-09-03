"""Produce the exported single-file HTML the offline e2e specs open.

    python scripts/export_notebook.py <out-dir>

Writes `one-viewer.html` and `two-viewers.html`: a notebook executed with
nbclient, then converted by nbconvert to standalone HTML. That file is the
product claim of spec §12 — a view that survives the kernel — so the suite
opens the real artifact rather than a hand-built page.

Kept as a script rather than folded into `tests/test_static_export.py` so both
the pytest acceptance test and the Playwright `offline` project can produce the
same thing without one importing the other.
"""

from __future__ import annotations

import base64
import io
import pathlib
import sys
import textwrap

import nbformat
import numpy as np
from nbclient import NotebookClient
from nbconvert import HTMLExporter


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
        from volview import view
        vol = np.load(io.BytesIO(base64.b64decode("{_volume_b64(shift=shift)}")))
        view(vol, spacing=(1, 1, 1), layout="single", embed=True)
        """
    )


def _export(cells: list[str], out: pathlib.Path) -> None:
    nb = nbformat.v4.new_notebook()
    for source in cells:
        nb.cells.append(nbformat.v4.new_code_cell(source))
    NotebookClient(nb, timeout=300, kernel_name="python3").execute()
    html, _ = HTMLExporter(template_name="lab").from_notebook_node(nb)
    out.write_text(html, encoding="utf-8")
    print(f"wrote {out} ({len(html)} chars)")


def main() -> int:
    out_dir = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    _export([_cell(0.0)], out_dir / "one-viewer.html")
    _export([_cell(0.0), _cell(0.45)], out_dir / "two-viewers.html")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
