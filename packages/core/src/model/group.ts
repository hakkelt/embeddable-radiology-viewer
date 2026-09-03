import type { ExtraDim, Selection, VolumeMeta } from './types';

/**
 * Cornerstone3D natively supports exactly one 4D axis (`dimensionGroupNumber`
 * on a `StreamingDynamicImageVolume`). The core's `Selection` supports an
 * arbitrary number of named axes, so every extra-dim combination is flattened
 * to one "group" index — a mixed-radix encoding using the *same* stride
 * order as the sample buffer (x fastest, y, z, then extra in declared order:
 * extra[0] is the next-fastest axis after z, extra[last] the slowest).
 *
 * This is what buffer layout, VolumeSource.getSlab and the dynamic-volume
 * bridge all agree on — one documented rule, exercised by a fixture test,
 * because a silent stride mistake produces a plausible-looking wrong image.
 */

/** Total number of distinct 3D volumes across every extra axis; 1 for `extra: []`. */
export function groupCount(extra: ExtraDim[]): number {
  return extra.reduce((n, d) => n * d.size, 1);
}

/** Per-axis stride, in groups, matching declared order (extra[0] fastest). */
function groupStrides(extra: ExtraDim[]): number[] {
  const strides: number[] = [];
  let stride = 1;
  for (const dim of extra) {
    strides.push(stride);
    stride *= dim.size;
  }
  return strides;
}

export function groupIndexFromSelection(meta: VolumeMeta, sel: Selection): number {
  const strides = groupStrides(meta.extra);
  let index = 0;
  for (let i = 0; i < meta.extra.length; i++) {
    const dim = meta.extra[i];
    const value = sel[dim.name];
    if (value === undefined || value < 0 || value >= dim.size) {
      throw new Error(`Selection is missing or out of range for axis "${dim.name}"`);
    }
    index += value * strides[i];
  }
  return index;
}

export function selectionFromGroupIndex(meta: VolumeMeta, group: number): Selection {
  const sel: Selection = {};
  let rem = group;
  for (const dim of meta.extra) {
    sel[dim.name] = rem % dim.size;
    rem = Math.floor(rem / dim.size);
  }
  return sel;
}
