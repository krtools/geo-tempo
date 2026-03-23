import { describe, it, expect } from 'vitest';
import { analyze, analyzeByEntity, analyzeByCapture, parseEntityId, groupByEntity, groupByCapture, uniqueEntityIds, uniqueCaptureIds } from '../src/index.js';
import type { TrackableEvent } from '../src/types.js';
import { makeDwell, makeDailyRoutine } from './helpers.js';

describe('parseEntityId', () => {
  it('parses prefixed IDs', () => {
    const result = parseEntityId('device:phone1');
    expect(result.prefix).toBe('device');
    expect(result.value).toBe('phone1');
    expect(result.raw).toBe('device:phone1');
  });

  it('parses unprefixed IDs', () => {
    const result = parseEntityId('plain-id');
    expect(result.prefix).toBeNull();
    expect(result.value).toBe('plain-id');
    expect(result.raw).toBe('plain-id');
  });

  it('handles multiple colons (first colon wins)', () => {
    const result = parseEntityId('device:sub:123');
    expect(result.prefix).toBe('device');
    expect(result.value).toBe('sub:123');
  });

  it('handles edge case of leading colon', () => {
    const result = parseEntityId(':abc');
    expect(result.prefix).toBeNull();
    expect(result.value).toBe(':abc');
  });

  it('handles edge case of trailing colon', () => {
    const result = parseEntityId('abc:');
    expect(result.prefix).toBeNull();
    expect(result.value).toBe('abc:');
  });
});

describe('groupByEntity', () => {
  it('groups events by id', () => {
    const events: TrackableEvent<string>[] = [
      { time: 1000, lat: 39.75, lon: -105, data: 'a', id: 'device:phone1' },
      { time: 2000, lat: 39.75, lon: -105, data: 'b', id: 'device:phone2' },
      { time: 3000, lat: 39.75, lon: -105, data: 'c', id: 'device:phone1' },
    ];
    const groups = groupByEntity(events);
    expect(groups.size).toBe(2);
    expect(groups.get('device:phone1')!.length).toBe(2);
    expect(groups.get('device:phone2')!.length).toBe(1);
  });

  it('puts events without id into _ungrouped', () => {
    const events: TrackableEvent<string>[] = [
      { time: 1000, lat: 39.75, lon: -105, data: 'a' },
      { time: 2000, lat: 39.75, lon: -105, data: 'b', id: 'x' },
    ];
    const groups = groupByEntity(events);
    expect(groups.get('_ungrouped')!.length).toBe(1);
    expect(groups.get('x')!.length).toBe(1);
  });
});

describe('groupByCapture', () => {
  it('groups events by captureId', () => {
    const events: TrackableEvent<string>[] = [
      { time: 1000, lat: 39.75, lon: -105, data: 'a', captureId: 'flight-1' },
      { time: 2000, lat: 39.75, lon: -105, data: 'b', captureId: 'flight-2' },
      { time: 3000, lat: 39.75, lon: -105, data: 'c', captureId: 'flight-1' },
    ];
    const groups = groupByCapture(events);
    expect(groups.size).toBe(2);
    expect(groups.get('flight-1')!.length).toBe(2);
    expect(groups.get('flight-2')!.length).toBe(1);
  });
});

describe('uniqueEntityIds / uniqueCaptureIds', () => {
  it('extracts unique entity IDs', () => {
    const events: TrackableEvent<string>[] = [
      { time: 1000, lat: 39.75, lon: -105, data: 'a', id: 'x' },
      { time: 2000, lat: 39.75, lon: -105, data: 'b', id: 'y' },
      { time: 3000, lat: 39.75, lon: -105, data: 'c', id: 'x' },
      { time: 4000, lat: 39.75, lon: -105, data: 'd' }, // no id
    ];
    const ids = uniqueEntityIds(events);
    expect(ids.sort()).toEqual(['x', 'y']);
  });

  it('extracts unique capture IDs', () => {
    const events: TrackableEvent<string>[] = [
      { time: 1000, lat: 39.75, lon: -105, data: 'a', captureId: 'c1' },
      { time: 2000, lat: 39.75, lon: -105, data: 'b', captureId: 'c1' },
      { time: 3000, lat: 39.75, lon: -105, data: 'c', captureId: 'c2' },
    ];
    const ids = uniqueCaptureIds(events);
    expect(ids.sort()).toEqual(['c1', 'c2']);
  });
});

