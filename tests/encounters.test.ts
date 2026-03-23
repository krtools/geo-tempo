import { describe, it, expect } from 'vitest';
import { analyze, preprocessEvents, detectEncounters, mergeConfig } from '../src/index.js';
import type { TrackableEvent } from '../src/types.js';
import { makeEncounterScenario } from './helpers.js';

const BASE_LAT = 39.75;
const BASE_LON = -105.0;
const METER_TO_LAT = 1 / 111_320;
const METER_TO_LON = 1 / (111_320 * Math.cos(BASE_LAT * Math.PI / 180));

function makeCoLocated(
  entityA: string, entityB: string,
  lat: number, lon: number,
  time: number, count: number,
): TrackableEvent<string>[] {
  const events: TrackableEvent<string>[] = [];
  for (let i = 0; i < count; i++) {
    events.push({
      time: time + i * 60_000,
      lat: lat + (i % 3) * 2 * METER_TO_LAT,
      lon: lon + (i % 2) * 2 * METER_TO_LON,
      data: 'test',
      id: entityA,
    });
    events.push({
      time: time + i * 60_000 + 30_000,
      lat: lat + ((i + 1) % 3) * 2 * METER_TO_LAT,
      lon: lon + ((i + 1) % 2) * 2 * METER_TO_LON,
      data: 'test',
      id: entityB,
    });
  }
  return events;
}

describe('detectEncounters', () => {
  it('detects basic co-location between two entities', () => {
    const events = makeCoLocated('person:a', 'person:b', BASE_LAT, BASE_LON, Date.now(), 5);
    const cfg = mergeConfig();
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);

    expect(encounters.length).toBeGreaterThanOrEqual(1);
    expect(encounters[0].entityIds).toContain('person:a');
    expect(encounters[0].entityIds).toContain('person:b');
  });

  it('respects spatial distance filter', () => {
    const time = Date.now();
    const events: TrackableEvent<string>[] = [];
    // Entity A at origin
    for (let i = 0; i < 5; i++) {
      events.push({ time: time + i * 60_000, lat: BASE_LAT, lon: BASE_LON, data: 'test', id: 'person:a' });
    }
    // Entity B 500m away — beyond default 150m threshold
    for (let i = 0; i < 5; i++) {
      events.push({ time: time + i * 60_000, lat: BASE_LAT + 500 * METER_TO_LAT, lon: BASE_LON, data: 'test', id: 'person:b' });
    }

    const cfg = mergeConfig();
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    expect(encounters.length).toBe(0);
  });

  it('respects temporal distance filter', () => {
    const time = Date.now();
    const events: TrackableEvent<string>[] = [];
    // Entity A now
    for (let i = 0; i < 5; i++) {
      events.push({ time: time + i * 60_000, lat: BASE_LAT, lon: BASE_LON, data: 'test', id: 'person:a' });
    }
    // Entity B 2 hours later at same location
    for (let i = 0; i < 5; i++) {
      events.push({ time: time + 2 * 3600_000 + i * 60_000, lat: BASE_LAT, lon: BASE_LON, data: 'test', id: 'person:b' });
    }

    const cfg = mergeConfig();
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    expect(encounters.length).toBe(0);
  });

  it('filters by minimum duration', () => {
    const time = Date.now();
    // Very brief encounter — only 1 minute overlap
    const events: TrackableEvent<string>[] = [
      { time, lat: BASE_LAT, lon: BASE_LON, data: 'test', id: 'person:a' },
      { time: time + 30_000, lat: BASE_LAT, lon: BASE_LON, data: 'test', id: 'person:b' },
    ];

    const cfg = mergeConfig({ encounterMinDurationMs: 3 * 60_000 });
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    expect(encounters.length).toBe(0);
  });

  it('detects multi-entity encounters (3+ entities)', () => {
    const time = Date.now();
    const events: TrackableEvent<string>[] = [];
    for (const id of ['person:a', 'person:b', 'person:c']) {
      for (let i = 0; i < 5; i++) {
        events.push({
          time: time + i * 60_000,
          lat: BASE_LAT + (Math.sin(i) * 5) * METER_TO_LAT,
          lon: BASE_LON + (Math.cos(i) * 5) * METER_TO_LON,
          data: 'test',
          id,
        });
      }
    }

    const cfg = mergeConfig();
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);

    // Should have at least one encounter with all 3 entities
    const tripleEnc = encounters.find(e => e.entityIds.length === 3);
    expect(tripleEnc).toBeDefined();
  });

  it('preserves generic T data', () => {
    interface Payload { label: string }
    const time = Date.now();
    const events: TrackableEvent<Payload>[] = [];
    for (let i = 0; i < 5; i++) {
      events.push({ time: time + i * 60_000, lat: BASE_LAT, lon: BASE_LON, data: { label: 'a' }, id: 'person:a' });
      events.push({ time: time + i * 60_000 + 30_000, lat: BASE_LAT, lon: BASE_LON, data: { label: 'b' }, id: 'person:b' });
    }

    const cfg = mergeConfig();
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);

    expect(encounters.length).toBeGreaterThanOrEqual(1);
    for (const e of encounters[0].events) {
      expect(e.data).toHaveProperty('label');
    }
  });

  it('works through full analyze() pipeline', () => {
    const scenario = makeEncounterScenario('test');
    const result = analyze(scenario);

    expect(result.crossEntity).toBeDefined();
    expect(result.crossEntity!.encounters.length).toBeGreaterThan(0);
  });
});
