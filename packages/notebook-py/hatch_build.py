"""Build the single-file JS bundle before packaging.

The frontend lives in `packages/ui` (a pnpm workspace). `vite.widget.config.ts`
emits exactly one file, `src/volview/static/widget.js`, per the `anywidget-bundle`
spike's single-file requirement. This hook runs that build so `pip install .`
and `hatch build` produce a working wheel without a separate manual step.

If pnpm is unavailable but the bundle is already present (the common case in
CI, where JS is built first), the hook is a no-op.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from hatchling.builders.hooks.plugin.interface import BuildHookInterface

HERE = Path(__file__).parent
BUNDLE = HERE / "src" / "volview" / "static" / "widget.js"
UI_PACKAGE = (HERE / ".." / "ui").resolve()


class WidgetBundleHook(BuildHookInterface):
    PLUGIN_NAME = "custom"

    def initialize(self, version: str, build_data: dict) -> None:
        if BUNDLE.exists() and self._skip_rebuild():
            return
        pnpm = shutil.which("pnpm")
        if pnpm is None:
            if BUNDLE.exists():
                return
            raise RuntimeError(
                "pnpm not found and no prebuilt bundle at "
                f"{BUNDLE}. Build it with: pnpm --filter @volview/ui build:widget"
            )
        subprocess.run(
            [pnpm, "--filter", "@volview/ui", "build:widget"],
            cwd=UI_PACKAGE.parent.parent,
            check=True,
        )
        if not BUNDLE.exists():
            raise RuntimeError(f"widget build did not produce {BUNDLE}")

    @staticmethod
    def _skip_rebuild() -> bool:
        # An env override for iterative work / offline CI.
        import os

        return os.environ.get("VOLVIEW_SKIP_JS_BUILD") == "1"
