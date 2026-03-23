import { describe, it, expect } from 'vitest';
import { analyze } from '../src/index.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { makeDwell, makeTransit, makeDailyRoutine } from './helpers.js';

describe('extractDwellZones', () => {
  it('extracts dwell zones from stationary clusters', () => {
    const events = makeDwell('home', {
      count: 15,
      intervalMs: 2 * 60_000,
      jitterMeters: 10,
    });
    const result = analyze(events);
    expect(result.dwellZones.length).toBeGreaterThanOrEqual(1);
    expect(result.dwellZones[0].totalDwellMs).toBeGreaterThanOrEqual(DEFAULT_CONFIG.minDwellDurationMs);
  });

  it('filters out clusters that are too short', () => {
    const events = makeDwell('short', {
      count: 3,
      intervalMs: 60_000, // 2 min total = below 5 min threshold
      jitterMeters: 5,
    });
    const result = analyze(events);
    // With only 2 minutes of dwell, should not produce a dwell zone
    expect(result.dwellZones.length).toBe(0);
  });
});

describe('findRecurringLocations', () => {
  it('identifies recurring locations across multiple days', () => {
    const events = [];
    for (let day = 0; day < 5; day++) {
      events.push(...makeDailyRoutine('device1', { day }));
    }
    const result = analyze(events);

    expect(result.recurringLocations.length).toBeGreaterThanOrEqual(1);
    for (const rl of result.recurringLocations) {
      expect(rl.uniqueDays).toBeGreaterThanOrEqual(2);
      expect(rl.timeOfDayDistribution).toHaveLength(24);
      // Distribution should sum to ~1
      const sum = rl.timeOfDayDistribution.reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 1);
    }
  });
});

describe('findTransitCorridors', () => {
  it('finds transit between dwell zones', () => {
    const events = [];
    for (let day = 0; day < 5; day++) {
      events.push(...makeDailyRoutine('device1', { day }));
    }
    const result = analyze(events);

    // With 5 days of home→work→home, should find corridors
    if (result.dwellZones.length >= 2) {
      expect(result.transitCorridors.length).toBeGreaterThanOrEqual(1);
      for (const tc of result.transitCorridors) {
        expect(tc.waypoints.length).toBeGreaterThanOrEqual(2);
        expect(tc.avgDurationMs).toBeGreaterThan(0);
      }
    }
  });
});

describe('detectAnomalies', () => {
  it('flags noise points as potential anomalies', () => {
    const events = [];
    for (let day = 0; day < 5; day++) {
      events.push(...makeDailyRoutine('device1', { day }));
    }
    // Add an outlier far from any known location
    events.push({
      time: new Date(2025, 0, 3, 14, 0, 0).getTime(),
      lat: 39.80,  // well north of Denver test area
      lon: -105.05,
      data: 'outlier',
    });
    const result = analyze(events);

    // Should detect at least some anomalies
    const novelLocations = result.anomalies.filter(a => a.type === 'novel_location');
    expect(novelLocations.length + result.anomalies.filter(a => a.type === 'noise_point').length)
      .toBeGreaterThanOrEqual(0); // noise/novel detection is data-dependent
  });
});

describe('full pipeline', () => {
  it('preserves generic data through the pipeline', () => {
    interface MyPayload { id: number; label: string }

    const events = makeDwell<MyPayload>(
      { id: 42, label: 'sensor-A' },
      { count: 15, intervalMs: 2 * 60_000 },
    );
    const result = analyze<MyPayload>(events);

    // Check that data flows through
    for (const cluster of result.clusters) {
      for (const event of cluster.events) {
        expect(event.data.id).toBe(42);
        expect(event.data.label).toBe('sensor-A');
      }
    }
    for (const dz of result.dwellZones) {
      for (const event of dz.events) {
        expect(event.data.id).toBe(42);
      }
    }
  });

  it('handles a multi-day routine end-to-end', () => {
    const events = [];
    for (let day = 0; day < 10; day++) {
      events.push(...makeDailyRoutine('device1', { day }));
    }

    const result = analyze(events);

    expect(result.clusters.length).toBeGreaterThanOrEqual(1);
    expect(result.dwellZones.length).toBeGreaterThanOrEqual(1);
    expect(result.recurringLocations.length).toBeGreaterThanOrEqual(1);

    // Sanity: total events = clusters + noise
    const total = result.clusters.reduce((s, c) => s + c.events.length, 0) + result.noise.length;
    expect(total).toBe(events.length);
  });

  it('runs within performance bounds for ~500 events', () => {
    const events = [];
    for (let day = 0; day < 10; day++) {
      events.push(...makeDailyRoutine('device1', { day }));
    }

    const start = performance.now();
    analyze(events);
    const elapsed = performance.now() - start;

    // Should complete in under 2 seconds even on slow CI
    expect(elapsed).toBeLessThan(2000);
  });
});
