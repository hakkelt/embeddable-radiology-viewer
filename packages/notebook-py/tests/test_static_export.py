"""A notebook exported to a single HTML file stays
interactive with the kernel dead.

Runs a notebook with nbclient, converts it to standalone HTML with nbconvert,
opens that file over `file://` in headless Chromium (no server, no kernel), and
asserts the `<kvader-viewer>` element mounted and its canvas actually painted.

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

import kvader

BUNDLE = pathlib.Path(kvader.__file__).parent / "static" / "widget.js"

nbformat = pytest.importorskip("nbformat")
NbClient = pytest.importorskip("nbclient").NotebookClient
HTMLExporter = pytest.importorskip("nbconvert").HTMLExporter
sync_playwright = pytest.importorskip("playwright.sync_api").sync_playwright

pytestmark = pytest.mark.skipif(
    not BUNDLE.exists(),
    reason="frontend bundle missing — run: pnpm --filter @kvaderjs/ui build:widget",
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


def _notebook(embed):
    nb = nbformat.v4.new_notebook()
    if embed == "stored":
        nb.cells.append(nbformat.v4.new_code_cell("import kvader; kvader.store_code()"))
        embed = True
    nb.cells.append(
        nbformat.v4.new_code_cell(
            textwrap.dedent(
                f"""
                import base64, io
                import numpy as np
                from kvader import view
                vol = np.load(io.BytesIO(base64.b64decode("{_volume_b64()}")))
                view(vol, spacing=(1, 1, 1), layout="single", embed={embed!r})
                """
            ).strip()
        )
    )
    return nb


def answer_as_npm(route):
    headers = {"access-control-allow-origin": "*", "content-type": "text/javascript"}
    route.fulfill(body=BUNDLE.read_bytes(), headers=headers)


# VS Code never saves widgets, and JupyterLab only when asked to.
@pytest.mark.parametrize(
    ("embed", "saves_widgets"),
    [(True, False), ("stored", False), ("preview", False), ("preview", True)],
)
def test_exported_html_is_interactive_without_a_kernel(tmp_path, embed, saves_widgets):
    nb = _notebook(embed)
    NbClient(nb, timeout=120, kernel_name="python3", store_widget_state=saves_widgets).execute()
    assert ("widgets" in nb.metadata) == saves_widgets

    html, _ = HTMLExporter(template_name="lab").from_notebook_node(nb)
    out = tmp_path / "exported.html"
    out.write_text(html, encoding="utf-8")

    with sync_playwright() as p:
        try:
            browser = p.chromium.launch(
                args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
            )
        except Exception as exc:
            pytest.skip(f"no Playwright browser: {exc}")
        page = browser.new_page(viewport={"width": 1000, "height": 700})
        if embed == "stored":
            page.context.set_offline(True)
        else:  # this version may not be on npm yet
            page.route("https://cdn.jsdelivr.net/npm/@kvaderjs/**", answer_as_npm)
        # `load`, not `networkidle`: nbconvert's widget manager keeps a CDN
        # connection open, so the page never truly idles.
        page.goto(out.as_uri(), wait_until="load", timeout=120_000)

        # The widget must mount from the embedded state with no kernel behind it.
        page.wait_for_selector("kvader-viewer", timeout=120_000)
        # The sphere is lit, and the corners around it are not.
        page.wait_for_function(
            """() => {
              const c = document.querySelector('kvader-viewer').shadowRoot?.querySelector('canvas');
              if (!c?.width || !c.height) return false;
              const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
              let lit = 0;
              for (let i = 0; i < data.length; i += 4) if (data[i] > 200) lit++;
              return lit > 100 && lit < data.length / 8;
            }""",
            timeout=60_000,
        )

        # What someone measures is there again when the page is opened again.
        measurements = "document.querySelector('kvader-viewer')?.getAnnotations().length"
        assert page.evaluate(measurements) == 0
        box = page.locator("kvader-viewer").bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.evaluate("document.querySelector('kvader-viewer').setPrimaryTool('length')")
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + 20, y + 10, steps=4)
        page.mouse.up()
        page.wait_for_function(
            "Object.values(localStorage).some((v) => v.includes('annotationUID'))"
        )
        page.reload(wait_until="load", timeout=120_000)
        page.wait_for_function(f"{measurements} === 1", timeout=120_000)
        browser.close()
