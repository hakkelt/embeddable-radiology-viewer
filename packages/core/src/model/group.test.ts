import { describe, expect, it } from 'vitest';
import { groupCount, groupIndexFromSelection, selectionFromGroupIndex } from './group';
import type { ExtraDim, VolumeMeta } from './types';
import { defaultSelection, selectionKey } from './types';

function meta(extra: ExtraDim[]): VolumeMeta {
  return { dims: [4, 4, 4], spacing: [1, 1, 1], extra, dtype: 'uint16', valueRanges: {} };
}

describe('group index <-> selection (buffer layout: x fastest, y, z, then extra in declared order)', () => {
  it('extra: [] has exactly one group', () => {
    const m = meta([]);
    expect(groupCount(m.extra)).toBe(1);
    expect(groupIndexFromSelection(m, {})).toBe(0);
    expect(selectionFromGroupIndex(m, 0)).toEqual({});
  });

  it('extra[0] is the next-fastest axis after z', () => {
    const m = meta([
      { name: 'echo', size: 3 },
      { name: 'channel', size: 2 },
    ]);
    expect(groupCount(m.extra)).toBe(6);
    // echo varies fastest: (echo=0,channel=0)=0, (1,0)=1, (2,0)=2, (0,1)=3, ...
    expect(groupIndexFromSelection(m, { echo: 0, channel: 0 })).toBe(0);
    expect(groupIndexFromSelection(m, { echo: 1, channel: 0 })).toBe(1);
    expect(groupIndexFromSelection(m, { echo: 2, channel: 0 })).toBe(2);
    expect(groupIndexFromSelection(m, { echo: 0, channel: 1 })).toBe(3);
    expect(groupIndexFromSelection(m, { echo: 2, channel: 1 })).toBe(5);
  });

  it('round-trips every group index for a multi-axis volume', () => {
    const m = meta([
      { name: 'time', size: 4 },
      { name: 'echo', size: 3 },
      { name: 'channel', size: 5 },
    ]);
    const total = groupCount(m.extra);
    expect(total).toBe(60);
    for (let g = 0; g < total; g++) {
      const sel = selectionFromGroupIndex(m, g);
      expect(groupIndexFromSelection(m, sel)).toBe(g);
    }
  });

  it('throws on a missing or out-of-range axis rather than silently defaulting', () => {
    const m = meta([{ name: 'echo', size: 3 }]);
    expect(() => groupIndexFromSelection(m, {})).toThrow();
    expect(() => groupIndexFromSelection(m, { echo: 5 })).toThrow();
  });

  it('defaultSelection is all-zero and stable under selectionKey regardless of key order', () => {
    const m = meta([
      { name: 'b', size: 2 },
      { name: 'a', size: 2 },
    ]);
    expect(defaultSelection(m)).toEqual({ b: 0, a: 0 });
    expect(selectionKey({ b: 1, a: 2 })).toBe(selectionKey({ a: 2, b: 1 }));
  });
});
