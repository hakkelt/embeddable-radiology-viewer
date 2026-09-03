import '@volview/ui';
import { installHarness } from '../../src/lib/harness';
import type { VolumeViewerElement } from '@volview/ui';
import { inlineSourceFromTyped, type VolumeMeta } from '@volview/core';

const DIMS = { x: 24, y: 24, z: 16 };
const ECHO = 3;
const CHANNEL = 4;
const TIME = 8;

function groupBuffer(): Float32Array {
  const voxels = DIMS.x * DIMS.y * DIMS.z;
  const groups = ECHO * CHANNEL * TIME;
  const out = new Float32Array(voxels * groups * 2); // interleaved re, im
  let g = 0;
  for (let t = 0; t < TIME; t++) {
    for (let c = 0; c < CHANNEL; c++) {
      for (let e = 0; e < ECHO; e++) {
        const decay = Math.exp(-e / (ECHO - 1 || 1));
        const phaseShift = (t / TIME) * Math.PI * 2 + c * 0.3;
        for (let z = 0; z < DIMS.z; z++) {
          const cz = (z / (DIMS.z - 1)) * 2 - 1;
          for (let y = 0; y < DIMS.y; y++) {
            const cy = (y / (DIMS.y - 1)) * 2 - 1;
            for (let x = 0; x < DIMS.x; x++) {
              const cx = (x / (DIMS.x - 1)) * 2 - 1;
              const r = Math.sqrt(cx * cx + cy * cy + cz * cz);
              const mag = (r < 0.7 ? 1 - r : 0) * decay;
              const idx = g * voxels + (z * DIMS.y * DIMS.x + y * DIMS.x + x);
              out[idx * 2] = mag * Math.cos(phaseShift);
              out[idx * 2 + 1] = mag * Math.sin(phaseShift);
            }
          }
        }
        g++;
      }
    }
  }
  return out;
}

const meta: VolumeMeta = {
  dims: [DIMS.x, DIMS.y, DIMS.z],
  spacing: [1, 1, 1],
  // declared order: echo (fastest after z), channel, time (slowest) — matches
  // model/group.ts. `time` arms the player regardless of its position.
  extra: [
    { name: 'echo', size: ECHO, unit: 'ms', labels: ['10', '20', '30'] },
    { name: 'channel', size: CHANNEL },
    { name: 'time', size: TIME },
  ],
  dtype: 'complex64',
  valueRanges: {
    magnitude: { lower: 0, upper: 1 },
    phase: { lower: -Math.PI, upper: Math.PI },
  },
};

const source = inlineSourceFromTyped(meta, groupBuffer());

const status = document.getElementById('status')!;
const viewer = document.getElementById('viewer') as VolumeViewerElement;

const ready = viewer
  .setSource(source)
  .then(() => {
    status.textContent = 'rendered: echo × channel × time, complex — expect Signal, Dimensions (echo, channel), Playback (time)';
    (window as unknown as Record<string, unknown>).__PHASE1_READY__ = true;
  })
  .catch((err: unknown) => {
    status.textContent = `error: ${String(err)}`;
    console.error(err);
  });

installHarness({ ready, viewers: () => [viewer], legacyFlag: '__PHASE1_READY__' });
