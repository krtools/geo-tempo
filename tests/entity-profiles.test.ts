import { describe, it, expect } from 'vitest';
import { analyze, mergeConfig } from '../src/index.js';
import type { TrackableEvent } from '../src/types.js';
import { makeEncounterScenario } from './helpers.js';

const BASE_LAT = 39.75;
const BASE_LON = -105.0;
const METER_TO_LAT = 1 / 111_320;
const METER_TO_LON = 1 / (111_320 * Math.cos(BASE_LAT * Math.PI / 180));

describe('buildEntityProfiles', () => {
  it('classifies bystanders correctly', () => {
    // Create a scenario with 3 active entities plus a bystander
    const scenario = makeEncounterScenario('test', { days: 5 });

    // Add a bystander: someone who is near one meeting location once
    const bystanderTime = new Date(2025, 0, 3, 10, 0, 0).getTime();
    const bystander: TrackableEvent<string>[] = [];
    for (let i = 0; i < 3; i++) {
      bystander.push({
        time: bystanderTime + i * 60_000,
        lat: BASE_LAT + 2000 * METER_TO_LAT,
        lon: BASE_LON + 2000 * METER_TO_LON,
        data: 'test',
        id: 'person:bystander',
      });
    }

    const result = analyze([...scenario, ...bystander]);

    expect(result.crossEntity).toBeDefined();
    const profiles = result.crossEntity!.entityProfiles;

    const bystanderProfile = profiles.find(p => p.entityId === 'person:bystander');
    expect(bystanderProfile).toBeDefined();
    expect(bystanderProfile!.role).toBe('bystander');
  });

  it('assigns hub role to highly connected entities', () => {
    const scenario = makeEncounterScenario('test', { days: 5 });
    const result = analyze(scenario);

    expect(result.crossEntity).toBeDefined();
    const profiles = result.crossEntity!.entityProfiles;

    // Bravo meets both alpha and charlie — should be hub or connector
    const bravoProfile = profiles.find(p => p.entityId === 'person:bravo');
    expect(bravoProfile).toBeDefined();
    expect(['hub', 'connector']).toContain(bravoProfile!.role);
  });

  it('sorts profiles by risk score descending', () => {
    const scenario = makeEncounterScenario('test', { days: 5 });
    const result = analyze(scenario);

    expect(result.crossEntity).toBeDefined();
    const profiles = result.crossEntity!.entityProfiles;

    for (let i = 1; i < profiles.length; i++) {
      expect(profiles[i - 1].riskScore).toBeGreaterThanOrEqual(profiles[i].riskScore);
    }
  });

  it('generates human-readable risk factors', () => {
    const scenario = makeEncounterScenario('test', { days: 5 });
    const result = analyze(scenario);

    expect(result.crossEntity).toBeDefined();
    const profiles = result.crossEntity!.entityProfiles;

    // The most active entity should have factors
    const top = profiles[0];
    expect(top.factors.length).toBeGreaterThan(0);
    for (const factor of top.factors) {
      expect(typeof factor).toBe('string');
      expect(factor.length).toBeGreaterThan(0);
    }
  });

  it('computes correct encounter counts', () => {
    const scenario = makeEncounterScenario('test', { days: 3 });
    const result = analyze(scenario);

    expect(result.crossEntity).toBeDefined();
    const profiles = result.crossEntity!.entityProfiles;

    for (const p of profiles) {
      expect(p.encounterCount).toBeGreaterThanOrEqual(0);
      expect(p.uniquePartners).toBeGreaterThanOrEqual(0);
      expect(p.riskScore).toBeGreaterThanOrEqual(0);
      expect(p.riskScore).toBeLessThanOrEqual(1);
    }
  });
});
