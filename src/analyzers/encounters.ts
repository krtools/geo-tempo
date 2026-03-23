import type { IndexedEvent, Encounter, DwellZone } from '../types.js';
import type { GeoTempoConfig } from '../config.js';
import { haversineMeters, centroid } from '../utils/geo.js';
import { mean } from '../utils/stats.js';

/**
 * Detect encounters: moments when two or more entities are co-located in space and time.
 * Uses a sweep-line approach on time-sorted events with a sliding temporal window.
 */
export function detectEncounters<T>(
  events: IndexedEvent<T>[],
  dwellZones: DwellZone<T>[],
  config: GeoTempoConfig,
): Encounter<T>[] {
  // Filter to events with entity IDs
  const withIds = events.filter(e => e.id);
  if (withIds.length === 0) return [];

  // Sort by time
  const sorted = [...withIds].sort((a, b) => a.time - b.time);

  // Find co-located event pairs between different entities within the temporal window
  // Group overlapping pairs into encounter segments
  const pairEncounters = new Map<string, { events: IndexedEvent<T>[]; distances: number[] }[]>();

  let windowStart = 0;
  for (let i = 0; i < sorted.length; i++) {
    // Advance window start
    while (windowStart < i && sorted[i].time - sorted[windowStart].time > config.encounterTemporalMs) {
      windowStart++;
    }

    // Check against all events in window from different entities
    for (let j = windowStart; j < i; j++) {
      if (sorted[j].id === sorted[i].id) continue;

      const dist = haversineMeters(
        sorted[i].lat, sorted[i].lon,
        sorted[j].lat, sorted[j].lon,
      );
      if (dist > config.encounterSpatialMeters) continue;

      // Found a co-location between two entities
      const pairKey = [sorted[i].id!, sorted[j].id!].sort().join('|');
      let segments = pairEncounters.get(pairKey);
      if (!segments) {
        segments = [];
        pairEncounters.set(pairKey, segments);
      }

      // Try to append to the last segment if temporally close
      const lastSeg = segments[segments.length - 1];
      const evtTime = Math.max(sorted[i].time, sorted[j].time);
      if (lastSeg) {
        const lastTime = Math.max(...lastSeg.events.map(e => e.time));
        if (evtTime - lastTime <= config.encounterTemporalMs) {
          // Add both events if not already present
          addIfNew(lastSeg.events, sorted[i]);
          addIfNew(lastSeg.events, sorted[j]);
          lastSeg.distances.push(dist);
          continue;
        }
      }

      // Start new segment
      segments.push({
        events: [sorted[i], sorted[j]],
        distances: [dist],
      });
    }
  }

  // Convert segments to Encounter objects
  const encounters: Encounter<T>[] = [];
  let nextId = 0;

  for (const [pairKey, segments] of pairEncounters) {
    const entityIds = pairKey.split('|');

    for (const seg of segments) {
      const times = seg.events.map(e => e.time);
      const start = Math.min(...times);
      const end = Math.max(...times);
      const durationMs = end - start;

      if (durationMs < config.encounterMinDurationMs) continue;

      const c = centroid(seg.events);
      const avgDist = mean(seg.distances);

      // Match to nearby dwell zone
      const matchedZone = findNearestDwellZone(c, dwellZones, config.encounterSpatialMeters);

      encounters.push({
        id: nextId++,
        entityIds: [...entityIds],
        centroid: c,
        timeRange: { start, end },
        durationMs,
        proximityMeters: avgDist,
        events: [...seg.events].sort((a, b) => a.time - b.time),
        location: matchedZone ?? undefined,
      });
    }
  }

  // Also detect multi-entity encounters (3+ entities at once)
  // by merging overlapping pairwise encounters
  const merged = mergeMultiEntityEncounters(encounters, config);

  return merged.sort((a, b) => a.timeRange.start - b.timeRange.start);
}

function addIfNew<T>(arr: IndexedEvent<T>[], event: IndexedEvent<T>): void {
  if (!arr.some(e => e.idx === event.idx)) {
    arr.push(event);
  }
}

function findNearestDwellZone<T>(
  point: { lat: number; lon: number },
  dwellZones: DwellZone<T>[],
  maxDist: number,
): DwellZone<T> | null {
  let best: DwellZone<T> | null = null;
  let bestDist = maxDist;
  for (const dz of dwellZones) {
    const d = haversineMeters(point.lat, point.lon, dz.centroid.lat, dz.centroid.lon);
    if (d < bestDist) {
      bestDist = d;
      best = dz;
    }
  }
  return best;
}

/**
 * Merge pairwise encounters that overlap in time and space into multi-entity encounters.
 */
function mergeMultiEntityEncounters<T>(
  encounters: Encounter<T>[],
  config: GeoTempoConfig,
): Encounter<T>[] {
  if (encounters.length <= 1) return encounters;

  const sorted = [...encounters].sort((a, b) => a.timeRange.start - b.timeRange.start);
  const merged: Encounter<T>[] = [];
  const consumed = new Set<number>();

  for (let i = 0; i < sorted.length; i++) {
    if (consumed.has(i)) continue;

    let current = sorted[i];
    let entitySet = new Set(current.entityIds);
    let allEvents = [...current.events];
    let allDistances = [current.proximityMeters];
    let start = current.timeRange.start;
    let end = current.timeRange.end;

    // Look for overlapping encounters
    for (let j = i + 1; j < sorted.length; j++) {
      if (consumed.has(j)) continue;
      const other = sorted[j];

      // Must overlap in time
      if (other.timeRange.start > end) break;

      // Must overlap in space
      const dist = haversineMeters(
        current.centroid.lat, current.centroid.lon,
        other.centroid.lat, other.centroid.lon,
      );
      if (dist > config.encounterSpatialMeters) continue;

      // Must share at least one entity
      const hasShared = other.entityIds.some(id => entitySet.has(id));
      if (!hasShared) continue;

      // Merge
      consumed.add(j);
      for (const id of other.entityIds) entitySet.add(id);
      for (const e of other.events) addIfNew(allEvents, e);
      allDistances.push(other.proximityMeters);
      start = Math.min(start, other.timeRange.start);
      end = Math.max(end, other.timeRange.end);
    }

    const c = centroid(allEvents);
    merged.push({
      id: current.id,
      entityIds: [...entitySet].sort(),
      centroid: c,
      timeRange: { start, end },
      durationMs: end - start,
      proximityMeters: mean(allDistances),
      events: allEvents.sort((a, b) => a.time - b.time),
      location: current.location,
    });
  }

  // Re-number IDs
  for (let i = 0; i < merged.length; i++) {
    merged[i].id = i;
  }
  return merged;
}
