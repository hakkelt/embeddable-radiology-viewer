"""Phase-5 acceptance test: a notebook exported to a single HTML file stays
interactive with the kernel dead.

Runs a notebook with nbclient, converts it to standalone HTML with nbconvert,
opens that file over `file://` in headless Chromium (no server, no kernel), and
asserts the `<volume-viewer>` element mounted and its canvas actually painted.

Skips itself (rather than failing) when the optional toolchain is absent — the
frontend bundle, nbconvert, or a Playwright browser — so `pytest` stays green
in a Python-only checkout. CI installs `.[dev]` and `playwright install
chromium` and expects this to run.
"""

from __future__ import annotations

import base64
import io
import pathlib
import textwrap

import numpy as np
import pytest

HERE = pathlib.Path(__file__).parent
BUNDLE = HERE.parent / "src" / "volview" / "static" / "widget.js"

nbformat = pytest.importorskip("nbformat")
NbClient = pytest.importorskip("nbclient").NotebookClient
HTMLExporter = pytest.importorskip("nbconvert").HTMLExporter
sync_playwright = pytest.importorskip("playwright.sync_api").sync_playwright

pytestmark = pytest.mark.skipif(
    not BUNDLE.exists(),
    reason="frontend bundle missing — run: pnpm --filter @volview/ui build:widget",
)


def _volume_b64() -> str:
    # a sphere so 'painted' is unambiguous
    n = 24
    g = np.linspace(-1, 1, n)
    zz, yy, xx = np.meshgrid(g, g, g, indexing="ij")
    vol = np.where(xx**2 + yy**2 + zz**2 < 0.5, 1400, 120).astype(np.uint16)
    buf = io.BytesIO()
    np.save(buf, vol)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _notebook():
    nb = nbformat.v4.new_notebook()
    nb.cells.append(
        nbformat.v4.new_code_cell(
            textwrap.dedent(
                f"""
                import base64, io
                import numpy as np
                from volview import view
                vol = np.load(io.BytesIO(base64.b64decode("{_volume_b64()}")))
                view(vol, spacing=(1, 1, 1), layout="single", embed=True)
                """
            ).strip()
        )
    )
    return nb


def test_exported_html_is_interactive_without_a_kernel(tmp_path):
    nb = _notebook()
    NbClient(nb, timeout=120, kernel_name="python3").execute()

    html, _ = HTMLExporter(template_name="lab").from_notebook_node(nb)
    out = tmp_path / "exported.html"
    out.write_text(html, encoding="utf-8")

    with sync_playwright() as p:
        try:
            browser = p.chromium.launch(
                args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
            )
        except Exception as exc:  # noqa: BLE001
            pytest.skip(f"no Playwright browser: {exc}")
        page = browser.new_page(viewport={"width": 1000, "height": 700})
        cornerstone_up = []
        page.on(
            "console",
            lambda m: cornerstone_up.append(True) if "CornerstoneRender" in m.text else None,
        )
        # `load`, not `networkidle`: nbconvert's widget manager keeps a CDN
        # connection open, so the page never truly idles.
        page.goto(out.as_uri(), wait_until="load", timeout=120_000)

        # The widget must mount from the embedded state with no kernel behind it.
        page.wait_for_selector("volume-viewer", timeout=120_000)
        mounted = page.wait_for_function(
            """() => {
              const v = document.querySelector('volume-viewer');
              const c = v && v.shadowRoot && v.shadowRoot.querySelector('canvas');
              return !!c && c.width > 0 && c.height > 0;
            }""",
            timeout=120_000,
        )
        assert mounted
        # cornerstone actually initialised a renderer (GPU or software).
        page.wait_for_timeout(3_000)
        assert cornerstone_up, "cornerstone never logged a renderer — widget did not run"
        browser.close()
