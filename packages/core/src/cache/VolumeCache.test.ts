import { describe, expect, it } from 'vitest';
import { cacheKey, VolumeCache } from './VolumeCache';

interface Blob {
  byteLength: number;
}

describe('VolumeCache', () => {
  it('evicts least-recently-used entries once the byte budget is exceeded', () => {
    const cache = new VolumeCache<Blob>(10);
    cache.set('a', { byteLength: 4 });
    cache.set('b', { byteLength: 4 });
    cache.set('c', { byteLength: 4 }); // pushes total to 12 > 10, evicts 'a' (LRU)
    expect(cache.has('a')).toBe(false);
    expect(cache.has('b')).toBe(true);
    expect(cache.has('c')).toBe(true);
  });

  it('a get() refreshes recency', () => {
    const cache = new VolumeCache<Blob>(10);
    cache.set('a', { byteLength: 4 });
    cache.set('b', { byteLength: 4 });
    cache.get('a'); // 'a' is now most-recently-used
    cache.set('c', { byteLength: 4 }); // should evict 'b', not 'a'
    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
  });

  it('cacheKey is stable regardless of selection key order', () => {
    const k1 = cacheKey({ volumeId: 'v', sel: { a: 1, b: 2 }, repr: 'magnitude' });
    const k2 = cacheKey({ volumeId: 'v', sel: { b: 2, a: 1 }, repr: 'magnitude' });
    expect(k1).toBe(k2);
  });

  it('setMaxBytes shrinking the budget evicts immediately', () => {
    const cache = new VolumeCache<Blob>(100);
    cache.set('a', { byteLength: 50 });
    cache.set('b', { byteLength: 50 });
    cache.setMaxBytes(50);
    expect(cache.byteLength).toBeLessThanOrEqual(50);
    expect(cache.has('a')).toBe(false);
  });
});
