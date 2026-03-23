import { describe, it, expect } from 'vitest';
import { SpatialIndex } from '../src/core/spatial-index.js';
import type { IndexedEvent } from '../src/types.js';

function makeIndexedEvent(
  idx: number,
  lat: number,
  lon: number,
  time = 0,
): IndexedEvent<string> {
  return { idx, lat, lon, time, data: 'test', velocity: 0, driftFactor: 1 };
}

describe('SpatialIndex', () => {
  it('finds nearby points', () => {
    const events = [
      makeIndexedEvent(0, 39.750, -105.000),
      makeIndexedEvent(1, 39.7501, -105.0001),  // very close to 0
      makeIndexedEvent(2, 39.760, -105.010),     // far away
    ];

    const index = new SpatialIndex(events, 200);
    const candidates = index.queryNeighborCandidates(39.750, -105.000);

    // Should include the close point, might include far one depending on grid
    const idxSet = new Set(candidates.map(c => c.idx));
    expect(idxSet.has(0)).toBe(true);
    expect(idxSet.has(1)).toBe(true);
  });

  it('returns empty for isolated regions', () => {
    const events = [
      makeIndexedEvent(0, 0, 0),
    ];

    const index = new SpatialIndex(events, 200);
    // Query very far from the only event
    const candidates = index.queryNeighborCandidates(45.0, 90.0);
    expect(candidates).toHaveLength(0);
  });

  it('handles empty events', () => {
    const index = new SpatialIndex([], 200);
    const candidates = index.queryNeighborCandidates(39.75, -105.0);
    expect(candidates).toHaveLength(0);
  });
});
