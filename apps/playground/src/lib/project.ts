export type Representation = 'magnitude' | 'real' | 'imaginary' | 'phase' | 'logMagnitude';

export const REPRESENTATIONS: Representation[] = [
  'magnitude',
  'real',
  'imaginary',
  'phase',
  'logMagnitude',
];

/**
 * Per-sample display transform of one complex 3D volume. `samples` is
 * interleaved [re, im, ...]; the output has half its length.
 *
 * This is the whole of SignalTransform.project: no reduction, no combination,
 * nothing that looks across an axis.
 */
export function project(
  samples: Float32Array,
  repr: Representation,
  out?: Float32Array
): Float32Array {
  const n = samples.length >> 1;
  const dst = out ?? new Float32Array(n);
  switch (repr) {
    case 'real':
      for (let i = 0; i < n; i++) dst[i] = samples[2 * i];
      break;
    case 'imaginary':
      for (let i = 0; i < n; i++) dst[i] = samples[2 * i + 1];
      break;
    case 'magnitude':
      for (let i = 0; i < n; i++) {
        const re = samples[2 * i];
        const im = samples[2 * i + 1];
        dst[i] = Math.sqrt(re * re + im * im);
      }
      break;
    case 'logMagnitude':
      for (let i = 0; i < n; i++) {
        const re = samples[2 * i];
        const im = samples[2 * i + 1];
        dst[i] = Math.log1p(Math.sqrt(re * re + im * im));
      }
      break;
    case 'phase':
      for (let i = 0; i < n; i++) dst[i] = Math.atan2(samples[2 * i + 1], samples[2 * i]);
      break;
  }
  return dst;
}

export interface ProjectRequest {
  id: number;
  repr: Representation;
  samples: ArrayBuffer;
}

export interface ProjectResponse {
  id: number;
  repr: Representation;
  result: ArrayBuffer;
  workerMs: number;
}
