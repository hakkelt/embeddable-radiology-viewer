import { css } from "lit";

/**
 * The toolbar draws its parts straight into the viewer's grid (`display:
 * contents`): `bar` beside or over the images, `strip` below them.
 *
 * Every colour can be overridden from the page with a `--kvader-*` property.
 */
export const toolbarStyles = css`
  :host {
    display: contents;
    --bar: var(--kvader-bar, light-dark(#f5f6f8, #1c1f24));
    --panel: var(--kvader-panel, light-dark(#ffffff, #262a31));
    --line: var(--kvader-line, light-dark(#d3d7dd, #343a43));
    --text: var(--kvader-text, light-dark(#1d2126, #e8eaed));
    --dim: var(--kvader-text-dim, light-dark(#5a636e, #a3abb6));
    --accent: var(--kvader-accent, light-dark(#0b63ce, #5aa9ff));
    --on-accent: var(--kvader-on-accent, light-dark(#ffffff, #08111c));
    --size: 34px;
    --radius: 6px;
    --panel-radius: 8px;
    color: var(--text);
    font: 13px/1.45 system-ui, sans-serif;
  }
  :host([theme='light']) {
    color-scheme: light;
  }
  :host([theme='graphite']),
  :host([theme='teal']),
  :host([theme='stone']) {
    color-scheme: dark;
  }
  :host([theme='teal']) {
    --bar: var(--kvader-bar, #0e2029);
    --panel: var(--kvader-panel, #16303c);
    --line: var(--kvader-line, #25404c);
    --text: var(--kvader-text, #e3eef1);
    --dim: var(--kvader-text-dim, #93abb4);
    --accent: var(--kvader-accent, #41c9b8);
    --on-accent: var(--kvader-on-accent, #04201c);
  }
  :host([theme='stone']) {
    --bar: var(--kvader-bar, #2a2723);
    --panel: var(--kvader-panel, #37332d);
    --line: var(--kvader-line, #474139);
    --text: var(--kvader-text, #f0ebe3);
    --dim: var(--kvader-text-dim, #b5ab9d);
    --accent: var(--kvader-accent, #e3b04b);
    --on-accent: var(--kvader-on-accent, #241a05);
  }
  :host([shape='square']) {
    --radius: 2px;
    --panel-radius: 3px;
  }
  :host([shape='round']) {
    --radius: 22px;
    --panel-radius: 14px;
  }
  @media (pointer: coarse) {
    :host {
      --size: 44px;
    }
  }

  /* ── The bar ── */
  .bar {
    grid-area: bar;
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    box-sizing: border-box;
    padding: 5px 6px;
    background: var(--bar);
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
  }
  :host([position='left']) .bar {
    grid-area: side;
    flex-direction: column;
    min-height: 0;
    border-bottom: 0;
    border-right: 1px solid var(--line);
  }
  :host([position='floating']) .bar {
    grid-area: stage;
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    width: max-content;
    max-width: calc(100% - 24px);
    border: 1px solid var(--line);
    border-radius: calc(var(--radius) + 6px);
    transition: opacity 120ms ease;
  }
  /* Out of the way until the pointer or the keyboard focus enters. */
  :host([position='floating'][auto-hide]) .bar:not(:hover, :focus-within) {
    opacity: 0.32;
  }
  .group {
    display: flex;
    flex-direction: inherit;
    align-items: center;
    gap: 3px;
  }
  .spacer {
    flex: 1;
  }
  :host([position='floating']) .spacer {
    flex: none;
    width: 1px;
    height: 20px;
    margin: 0 4px;
    background: var(--line);
  }

  button,
  select,
  input {
    font: inherit;
  }
  .button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    gap: 6px;
    box-sizing: border-box;
    min-width: var(--size);
    height: var(--size);
    padding: 0;
    border: 0;
    border-radius: var(--radius);
    background: transparent;
    color: var(--text);
    cursor: pointer;
  }
  .button.wide {
    padding: 0 9px;
  }
  .button:hover,
  .button[data-open] {
    background: var(--line);
  }
  .button[aria-pressed='true'] {
    background: var(--accent);
    color: var(--on-accent);
  }
  .button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  /* The mathematical sign of a representation, in place of an icon. */
  /* A picture made of letters, not part of the button's label. */
  .symbol::before {
    content: attr(data-symbol) / '';
  }
  .symbol {
    min-width: 18px;
    text-align: center;
    font-weight: 600;
  }
  svg {
    flex: none;
  }

  /* ── Menus and panels: in the top layer, so nothing can clip them ── */
  .panel {
    position: fixed;
    inset: auto;
    margin: 0;
    box-sizing: border-box;
    min-width: 200px;
    max-width: calc(100vw - 16px);
    max-height: calc(100dvh - 16px);
    overflow: auto;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    background: var(--panel);
    color: var(--text);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    white-space: nowrap;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 10px;
    box-sizing: border-box;
    width: 100%;
    min-height: max(32px, calc(var(--size) - 2px));
    padding: 0 10px;
    border: 0;
    border-radius: calc(var(--panel-radius) - 2px);
    background: transparent;
    color: var(--text);
    text-align: left;
    cursor: pointer;
  }
  .item:hover,
  .item:focus-visible {
    background: var(--line);
  }
  .item .name {
    flex: 1;
  }
  .item .symbol {
    min-width: 40px;
    text-align: left;
  }
  .item .mark {
    display: flex;
    width: 16px;
    color: var(--accent);
  }
  kbd {
    font: inherit;
    color: var(--dim);
    text-transform: uppercase;
  }
  .section {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 10px;
  }
  .section + .section,
  .item + .section,
  .section + .item {
    border-top: 1px solid var(--line);
  }
  h3 {
    margin: 0;
    font: inherit;
    font-weight: 600;
  }
  .field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    min-height: 28px;
  }
  .field.start {
    justify-content: flex-start;
    gap: 8px;
  }
  .field .grow {
    flex: 1;
  }
  .panel select,
  .panel input[type='number'],
  .action {
    box-sizing: border-box;
    min-height: 28px;
    padding: 2px 6px;
    border: 1px solid var(--dim);
    border-radius: min(var(--radius), 8px);
    background: var(--bar);
    color: var(--text);
  }
  .panel input[type='number'] {
    width: 5em;
  }
  .action {
    padding: 2px 12px;
    cursor: pointer;
  }
  .action.main {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .action:disabled {
    opacity: 0.6;
    cursor: default;
  }
  input[type='range'],
  input[type='checkbox'] {
    accent-color: var(--accent);
  }
  input[type='checkbox'] {
    width: 16px;
    height: 16px;
    margin: 0;
  }
  dl {
    display: grid;
    grid-template-columns: auto auto;
    gap: 4px 20px;
    margin: 6px 0 0;
  }
  dd {
    margin: 0;
    text-align: right;
  }
  summary {
    min-height: 24px;
    cursor: pointer;
  }

  /* ── Number fields of the extra dimensions ── */
  .axis {
    padding: 0 6px;
  }
  .number {
    display: flex;
    align-items: center;
    height: 26px;
    padding-right: 6px;
    border: 1px solid var(--dim);
    border-radius: min(var(--radius), 8px);
    background: var(--panel);
    font-variant-numeric: tabular-nums;
  }
  .number:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .number:has([aria-invalid]) {
    outline: 2px solid light-dark(#c62828, #ff8a80);
  }
  .number input[type='number'] {
    width: 3.2em;
    min-height: 24px;
    padding: 0 4px;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
    text-align: right;
  }
  .bar > .group .axis {
    gap: 6px;
  }
  .number .of {
    color: var(--dim);
  }

  /* ── Time: a slim track with a flat, numbered handle ── */
  .track {
    --thumb: 36px;
    position: relative;
    height: 24px;
    min-width: 0;
  }
  .track::before {
    content: '';
    position: absolute;
    inset: 9px 0;
    border-radius: min(var(--radius), 3px);
    background: var(--line);
  }
  .track input {
    appearance: none;
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    background: transparent;
    outline: 0;
    cursor: pointer;
  }
  /* The number needs an element of its own; the real thumb lies under it. */
  .track input::-webkit-slider-thumb {
    appearance: none;
    width: var(--thumb);
    height: 20px;
    background: transparent;
  }
  .track input::-moz-range-thumb {
    width: var(--thumb);
    height: 20px;
    border: 0;
    background: transparent;
  }
  .track .handle {
    position: absolute;
    top: 3px;
    left: calc(var(--at) * (100% - var(--thumb)));
    width: var(--thumb);
    height: 18px;
    border-radius: min(var(--radius), 9px);
    background: var(--accent);
    color: var(--on-accent);
    font-size: 11px;
    font-weight: 600;
    line-height: 18px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .track input:focus-visible + .handle {
    outline: 2px solid var(--text);
    outline-offset: 1px;
  }
  .strip {
    grid-area: strip;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    box-sizing: border-box;
    padding: 3px 12px 3px 6px;
    background: var(--bar);
    border-top: 1px solid var(--line);
    white-space: nowrap;
  }
  .tracks {
    flex: 1;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 2px 10px;
  }
  .value {
    min-width: 40px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .buffering {
    width: 12px;
    height: 12px;
    border: 2px solid var(--line);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: turn 0.9s linear infinite;
  }
  @keyframes turn {
    to {
      transform: rotate(1turn);
    }
  }

  /* ── On the image, which is dark in every theme ── */
  .over {
    grid-area: stage;
    position: absolute;
    z-index: 7;
    container-type: size;
    pointer-events: none;
    --edge: 6px;
    color: #f2f4f6;
    font-variant-numeric: tabular-nums;
    text-shadow:
      0 0 3px #000,
      0 1px 2px #000;
    white-space: nowrap;
  }
  :host([position='floating']) .over {
    --edge: calc(var(--size) + 32px);
  }
  .window {
    position: absolute;
    left: 8px;
    bottom: calc(var(--edge) + 4px);
  }
  .slice {
    position: absolute;
    right: 6px;
    bottom: var(--edge);
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .step {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.45);
    border-radius: min(var(--radius), 12px);
    background: rgba(0, 0, 0, 0.45);
    color: inherit;
    cursor: pointer;
    pointer-events: auto;
    touch-action: none;
  }
  .step:hover {
    background: rgba(90, 90, 90, 0.75);
  }
  .step:focus-visible {
    outline-color: #fff;
  }
  .step[aria-disabled='true'] {
    opacity: 0.45;
    cursor: default;
  }
  .step.up svg {
    transform: rotate(180deg);
  }
  @media (pointer: coarse) {
    .step {
      width: 36px;
      height: 36px;
    }
  }
  /* Too narrow for both: which slice it is matters more. */
  @container (max-width: 280px) {
    .window {
      display: none;
    }
  }
  .note {
    margin: 0;
    color: var(--dim);
    font-size: 11px;
  }
  .graph circle {
    fill: var(--accent);
    cursor: pointer;
  }

  :focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .button:focus-visible {
    outline-offset: 1px;
  }
  @media (prefers-reduced-motion: reduce) {
    :host([position='floating']) .bar {
      transition: none;
    }
    .buffering {
      animation: none;
    }
  }
`;
