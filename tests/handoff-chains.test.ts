import { describe, it, expect } from 'vitest';
import { preprocessEvents, detectEncounters, mergeConfig } from '../src/index.js';
import { detectHandoffChains } from '../src/analyzers/handoff-chains.js';
import type { TrackableEvent } from '../src/types.js';
import { makeEncounterScenario } from './helpers.js';

const BASE_LAT = 39.75;
const BASE_LON = -105.0;
const METER_TO_LAT = 1 / 111_320;
const METER_TO_LON = 1 / (111_320 * Math.cos(BASE_LAT * Math.PI / 180));

function makeChainEvents(
  entities: string[],
  lat: number, lon: number,
  baseTime: number,
  lagHours: number,
): TrackableEvent<string>[] {
  const events: TrackableEvent<string>[] = [];

  for (let step = 0; step < entities.length - 1; step++) {
    const meetTime = baseTime + step * lagHours * 3600_000;
    const meetLat = lat + step * 200 * METER_TO_LAT;

    // Both entities meet at this location for 5 minutes
    for (let i = 0; i < 5; i++) {
      events.push({
        time: meetTime + i * 60_000,
        lat: meetLat + (i % 2) * 2 * METER_TO_LAT,
        lon: lon,
        data: 'test',
        id: entities[step],
      });
      events.push({
        time: meetTime + i * 60_000 + 30_000,
        lat: meetLat + ((i + 1) % 2) * 2 * METER_TO_LAT,
        lon: lon,
        data: 'test',
        id: entities[step + 1],
      });
    }
  }

  return events;
}

describe('detectHandoffChains', () => {
  it('detects A→B→C chain', () => {
    const events = makeChainEvents(
      ['person:a', 'person:b', 'person:c'],
      BASE_LAT, BASE_LON,
      new Date(2025, 0, 1, 10, 0, 0).getTime(),
      2, // 2 hour lag between meetings
    );

    const cfg = mergeConfig({ handoffMinLinks: 2 });
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const chains = detectHandoffChains(encounters, cfg);

    expect(chains.length).toBeGreaterThanOrEqual(1);
    const chain = chains[0];
    expect(chain.links.length).toBeGreaterThanOrEqual(2);
    expect(chain.entitySequence.length).toBeGreaterThanOrEqual(3);
  });

  it('respects lag filter', () => {
    // Chain with 8 hour gaps between meetings — exceeds 4h default max lag
    const events = makeChainEvents(
      ['person:a', 'person:b', 'person:c'],
      BASE_LAT, BASE_LON,
      new Date(2025, 0, 1, 6, 0, 0).getTime(),
      8, // 8 hour lag — beyond default 4h limit
    );

    const cfg = mergeConfig({ handoffMaxLagMs: 4 * 3600_000, handoffMinLinks: 2 });
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const chains = detectHandoffChains(encounters, cfg);

    // Should not find a chain because the lag is too large
    expect(chains.length).toBe(0);
  });

  it('detects extended chains (4+ entities)', () => {
    const events = makeChainEvents(
      ['person:a', 'person:b', 'person:c', 'person:d'],
      BASE_LAT, BASE_LON,
      new Date(2025, 0, 1, 8, 0, 0).getTime(),
      1.5,
    );

    const cfg = mergeConfig({ handoffMinLinks: 2 });
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const chains = detectHandoffChains(encounters, cfg);

    const longest = chains.reduce((max, c) => c.links.length > max.links.length ? c : max, chains[0]);
    expect(longest.links.length).toBeGreaterThanOrEqual(3);
    expect(longest.entitySequence.length).toBeGreaterThanOrEqual(4);
  });

  it('assigns chain dates', () => {
    const events = makeChainEvents(
      ['person:a', 'person:b', 'person:c'],
      BASE_LAT, BASE_LON,
      new Date(2025, 0, 15, 10, 0, 0).getTime(),
      2,
    );

    const cfg = mergeConfig({ handoffMinLinks: 2 });
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const chains = detectHandoffChains(encounters, cfg);

    expect(chains.length).toBeGreaterThanOrEqual(1);
    expect(chains[0].chainDate).toBe('2025-01-15');
  });

  it('works with makeEncounterScenario helper', () => {
    const events = makeEncounterScenario('test', { days: 3 });
    const cfg = mergeConfig({ handoffMinLinks: 2 });
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, [], cfg);
    const chains = detectHandoffChains(encounters, cfg);

    // The helper creates A↔B and B↔C meetings, so chains should form
    expect(chains.length).toBeGreaterThanOrEqual(1);
  });
});
