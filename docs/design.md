# kvader design

*Kváder* is Hungarian for a dressed block of stone. The viewer is built on cornerstone3D, and is meant to be
set into something larger.

This document says what kvader is for and what it will not do. [architecture.md](architecture.md) says how the
code works today.

## Purpose

Show N-dimensional, possibly complex-valued image volumes inside a web page or a notebook, and keep them
interactive after the notebook is exported to a single HTML file.

Three things have to be true at once. Each exists elsewhere; the combination is the reason for this package.

1. **The data keeps its shape.** Any number of named axes beyond the three spatial ones, and complex samples
   that can be switched between magnitude, phase, real, imaginary and log-magnitude.
2. **It is a component.** One custom element that works in any web app, with several on a page.
3. **It outlives the kernel.** An exported notebook stays interactive with no server, kernel or network.

A feature that serves none of these needs a strong reason to be here.

### When to use something else

| Need | Use |
|---|---|
| Quick inspection of arrays while a Python session is running | [arrayview](https://github.com/oscarvanderheide/arrayview) |
| Neuroimaging file formats, meshes and overlays in the browser | [NiiVue](https://github.com/niivue/niivue) |
| Clinical studies, worklists, DICOM networking | [OHIF](https://github.com/OHIF/Viewers) |

## Principles

- **Display, never derive.** No sum, mean, root sum of squares or projection across an axis. The caller
  computes; the picture is always a slice of what was passed in. Complex representation is allowed because it
  works on one sample at a time.
- **Fail loudly on shape.** A wrong axis name, index or array length is an error. A plausible wrong image is
  the worst outcome a viewer can produce.
- **A plain volume needs no configuration.** Controls appear only when the data calls for them.
- **The export is honest.** If data will be missing from an exported file, the author is told when they create
  the view.
- **One implementation.** The custom element is the product. Everything else is a thin binding to it.

## Decisions

| Topic | Decision |
|---|---|
| Axes | Three spatial, then a list of named axes. `time` is reserved and brings up the player. |
| Complex data | Raw samples travel to the browser where possible, so switching representation needs no reload and works after export. |
| Representation when comparing | Always the same on both sides. |
| Comparison | Two volumes, split by a divider in each viewport. Camera and window can be locked together. |
| Transports | Inline, HTTP and live kernel behind one `VolumeSource` interface. Only inline survives export. |
| Notebook embedding | Inline below 10 MB encoded. Above that it stays in the kernel, with a warning. |
| Annotations | Readable and writable by the host page, never stored. |
| Viewports | At most four per viewer: three planes and 3D. |
| Rendering | cornerstone3D 5. Move to 6 when it has a stable release; it replaces the viewport API. |
| Frameworks | The element works in all of them. React and Vue have typed wrappers. Angular is not part of the first release. |

Out of scope: reconstruction, segmentation, registration, DICOM networking, and study or series management.

## First release

Published: the Python package, and the `core`, `ui`, `react` and `vue` npm packages.

Must be done first:

- Orientation labels (L/R, A/P, S/I) when the volume says how it is oriented. Without them a flipped image
  looks correct.
- A cyclic colormap for phase. A grey ramp draws an edge at ±π that is not in the data.
- `slope` and `intercept` applied to volumes without extra axes, as they already are for the others.
- `embed="preview"` loading full resolution while the kernel is alive.
- A check in VS Code notebooks and in one real GPU browser.

Next:

- The Julia package, once a live IJulia session has been tested. The code exists.
- uint16 quantization of inlined data, which halves the size of real-valued exports.
- Gathering the calls to cornerstone's viewport API in one module, ahead of cornerstone 6.
- Wrappers that can be imported during server-side rendering.

Later, if someone asks:

- Magnitude beside phase **of the same image**: one source shown twice, not two sources with different
  representations.
- The Angular wrapper, with ahead-of-time compilation and a browser test.

## Risks

- **cornerstone 6** removes the viewport classes this is built on. Until it is stable the exposure is kept
  small by the module mentioned above.
- **Overlap with arrayview.** It moves quickly. If it gains an embeddable component and exports that need no
  server, this package should be reconsidered.
- **Large exports.** The viewer itself costs about 1.2 MB per view; the data dominates beyond that. Base64 adds
  a third and cannot be avoided in a single file.
