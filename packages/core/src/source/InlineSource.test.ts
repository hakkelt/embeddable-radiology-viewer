import { describe, expect, it } from 'vitest';
import type { VolumeMeta } from '../model/types';
import { InlineSource, inlineSourceFromTyped } from './InlineSource';

function makeMeta(overrides: Partial<VolumeMeta> = {}): VolumeMeta {
  return {
    dims: [2, 2, 2],
    spacing: [1, 1, 1],
    extra: [],
    dtype: 'uint16',
    valueRanges: {},
    ...overrides,
  };
}

describe('InlineSource', () => {
  it('extra: [] round-trips a whole-volume slab with no selection required', async () => {
    const meta = makeMeta();
    const data = new Uint16Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const source = inlineSourceFromTyped(meta, data);
    const slab = await source.getSlab({ sel: {} });
    expect(Array.from(slab as Uint16Array)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('rejects a buffer whose length does not match dims x groups x components', () => {
    const meta = makeMeta({ extra: [{ name: 'echo', size: 2 }] });
    expect(() => inlineSourceFromTyped(meta, new Uint16Array(8))).toThrow();
  });

  it('reads the correct group for a multi-axis selection, per the buffer-layout stride rule', async () => {
    const meta = makeMeta({ dims: [1, 1, 1], extra: [{ name: 'echo', size: 3 }] });
    // One voxel per group; group g holds value g*10 so a wrong-group read is obvious.
    const data = new Uint16Array([0, 10, 20]);
    const source = inlineSourceFromTyped(meta, data);
    for (let g = 0; g < 3; g++) {
      const slab = await source.getSlab({ sel: { echo: g } });
      expect((slab as Uint16Array)[0]).toBe(g * 10);
    }
  });

  it('deliversComplex is true for a complex dtype and interleaves samples', async () => {
    const meta = makeMeta({ dims: [1, 1, 1], dtype: 'complex64' });
    const source = new InlineSource(meta, { kind: 'typed', data: new Float32Array([3, 4]) });
    expect(source.deliversComplex).toBe(true);
    const slab = (await source.getSlab({ sel: {} })) as Float32Array;
    expect(Array.from(slab)).toEqual([3, 4]);
  });

  it('a z range selects the matching slice window', async () => {
    const meta = makeMeta({ dims: [2, 2, 3] }); // 4 voxels/slice, 3 slices
    const data = new Uint16Array(12);
    for (let i = 0; i < 12; i++) data[i] = i;
    const source = inlineSourceFromTyped(meta, data);
    const slab = (await source.getSlab({ sel: {}, z: 1 })) as Uint16Array;
    expect(Array.from(slab)).toEqual([4, 5, 6, 7]);
    const range = (await source.getSlab({ sel: {}, z: [1, 2] })) as Uint16Array;
    expect(Array.from(range)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
  });
});
