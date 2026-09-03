import type { Representation, Selection } from '../model/types';
import { selectionKey } from '../model/types';

export interface VolumeCacheKeyParts {
  volumeId: string;
  sel: Selection;
  repr?: Representation;
  level?: number;
}

export function cacheKey(parts: VolumeCacheKeyParts): string {
  return `${parts.volumeId}|${selectionKey(parts.sel)}|${parts.repr ?? ''}|${parts.level ?? 0}`;
}

interface Entry<T> {
  key: string;
  value: T;
  byteLength: number;
}

/**
 * LRU under an explicit byte budget. Cornerstone's own cache is global and
 * eager — this is a *separate* cache for derived projections and slabs, kept
 * independent of cornerstone's `cache.setMaxCacheSize`. An 8-channel complex
 * volume is 16x the real uint16 case; both the raw samples and each derived
 * projection count against the budget.
 */
export class VolumeCache<T extends { byteLength: number }> {
  private readonly map = new Map<string, Entry<T>>();
  private usedBytes = 0;

  constructor(private maxBytes: number) {}

  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // Re-insert to mark as most-recently-used (Map preserves insertion order).
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    const existing = this.map.get(key);
    if (existing) {
      this.usedBytes -= existing.byteLength;
      this.map.delete(key);
    }
    const byteLength = value.byteLength;
    this.map.set(key, { key, value, byteLength });
    this.usedBytes += byteLength;
    this.evictToBudget();
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  delete(key: string): void {
    const existing = this.map.get(key);
    if (existing) {
      this.usedBytes -= existing.byteLength;
      this.map.delete(key);
    }
  }

  setMaxBytes(maxBytes: number): void {
    this.maxBytes = maxBytes;
    this.evictToBudget();
  }

  get byteLength(): number {
    return this.usedBytes;
  }

  clear(): void {
    this.map.clear();
    this.usedBytes = 0;
  }

  private evictToBudget(): void {
    if (this.usedBytes <= this.maxBytes) return;
    // Map iteration order is insertion order, so the first key is the LRU one.
    for (const key of this.map.keys()) {
      if (this.usedBytes <= this.maxBytes) break;
      this.delete(key);
    }
  }
}
