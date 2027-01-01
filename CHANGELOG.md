# Changelog

All packages share one version.

## 0.1.0

First release: `kvader` on PyPI, and `@kvaderjs/core`, `@kvaderjs/ui`, `@kvaderjs/react` and `@kvaderjs/vue` on npm.

**Data**

- Volumes with any number of named dimensions beyond x, y and z.
- Complex volumes, shown as magnitude, phase, real, imaginary or log-magnitude.
- Samples come from the page, from a server, or from a live Python kernel.
- A notebook stays interactive without a kernel, when reopened and when exported to HTML. With `kvader.store_code()` it needs no network either.
- Measurements made in a notebook are kept in the browser, or with `keep="notebook"` in the file.

**Viewer**

- One slice, three planes, or three planes and 3D.
- Two volumes compared side by side in each view, with a divider.
- A player for time series, and export to PNG, APNG and WebM.
- Length, angle, region and probe measurements. They are part of the saved view, and undo covers them.
- A toolbar with ready-made palettes and icon sets, or your own.

**Known limits**

- On GitHub, a notebook shows a still picture of each viewer.
- The React and Vue wrappers cannot be imported during server-side rendering.
- The Julia package is in the repository but not in the General registry.
