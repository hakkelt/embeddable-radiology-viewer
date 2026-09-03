import type { Point3 } from '@cornerstonejs/core/types';

export interface Dims {
  x: number;
  y: number;
  z: number;
}

/**
 * A deterministic, anatomy-shaped scalar field: three nested ellipsoids plus a
 * coordinate ramp, so a stride mistake or a wrong slice is visible by eye.
 * `phase` shifts the structure, which is how frames of a 4D series differ.
 */
export function scalarSlice(dims: Dims, z: number, phase = 0, out?: Uint16Array): Uint16Array {
  const buf = out ?? new Uint16Array(dims.x * dims.y);
  const cz = (z / Math.max(1, dims.z - 1)) * 2 - 1;
  for (let y = 0; y < dims.y; y++) {
    const cy = (y / (dims.y - 1)) * 2 - 1;
    for (let x = 0; x < dims.x; x++) {
      const cx = (x / (dims.x - 1)) * 2 - 1;
      const r = Math.sqrt(cx * cx + cy * cy + cz * cz);
      const wobble = 0.12 * Math.sin(phase + 4 * Math.atan2(cy, cx));
      let v = 0;
      if (r < 0.35 + wobble) v = 1400;
      else if (r < 0.6) v = 900;
      else if (r < 0.85) v = 400;
      v += Math.round(120 * cx * cx + 60 * (z / Math.max(1, dims.z)));
      buf[y * dims.x + x] = v;
    }
  }
  return buf;
}

export function scalarVolume(dims: Dims, phase = 0): Uint16Array {
  const out = new Uint16Array(dims.x * dims.y * dims.z);
  const slice = new Uint16Array(dims.x * dims.y);
  for (let z = 0; z < dims.z; z++) {
    scalarSlice(dims, z, phase, slice);
    out.set(slice, z * dims.x * dims.y);
  }
  return out;
}

/** Interleaved [re, im, re, im, ...] — complex is a dtype, never an axis. */
export function complexVolume(dims: Dims): Float32Array {
  const n = dims.x * dims.y * dims.z;
  const out = new Float32Array(n * 2);
  const mag = scalarVolume(dims);
  for (let i = 0; i < n; i++) {
    const m = mag[i] / 1400;
    const ph = ((i % dims.x) / dims.x) * 2 * Math.PI - Math.PI;
    out[2 * i] = m * Math.cos(ph);
    out[2 * i + 1] = m * Math.sin(ph);
  }
  return out;
}

export const point3 = (d: Dims): Point3 => [d.x, d.y, d.z];
export const IDENTITY_DIRECTION = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;
