# Working in this repository

kvader shows N-dimensional medical volumes in web pages and notebooks. Read [docs/architecture.md](docs/architecture.md)
before changing code: it has the data rules, and what cornerstone and notebooks force on us.
[docs/design.md](docs/design.md) says what the project is for and what it leaves out.

## Commits and pull requests

- Commit as the repository owner: the name and email of their own commits in `git log`, for author and committer.
- End a message that Claude helped with by a line that names the model, in the form of a co-author line,
  such as `Assisted-by: Claude Opus 5.6 <noreply@anthropic.com>`. No `Co-Authored-By` line for Claude.
- No links to Claude sessions and no session IDs, in commit messages or pull requests.
- `main` takes only pull requests with a green `ci-passed`. That check needs all the others, except Codecov's.

## Building and checking

- The playground, the browser tests and the Python package use built files, not sources. After a change in
  `packages/core` or `packages/ui`, run these in this order, as the second deletes what the third writes:

  ```bash
  pnpm --filter @kvaderjs/core build
  pnpm --filter @kvaderjs/ui build
  pnpm --filter @kvaderjs/ui build:widget
  ```

- Before a commit: `pnpm format`, `pnpm lint`, `pnpm knip`, `pnpm typecheck`, `pnpm test`, and in
  `packages/notebook-py` `uvx ruff format .`, `uvx ruff check .`, `mypy` and `pytest`. Julia is formatted with Runic.
- After a change to the element's public members, run `pnpm --filter @kvaderjs/ui analyze` and commit `custom-elements.json`.
- Python 3.9 is supported, and ruff does not notice calls that need 3.10, such as `zip(strict=True)`. Run the tests
  with `uv run -p 3.9 --extra dev pytest`. Delete the `uv.lock` that uv leaves behind.
- The browser tests are in `apps/playground/tests`. Without a GPU, drawing takes seconds: poll for a result, never wait
  a fixed time. CI is about three times slower than a fast machine, so check new tests with the CPU slowed down
  (`Emulation.setCPUThrottlingRate`). Start from a built `.venv` in `packages/notebook-py`, or the JupyterLab tests skip themselves.

## Testing a feature

Most bugs here came from combinations nobody had tried. A feature is tested when it works

- in every layout, and after a change of layout;
- on both sides of a comparison, with the sides linked and unlinked;
- with a second viewer on the page;
- while something else is still loading;
- after undo, and after `getState()` is applied on another page.

`matrix.spec.ts` and `matrix-state.spec.ts` have the helpers. `changing()` takes everything a step may change, in
every pane, so it also catches a pane that moved and should not have. Add new features there.

## Where the traps are

- Cell ids are the same in every layout, and so are viewport ids. After an `await`, the viewport with that id may be a
  new one: compare the object, as `Renderer.setVolume` does, or a token, as `Block` does in `swapping`.
- Whatever sets up tools, windows or cameras per cell must include `comparisonViewportId` if the cell has a second side.
- Differences between linked sides are kept by `LinkManager` across layouts and comparison on/off. Taking the
  comparison down must not destroy it.
- What the user can change belongs in `ViewerState`. Add it in `StateCodec.ts`, `getState()` and `applyState()`, and call
  `emitState()` after the change; undo and saved notebooks then follow. In a state, a missing field means "leave it".
- `setup3DTools`: the left button always rotates in 3D, whatever tool is chosen.
- Cornerstone holds back a click for a moment, as it may become a double click.

## Notebooks

- The output is plain HTML wherever the samples are inlined, because widgets are often not saved. Python, the page in
  `_page.py` and `widget.ts` share the keys `_config` and `_state`.
- That HTML loads `widget.js` from npm by version and hash. So an unreleased build needs `kvader.store_code()`, and the
  file in the wheel must be the one in `@kvaderjs/ui`.
- GitHub shows only the PNG of an output. VS Code has no automated test: say so when a change may affect it.
- With `keep="notebook"`, `_channel.py` uses a widget without a view to reach the kernel, which then replaces the
  widget's output with the state. After a reload JupyterLab makes the widget again, but drops the kernel's updates, so
  the widget's own code then writes into the open notebook.

## Julia

- `viewer.html`, `stored.html` and `channel.js` are the same files in `packages/notebook-py` and `packages/notebook-jl`.
  Change them in Python and copy them; a Julia test compares them.
- The package compiles with `juliac --trim=safe`, which CI checks with `packages/notebook-jl/trim`. So the path from `view`
  to `save_html` has no dynamic dispatch: no JSON package, no `Base64`, no abstract fields, no `write` of mixed types.
- IJulia and Bonito are extensions. The kernel's answers are in `answer`, the same for every notebook.
- Pluto keeps cell ids such as `00000000-…-0001` for itself. BonitoBook starts a Julia process each time its page is loaded.
- `Artifacts.toml` names a published `@kvaderjs/ui`. A version that is not on npm yet breaks every installation.

## Releases

- All packages share one version; `pnpm check:versions` compares them. A `v*` tag publishes.
- npm packages are staged and wait for the owner's approval, in the order core, ui, react, vue. Viewers from PyPI load
  nothing until `ui` is approved. The Julia package comes after that: `update_artifact.jl`, then the registry.

## Writing

Docs and comments are short and in plain words. A comment says why, not what.
