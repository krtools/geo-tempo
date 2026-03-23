import type { TrackableEvent } from '../src/types.js';

// Denver area: 39.75, -105.0
const BASE_LAT = 39.75;
const BASE_LON = -105.0;
const METER_TO_LAT = 1 / 111_320;
const METER_TO_LON = 1 / (111_320 * Math.cos(BASE_LAT * Math.PI / 180));

interface DwellOptions {
  lat?: number;
  lon?: number;
  startTime?: number;
  count?: number;
  intervalMs?: number;
  jitterMeters?: number;
}

/**
 * Generate a cluster of stationary events around a point.
 * Events are spaced `intervalMs` apart with small spatial jitter.
 */
export function makeDwell<T = string>(
  data: T,
  opts: DwellOptions = {},
): TrackableEvent<T>[] {
  const {
    lat = BASE_LAT,
    lon = BASE_LON,
    startTime = Date.now(),
    count = 10,
    intervalMs = 60_000,
    jitterMeters = 10,
  } = opts;

  const events: TrackableEvent<T>[] = [];
  for (let i = 0; i < count; i++) {
    // Small random jitter within jitterMeters
    const angle = seededRandom(i * 7 + 3) * 2 * Math.PI;
    const r = seededRandom(i * 13 + 5) * jitterMeters;
    events.push({
      time: startTime + i * intervalMs,
      lat: lat + r * METER_TO_LAT * Math.cos(angle),
      lon: lon + r * METER_TO_LON * Math.sin(angle),
      data,
    });
  }
  return events;
}

interface TransitOptions {
  fromLat?: number;
  fromLon?: number;
  toLat?: number;
  toLon?: number;
  startTime?: number;
  count?: number;
  durationMs?: number;
}

/**
 * Generate a straight-line transit between two points.
 * Points are evenly spaced in time and space.
 */
export function makeTransit<T = string>(
  data: T,
  opts: TransitOptions = {},
): TrackableEvent<T>[] {
  const {
    fromLat = BASE_LAT,
    fromLon = BASE_LON,
    toLat = BASE_LAT + 2000 * METER_TO_LAT,
    toLon = BASE_LON + 2000 * METER_TO_LON,
    startTime = Date.now(),
    count = 10,
    durationMs = 10 * 60_000,
  } = opts;

  const events: TrackableEvent<T>[] = [];
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0;
    events.push({
      time: startTime + t * durationMs,
      lat: fromLat + t * (toLat - fromLat),
      lon: fromLon + t * (toLon - fromLon),
      data,
    });
  }
  return events;
}

interface DailyRoutineOptions {
  day?: number; // day offset from base date (0 = today)
  homeLat?: number;
  homeLon?: number;
  workLat?: number;
  workLon?: number;
}

/**
 * Generate a full home→commute→work→commute→home day.
 * Returns ~45 events per day with realistic timing.
 */
export function makeDailyRoutine<T = string>(
  data: T,
  opts: DailyRoutineOptions = {},
): TrackableEvent<T>[] {
  const {
    day = 0,
    homeLat = BASE_LAT,
    homeLon = BASE_LON,
    workLat = BASE_LAT + 2000 * METER_TO_LAT,
    workLon = BASE_LON + 2000 * METER_TO_LON,
  } = opts;

  // Base: 6 AM on the given day
  const baseTime = new Date(2025, 0, 1 + day, 6, 0, 0).getTime();

  const events: TrackableEvent<T>[] = [];

  // Morning at home: 6:00 - 7:30 (10 events, every ~9 min)
  events.push(...makeDwell(data, {
    lat: homeLat, lon: homeLon,
    startTime: baseTime,
    count: 10, intervalMs: 9 * 60_000,
    jitterMeters: 15,
  }));

  // Commute to work: 7:30 - 8:00 (5 events over 30 min)
  events.push(...makeTransit(data, {
    fromLat: homeLat, fromLon: homeLon,
    toLat: workLat, toLon: workLon,
    startTime: baseTime + 90 * 60_000,
    count: 5, durationMs: 30 * 60_000,
  }));

  // At work: 8:00 - 17:00 (20 events, every ~27 min)
  events.push(...makeDwell(data, {
    lat: workLat, lon: workLon,
    startTime: baseTime + 120 * 60_000,
    count: 20, intervalMs: 27 * 60_000,
    jitterMeters: 20,
  }));

  // Commute home: 17:00 - 17:30 (5 events over 30 min)
  events.push(...makeTransit(data, {
    fromLat: workLat, fromLon: workLon,
    toLat: homeLat, toLon: homeLon,
    startTime: baseTime + 660 * 60_000,
    count: 5, durationMs: 30 * 60_000,
  }));

  // Evening at home: 17:30 - 21:00 (8 events, every ~26 min)
  events.push(...makeDwell(data, {
    lat: homeLat, lon: homeLon,
    startTime: baseTime + 690 * 60_000,
    count: 8, intervalMs: 26 * 60_000,
    jitterMeters: 15,
  }));

  return events;
}

