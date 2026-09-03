import { describe, expect, it } from 'vitest';
import type { VolumeMeta } from '@volview/core';
import { isZeroConfig, planDimensions } from './axisControls';

function meta(extra: VolumeMeta['extra']): Pick<VolumeMeta, 'extra'> {
  return { extra };
}

describe('planDimensions — the zero-config regression', () => {
  it('extra: [] plans no selectors and no player: the whole Dimensions/Playback group renders as nothing', () => {
    const plan = planDimensions(meta([]));
    expect(plan.selectors).toEqual([]);
    expect(plan.player).toBeUndefined();
    expect(isZeroConfig(meta([]))).toBe(true);
  });

  it('a lone `time` axis arms the player and produces no selector', () => {
    const plan = planDimensions(meta([{ name: 'time', size: 10 }]));
    expect(plan.selectors).toEqual([]);
    expect(plan.player).toEqual({ name: 'time', size: 10, labels: undefined, unit: undefined });
  });

  it('non-time axes each get a selector, in declared order, and there is no player', () => {
    const plan = planDimensions(
      meta([
        { name: 'echo', size: 3, unit: 'ms', labels: ['10', '20', '30'] },
        { name: 'channel', size: 32 },
      ])
    );
    expect(plan.player).toBeUndefined();
    expect(plan.selectors.map((s) => s.name)).toEqual(['echo', 'channel']);
    expect(plan.selectors[0].unit).toBe('ms');
  });

  it('`time` is matched case-insensitively, and only the first such axis arms the player', () => {
    const plan = planDimensions(
      meta([
        { name: 'Time', size: 5 },
        { name: 'TIME', size: 7 }, // documented, not silently dropped: falls back to a selector
      ])
    );
    expect(plan.player?.name).toBe('Time');
    expect(plan.selectors.map((s) => s.name)).toEqual(['TIME']);
  });

  it('a twelve-axis synthetic dataset plans twelve selectors — the toolbar must lay these out, not this module', () => {
    const extra = Array.from({ length: 12 }, (_, i) => ({ name: `axis${i}`, size: 4 }));
    const plan = planDimensions(meta(extra));
    expect(plan.selectors).toHaveLength(12);
  });
});
