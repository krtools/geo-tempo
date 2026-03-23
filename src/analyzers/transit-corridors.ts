import type { IndexedEvent, DwellZone, TransitCorridor } from '../types.js';
import type { GeoTempoConfig } from '../config.js';
import { haversineMeters, simplifyPolyline } from '../utils/geo.js';
import { mean } from '../utils/stats.js';

export function findTransitCorridors<T>(
  allEvents: IndexedEvent<T>[],
  dwellZones: DwellZone<T>[],
  noise: IndexedEvent<T>[],
  config: GeoTempoConfig,
): TransitCorridor<T>[] {
  if (dwellZones.length < 2 || noise.length === 0) return [];

  const sorted = [...allEvents].sort((a, b) => a.time - b.time);

  // Map event indices to their dwell zone
  const eventToDwellZone = new Map<number, DwellZone<T>>();
  const dwellEventIndices = new Set<number>();
  for (const dz of dwellZones) {
    for (const e of dz.events) {
      dwellEventIndices.add(e.idx);
      eventToDwellZone.set(e.idx, dz);
    }
  }

  // Walk time-sorted events and extract transit segments between dwell zones
  type Segment = {
    events: IndexedEvent<T>[];
    fromZone: DwellZone<T> | null;
    toZone: DwellZone<T> | null;
  };
  const segments: Segment[] = [];

  let currentTransit: IndexedEvent<T>[] = [];
  let lastDwellZone: DwellZone<T> | null = null;

  for (const event of sorted) {
    if (dwellEventIndices.has(event.idx)) {
      const dz = eventToDwellZone.get(event.idx)!;
      if (currentTransit.length > 0) {
        segments.push({
          events: currentTransit,
          fromZone: lastDwellZone,
          toZone: dz,
        });
        currentTransit = [];
      }
      lastDwellZone = dz;
    } else {
      currentTransit.push(event);
    }
  }

  if (currentTransit.length > 0) {
    segments.push({
      events: currentTransit,
      fromZone: lastDwellZone,
      toZone: null,
    });
  }

  const validSegments = segments.filter(s => s.events.length >= 2);

  // Group segments by spatial proximity of from/to centroids.
  // This merges the "same" commute across different days even though
  // the dwell zone IDs differ each day.
  const threshold = config.corridorMatchThresholdMeters;
  const groups: Segment[][] = [];
  const used = new Set<number>();

  for (let i = 0; i < validSegments.length; i++) {
    if (used.has(i)) continue;
    const group = [validSegments[i]];
    used.add(i);

    for (let j = i + 1; j < validSegments.length; j++) {
      if (used.has(j)) continue;
      if (endpointsMatch(validSegments[i], validSegments[j], threshold)) {
        group.push(validSegments[j]);
        used.add(j);
      }
    }
    groups.push(group);
  }

  // Build TransitCorridor objects
  const corridors: TransitCorridor<T>[] = [];
  let id = 0;

  for (const group of groups) {
    const representative = group.reduce((a, b) =>
      a.events.length > b.events.length ? a : b,
    );

    const simplified = simplifyPolyline(
      representative.events.map(e => ({ lat: e.lat, lon: e.lon })),
      config.corridorSimplificationMeters,
    );

    const waypoints = simplified.map(wp => {
      let closestIdx = 0;
      let closestDist = Infinity;
      for (let j = 0; j < representative.events.length; j++) {
        const dlat = representative.events[j].lat - wp.lat;
        const dlon = representative.events[j].lon - wp.lon;
        const d = dlat * dlat + dlon * dlon;
        if (d < closestDist) {
          closestDist = d;
          closestIdx = j;
        }
      }
      return { ...wp, time: representative.events[closestIdx].time };
    });

    const durations = group.map(s => {
      const times = s.events.map(e => e.time);
      return Math.max(...times) - Math.min(...times);
    });

    const allGroupEvents = group.flatMap(s => s.events);

    corridors.push({
      id: id++,
      waypoints,
      frequency: group.length,
      avgDurationMs: mean(durations),
      fromZone: group[0].fromZone,
      toZone: group[0].toZone,
      events: allGroupEvents,
    });
  }

  return corridors;
}

/** Check if two segments connect the same pair of places (by centroid proximity). */
function endpointsMatch<T>(a: Segment<T>, b: Segment<T>, threshold: number): boolean {
  const fromDist = centroidDist(a.fromZone, b.fromZone);
  const toDist = centroidDist(a.toZone, b.toZone);
  return fromDist <= threshold && toDist <= threshold;
}

type Segment<T> = {
  events: IndexedEvent<T>[];
  fromZone: DwellZone<T> | null;
  toZone: DwellZone<T> | null;
};

function centroidDist<T>(a: DwellZone<T> | null, b: DwellZone<T> | null): number {
  if (a === null && b === null) return 0;
  if (a === null || b === null) return Infinity;
  return haversineMeters(a.centroid.lat, a.centroid.lon, b.centroid.lat, b.centroid.lon);
}
