import '@volview/ui';
import { installHarness } from '../../src/lib/harness';
import type { VolumeViewerElement } from '@volview/ui';
import { inlineSourceFromTyped, type VolumeMeta } from '@volview/core';

const DIMS = { x: 96, y: 96, z: 64 };

function scalarVolume(): Uint16Array {
  const out = new Uint16Array(DIMS.x * DIMS.y * DIMS.z);
  for (let z = 0; z < DIMS.z; z++) {
    const cz = (z / (DIMS.z - 1)) * 2 - 1;
    for (let y = 0; y < DIMS.y; y++) {
      const cy = (y / (DIMS.y - 1)) * 2 - 1;
      for (let x = 0; x < DIMS.x; x++) {
        const cx = (x / (DIMS.x - 1)) * 2 - 1;
        const r = Math.sqrt(cx * cx + cy * cy + cz * cz);
        let v = 0;
        if (r < 0.35) v = 1400;
        else if (r < 0.6) v = 900;
        else if (r < 0.85) v = 400;
        out[z * DIMS.x * DIMS.y + y * DIMS.x + x] = v;
      }
    }
  }
  return out;
}

const meta: VolumeMeta = {
  dims: [DIMS.x, DIMS.y, DIMS.z],
  spacing: [1, 1, 1],
  extra: [], // <- the zero-config case: no toolbar controls should appear
  dtype: 'uint16',
  valueRanges: { magnitude: { lower: 0, upper: 1600 } },
};

const source = inlineSourceFromTyped(meta, scalarVolume());

const status = document.getElementById('status')!;
const viewer = document.getElementById('viewer') as VolumeViewerElement;

const ready = viewer
  .setSource(source)
  .then(() => {
    status.textContent = 'rendered: extra=[] — expect Layout/Manipulation/Measure/Output only; NO Signal, Dimensions or Playback';
    (window as unknown as Record<string, unknown>).__PHASE1_READY__ = true;
  })
  .catch((err: unknown) => {
    status.textContent = `error: ${String(err)}`;
    console.error(err);
  });

installHarness({ ready, viewers: () => [viewer], legacyFlag: '__PHASE1_READY__' });
