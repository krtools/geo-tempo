import { describe, it, expect } from 'vitest';
import { preprocessEvents, detectEncounters, mergeConfig } from '../src/index.js';
import { detectEncounterPatterns } from '../src/analyzers/encounter-patterns.js';
import type { TrackableEvent } from '../src/types.js';

const BASE_LAT = 39.75;
const BASE_LON = -105.0;
const METER_TO_LAT = 1 / 111_320;
const METER_TO_LON = 1 / (111_320 * Math.cos(BASE_LAT * Math.PI / 180));

function makeRepeatedMeetings(
  entityA: string, entityB: string,
  lat: number, lon: number,
  days: number,
): TrackableEvent<string>[] {
  const events: TrackableEvent<string>[] = [];
  for (let day = 0; day < days; day++) {
    const base = new Date(2025, 0, 1 + day, 14, 0, 0).getTime();
    for (let i = 0; i < 5; i++) {
      events.push({
        time: base + i * 60_000,
        lat: lat + (i % 3) * 2 * METER_TO_LAT,
        lon: lon,
        data: 'test',
        id: entityA,
      });
      events.push({
        time: base + i * 60_000 + 30_000,
        lat: lat + ((i + 1) % 3) * 2 * METER_TO_LAT,
        lon: lon,
        data: 'test',
        id: entityB,
      });
    }
  }
  return events;
}

describe('detectEncounterPatterns', () => {
  it('groups repeated encounters into a pattern', () => {
    const events = makeRepeatedMeetings('person:a', 'person:b', BASE_LAT, BASE_LON, 5);
    const cfg = mergeConfig();
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const patterns = detectEncounterPatterns(encounters, cfg);

    expect(patterns.length).toBeGreaterThanOrEqual(1);
    const p = patterns[0];
    expect(p.entityIds).toContain('person:a');
    expect(p.entityIds).toContain('person:b');
    expect(p.frequency).toBeGreaterThanOrEqual(2);
    expect(p.uniqueDays).toBeGreaterThanOrEqual(2);
  });

  it('filters single occurrences when encounterMinOccurrences > 1', () => {
    // Only 1 meeting — should not form a pattern
    const events = makeRepeatedMeetings('person:a', 'person:b', BASE_LAT, BASE_LON, 1);
    const cfg = mergeConfig({ encounterMinOccurrences: 2 });
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const patterns = detectEncounterPatterns(encounters, cfg);

    expect(patterns.length).toBe(0);
  });

  it('computes regularity score', () => {
    // Regular daily meetings
    const events = makeRepeatedMeetings('person:a', 'person:b', BASE_LAT, BASE_LON, 7);
    const cfg = mergeConfig();
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const patterns = detectEncounterPatterns(encounters, cfg);

    expect(patterns.length).toBeGreaterThanOrEqual(1);
    // Regular daily pattern should have high regularity
    expect(patterns[0].regularityScore).toBeGreaterThan(0.3);
  });

  it('computes time-of-day distribution', () => {
    const events = makeRepeatedMeetings('person:a', 'person:b', BASE_LAT, BASE_LON, 5);
    const cfg = mergeConfig();
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const patterns = detectEncounterPatterns(encounters, cfg);

    expect(patterns.length).toBeGreaterThanOrEqual(1);
    const todDist = patterns[0].timeOfDayDistribution;
    expect(todDist.length).toBe(24);
    const sum = todDist.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 1);
  });

  it('ranks patterns by strength', () => {
    // Two pairs with different frequencies
    const eventsFrequent = makeRepeatedMeetings('person:a', 'person:b', BASE_LAT, BASE_LON, 8);
    const eventsRare = makeRepeatedMeetings(
      'person:c', 'person:d',
      BASE_LAT + 1000 * METER_TO_LAT, BASE_LON,
      2,
    );
    const cfg = mergeConfig();
    const indexed = preprocessEvents([...eventsFrequent, ...eventsRare], cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const patterns = detectEncounterPatterns(encounters, cfg);

    expect(patterns.length).toBeGreaterThanOrEqual(2);
    // First pattern should have higher strength
    expect(patterns[0].strength).toBeGreaterThanOrEqual(patterns[1].strength);
  });
});