describe('analyze with entity IDs', () => {
  it('includes entity breakdowns when multiple entities present', () => {
    const homeLat = 39.75;
    const homeLon = -105.0;
    const workLat = 39.75 + 2000 / 111320;
    const workLon = -105.0 + 2000 / (111320 * Math.cos(39.75 * Math.PI / 180));

    const events: TrackableEvent<string>[] = [];
    // Entity A: 5-day routine
    for (let day = 0; day < 5; day++) {
      const dayEvents = makeDailyRoutine('routineA', { day, homeLat, homeLon, workLat, workLon });
      for (const e of dayEvents) {
        events.push({ ...e, id: 'device:phoneA' });
      }
    }
    // Entity B: 5-day routine at slightly different location
    for (let day = 0; day < 5; day++) {
      const dayEvents = makeDailyRoutine('routineB', {
        day,
        homeLat: homeLat + 0.01,
        homeLon: homeLon + 0.01,
        workLat: workLat + 0.01,
        workLon: workLon + 0.01,
      });
      for (const e of dayEvents) {
        events.push({ ...e, id: 'device:phoneB' });
      }
    }

    const result = analyze(events);

    expect(result.entities).toBeDefined();
    expect(result.entities!.length).toBe(2);

    const entityA = result.entities!.find(e => e.id === 'device:phoneA')!;
    const entityB = result.entities!.find(e => e.id === 'device:phoneB')!;

    expect(entityA).toBeDefined();
    expect(entityB).toBeDefined();
    expect(entityA.eventCount).toBeGreaterThan(0);
    expect(entityB.eventCount).toBeGreaterThan(0);
    expect(entityA.result.clusters.length).toBeGreaterThan(0);
    expect(entityB.result.clusters.length).toBeGreaterThan(0);
  });

  it('does not include entity breakdowns for single entity', () => {
    const events: TrackableEvent<string>[] = [];
    for (let day = 0; day < 3; day++) {
      const dayEvents = makeDailyRoutine('test', { day });
      for (const e of dayEvents) {
        events.push({ ...e, id: 'device:only' });
      }
    }
    const result = analyze(events);
    expect(result.entities).toBeUndefined();
  });

  it('does not include entity breakdowns when no IDs present', () => {
    const events = [];
    for (let day = 0; day < 3; day++) {
      events.push(...makeDailyRoutine('test', { day }));
    }
    const result = analyze(events);
    expect(result.entities).toBeUndefined();
  });
});

describe('analyze with capture IDs', () => {
  it('includes capture breakdowns when captures present', () => {
    const events: TrackableEvent<string>[] = [];

    // Capture 1: morning data
    const morning = makeDwell('dwell', { count: 15, intervalMs: 2 * 60_000 });
    for (const e of morning) {
      events.push({ ...e, captureId: 'capture-morning', id: 'device:sensor1' });
    }

    // Capture 2: afternoon data
    const afternoon = makeDwell('dwell', {
      count: 15,
      intervalMs: 2 * 60_000,
      startTime: Date.now() + 6 * 60 * 60_000,
    });
    for (const e of afternoon) {
      events.push({ ...e, captureId: 'capture-afternoon', id: 'device:sensor1' });
    }

    const result = analyze(events);

    expect(result.captures).toBeDefined();
    expect(result.captures!.length).toBe(2);

    const c1 = result.captures!.find(c => c.captureId === 'capture-morning')!;
    expect(c1).toBeDefined();
    expect(c1.entityIds).toContain('device:sensor1');
    expect(c1.eventCount).toBe(15);
  });
});

describe('analyzeByEntity', () => {
  it('returns per-entity results', () => {
    const events: TrackableEvent<string>[] = [];
    for (let day = 0; day < 3; day++) {
      const dayEventsA = makeDailyRoutine('A', { day });
      for (const e of dayEventsA) events.push({ ...e, id: 'person:alice' });

      const dayEventsB = makeDailyRoutine('B', { day });
      for (const e of dayEventsB) events.push({ ...e, id: 'person:bob' });
    }

    const results = analyzeByEntity(events);
    expect(results.size).toBe(2);
    expect(results.has('person:alice')).toBe(true);
    expect(results.has('person:bob')).toBe(true);

    const alice = results.get('person:alice')!;
    expect(alice.clusters.length).toBeGreaterThan(0);
  });
});

describe('analyzeByCapture', () => {
  it('returns per-capture results', () => {
    const events: TrackableEvent<string>[] = [];

    const flight1 = makeDwell('f1', { count: 15, intervalMs: 2 * 60_000 });
    for (const e of flight1) events.push({ ...e, captureId: 'flight-1' });

    const flight2 = makeDwell('f2', {
      count: 15,
      intervalMs: 2 * 60_000,
      startTime: Date.now() + 24 * 60 * 60_000,
    });
    for (const e of flight2) events.push({ ...e, captureId: 'flight-2' });

    const results = analyzeByCapture(events);
    expect(results.size).toBe(2);
    expect(results.has('flight-1')).toBe(true);
    expect(results.has('flight-2')).toBe(true);
  });
});

describe('id and captureId preservation', () => {
  it('preserves id and captureId through the pipeline', () => {
    const events: TrackableEvent<string>[] = makeDwell('test', {
      count: 15,
      intervalMs: 2 * 60_000,
    }).map(e => ({ ...e, id: 'device:sensor1', captureId: 'session-42' }));

    const result = analyze(events);

    // Check clusters preserve the fields
    for (const cluster of result.clusters) {
      for (const event of cluster.events) {
        expect(event.id).toBe('device:sensor1');
        expect(event.captureId).toBe('session-42');
      }
    }

    // Check dwell zones preserve the fields
    for (const dz of result.dwellZones) {
      for (const event of dz.events) {
        expect(event.id).toBe('device:sensor1');
        expect(event.captureId).toBe('session-42');
      }
    }
  });
});