/**
 * Generate a minimal 3-entity encounter scenario.
 * Entity A and B meet repeatedly at location 1.
 * Entity B and C meet repeatedly at location 2.
 * This forms an A→B→C handoff chain.
 */
export function makeEncounterScenario<T = string>(
  data: T,
  opts: {
    days?: number;
    meetingsPerDay?: number;
    meetLat1?: number;
    meetLon1?: number;
    meetLat2?: number;
    meetLon2?: number;
  } = {},
): TrackableEvent<T>[] {
  const {
    days = 5,
    meetingsPerDay = 1,
    meetLat1 = BASE_LAT,
    meetLon1 = BASE_LON,
    meetLat2 = BASE_LAT + 500 * METER_TO_LAT,
    meetLon2 = BASE_LON + 500 * METER_TO_LON,
  } = opts;

  const events: TrackableEvent<T>[] = [];

  for (let day = 0; day < days; day++) {
    const dayBase = new Date(2025, 0, 1 + day, 10, 0, 0).getTime();

    for (let m = 0; m < meetingsPerDay; m++) {
      const meetTime1 = dayBase + m * 3600_000;

      // Entity A at meeting location 1
      for (let i = 0; i < 5; i++) {
        const angle = seededRandom((day * 100 + m * 10 + i) * 7 + 1) * 2 * Math.PI;
        const r = seededRandom((day * 100 + m * 10 + i) * 13 + 2) * 10;
        events.push({
          time: meetTime1 + i * 60_000,
          lat: meetLat1 + r * METER_TO_LAT * Math.cos(angle),
          lon: meetLon1 + r * METER_TO_LON * Math.sin(angle),
          data,
          id: 'person:alpha',
        });
      }

      // Entity B at meeting location 1 (overlapping time with A)
      for (let i = 0; i < 5; i++) {
        const angle = seededRandom((day * 100 + m * 10 + i) * 7 + 3) * 2 * Math.PI;
        const r = seededRandom((day * 100 + m * 10 + i) * 13 + 4) * 10;
        events.push({
          time: meetTime1 + i * 60_000 + 30_000,
          lat: meetLat1 + r * METER_TO_LAT * Math.cos(angle),
          lon: meetLon1 + r * METER_TO_LON * Math.sin(angle),
          data,
          id: 'person:bravo',
        });
      }

      // Entity B at meeting location 2 (2 hours later)
      const meetTime2 = meetTime1 + 2 * 3600_000;
      for (let i = 0; i < 5; i++) {
        const angle = seededRandom((day * 100 + m * 10 + i) * 7 + 5) * 2 * Math.PI;
        const r = seededRandom((day * 100 + m * 10 + i) * 13 + 6) * 10;
        events.push({
          time: meetTime2 + i * 60_000,
          lat: meetLat2 + r * METER_TO_LAT * Math.cos(angle),
          lon: meetLon2 + r * METER_TO_LON * Math.sin(angle),
          data,
          id: 'person:bravo',
        });
      }

      // Entity C at meeting location 2 (overlapping time with B)
      for (let i = 0; i < 5; i++) {
        const angle = seededRandom((day * 100 + m * 10 + i) * 7 + 7) * 2 * Math.PI;
        const r = seededRandom((day * 100 + m * 10 + i) * 13 + 8) * 10;
        events.push({
          time: meetTime2 + i * 60_000 + 30_000,
          lat: meetLat2 + r * METER_TO_LAT * Math.cos(angle),
          lon: meetLon2 + r * METER_TO_LON * Math.sin(angle),
          data,
          id: 'person:charlie',
        });
      }
    }
  }

  return events;
}

// Deterministic pseudo-random for reproducible test data
function seededRandom(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 49297;
  return x - Math.floor(x);
}
