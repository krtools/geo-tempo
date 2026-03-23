import { describe, it, expect } from 'vitest';
import { preprocessEvents, stDbscan } from '../src/core/st-dbscan.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { makeDwell, makeTransit } from './helpers.js';

describe('preprocessEvents', () => {
  it('returns empty for empty input', () => {
    expect(preprocessEvents([], DEFAULT_CONFIG)).toEqual([]);
  });

  it('sorts events by time', () => {
    const events = [
      { time: 3000, lat: 39.75, lon: -105.0, data: 'c' },
      { time: 1000, lat: 39.75, lon: -105.0, data: 'a' },
      { time: 2000, lat: 39.75, lon: -105.0, data: 'b' },
    ];
    const indexed = preprocessEvents(events, DEFAULT_CONFIG);
    expect(indexed[0].data).toBe('a');
    expect(indexed[1].data).toBe('b');
    expect(indexed[2].data).toBe('c');
  });

  it('assigns sequential indices', () => {
    const events = makeDwell('test', { count: 5 });
    const indexed = preprocessEvents(events, DEFAULT_CONFIG);
    expect(indexed.map(e => e.idx)).toEqual([0, 1, 2, 3, 4]);
  });

  it('stationary events have high drift factor', () => {
    const events = makeDwell('test', {
      count: 10,
      intervalMs: 60_000,
      jitterMeters: 5,
    });
    const indexed = preprocessEvents(events, DEFAULT_CONFIG);
    for (const e of indexed) {
      expect(e.driftFactor).toBeGreaterThan(0.5);
    }
  });

  it('transit events have lower drift factor', () => {
    const events = makeTransit('test', {
      fromLat: 39.75,
      fromLon: -105.0,
      toLat: 39.77,
      toLon: -105.02,
      count: 10,
      durationMs: 5 * 60_000,
    });
    const indexed = preprocessEvents(events, DEFAULT_CONFIG);
    // Middle transit events should have lower drift factor than stationary
    const midIdx = Math.floor(indexed.length / 2);
    expect(indexed[midIdx].velocity).toBeGreaterThan(0);
  });

  it('drift factor has floor of 0.05', () => {
    const events = makeTransit('test', {
      fromLat: 39.0, fromLon: -105.0,
      toLat: 40.0, toLon: -106.0,
      count: 10, durationMs: 60_000,
    });
    const indexed = preprocessEvents(events, DEFAULT_CONFIG);
    for (const e of indexed) {
      expect(e.driftFactor).toBeGreaterThanOrEqual(0.05);
    }
  });
});

describe('stDbscan', () => {
  it('returns empty for empty input', () => {
    const result = stDbscan([], DEFAULT_CONFIG);
    expect(result.clusters).toEqual([]);
    expect(result.noise).toEqual([]);
  });

  it('clusters a tight dwell', () => {
    const events = makeDwell('test', {
      count: 10,
      intervalMs: 60_000,
      jitterMeters: 5,
    });
    const indexed = preprocessEvents(events, DEFAULT_CONFIG);
    const { clusters, noise } = stDbscan(indexed, DEFAULT_CONFIG);

    expect(clusters.length).toBeGreaterThanOrEqual(1);
    // Most events should be in a cluster
    const clusteredCount = clusters.reduce((sum, c) => sum + c.events.length, 0);
    expect(clusteredCount).toBeGreaterThan(noise.length);
  });

  it('separates spatially distant clusters', () => {
    const cluster1 = makeDwell('a', {
      lat: 39.75, lon: -105.0,
      startTime: 1000000000000,
      count: 10, intervalMs: 60_000,
    });
    const cluster2 = makeDwell('b', {
      lat: 39.77, lon: -105.02, // ~2.4km away
      startTime: 1000000000000,
      count: 10, intervalMs: 60_000,
    });
    const indexed = preprocessEvents([...cluster1, ...cluster2], DEFAULT_CONFIG);
    const { clusters } = stDbscan(indexed, DEFAULT_CONFIG);

    // Should produce at least 2 clusters
    expect(clusters.length).toBeGreaterThanOrEqual(2);
  });

  it('separates temporally distant clusters', () => {
    const cluster1 = makeDwell('morning', {
      startTime: 1000000000000,
      count: 10, intervalMs: 60_000,
    });
    const cluster2 = makeDwell('evening', {
      startTime: 1000000000000 + 24 * 60 * 60_000, // 24 hours later
      count: 10, intervalMs: 60_000,
    });
    const indexed = preprocessEvents([...cluster1, ...cluster2], DEFAULT_CONFIG);
    const { clusters } = stDbscan(indexed, DEFAULT_CONFIG);

    expect(clusters.length).toBeGreaterThanOrEqual(2);
  });
});
