import '@volview/ui';
import { installHarness } from '../../src/lib/harness';
import type { VolumeViewerElement } from '@volview/ui';
import { inlineSourceFromTyped, type VolumeMeta } from '@volview/core';

const DIMS = { x: 64, y: 64, z: 48 };

function scalarVolume(invert: boolean): Uint16Array {
  const out = new Uint16Array(DIMS.x * DIMS.y * DIMS.z);
  for (let z = 0; z < DIMS.z; z++) {
    const cz = (z / (DIMS.z - 1)) * 2 - 1;
    for (let y = 0; y < DIMS.y; y++) {
      const cy = (y / (DIMS.y - 1)) * 2 - 1;
      for (let x = 0; x < DIMS.x; x++) {
        const cx = (x / (DIMS.x - 1)) * 2 - 1;
        const r = Math.sqrt(cx * cx + cy * cy + cz * cz);
        const inside = invert ? r > 0.5 : r < 0.5;
        out[z * DIMS.x * DIMS.y + y * DIMS.x + x] = inside ? 1200 : 200;
      }
    }
  }
  return out;
}

function meta(): VolumeMeta {
  return {
    dims: [DIMS.x, DIMS.y, DIMS.z],
    spacing: [1, 1, 1],
    extra: [],
    dtype: 'uint16',
    valueRanges: { magnitude: { lower: 0, upper: 1600 } },
  };
}

const a = document.getElementById('a') as VolumeViewerElement;
const b = document.getElementById('b') as VolumeViewerElement;
const status = document.getElementById('status')!;

const ready = Promise.all([
  a.setSource(inlineSourceFromTyped(meta(), scalarVolume(false))),
  b.setSource(inlineSourceFromTyped(meta(), scalarVolume(true))),
])
  .then(() => {
    status.textContent = 'both viewers rendered independently — no shared RenderingEngine id collision';
    (window as unknown as Record<string, unknown>).__PHASE1_READY__ = true;
  })
  .catch((err: unknown) => {
    status.textContent = `error: ${String(err)}`;
    console.error(err);
  });

installHarness({ ready, viewers: () => [a, b], legacyFlag: '__PHASE1_READY__' });
