# kvader design

*Kváder* (say “KVAH-dehr”, /ˈkvaːdɛr/) is Hungarian for [ashlar](https://en.wikipedia.org/wiki/Ashlar), stone
cut into squared building blocks. The name nods to [Cornerstone3D](https://www.cornerstonejs.org), which the
viewer is built on: a cornerstone is one such block.

This document says what kvader is for and what it will not do. [architecture.md](architecture.md) says how the
code works today.

## Purpose

Show N-dimensional, possibly complex-valued image volumes inside a web page or a notebook, and keep them
interactive after the notebook is exported to a single HTML file.

Three things have to be true at once. Each exists elsewhere; the combination is the reason for this package.

1. **The data keeps its shape.** Any number of named axes beyond the three spatial ones, and complex samples
   that can be switched between magnitude, phase, real, imaginary and log-magnitude.
2. **It is a component.** One custom element that works in any web app, with several on a page.
3. **It outlives the kernel.** An exported notebook stays interactive with no server or kernel, and with no network if it stores the viewer's code.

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
| Notebook embedding | Inline below 10 MB encoded. Above that it stays in the kernel, with a warning. A preview is a coarse copy that a live kernel replaces with the full volume. |
| Precision of inlined data | Real samples are packed to uint16 where the rounding cannot be seen, which about halves an export. `exact=True` turns it off. Complex samples are not packed. |
| Orientation | Slices are labelled L/R, A/P, S/I only when the volume has a direction matrix. A guessed label is worse than none. |
| Phase | Drawn with a cyclic colormap, because -π and π are the same phase. Everything else is grey. |
| Annotations | Readable and writable by the host page, never stored. |
| Viewports | At most four per viewer: three planes and 3D. |
| Rendering | cornerstone3D 5. Move to 6 when it has a stable release; it replaces the viewport API. |
| Frameworks | The element works in all of them. React and Vue have typed wrappers. Angular is not part of the first release. |

Out of scope: reconstruction, segmentation, registration, DICOM networking, and study or series management.

## First release

0.1.0 has the Python package, and the `core`, `ui`, `react` and `vue` npm packages.

Must be done first:

- A check in one real GPU browser.

Next:

- The Julia package in the General registry. It works in Jupyter, Pluto and BonitoBook.
- Wrappers that can be imported during server-side rendering.

Later, if someone asks:

- Magnitude beside phase **of the same image**: one source shown twice, not two sources with different
  representations.
- The Angular wrapper, with ahead-of-time compilation and a browser test.

## Risks

- **cornerstone 6** removes the viewport classes this is built on. Until it is stable the exposure is kept
  small: one folder, `packages/core/src/render`, holds every call to it.
- **Overlap with arrayview.** It moves quickly. If it gains an embeddable component and exports that need no
  server, this package should be reconsidered.
- **Large exports.** The viewer itself costs about 1.2 MB per view; the data dominates beyond that. Base64 adds
  a third and cannot be avoided in a single file.
