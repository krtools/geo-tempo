import type { DwellZone, RecurringLocation } from '../types.js';
import type { GeoTempoConfig } from '../config.js';
import { haversineMeters, centroid, boundingRadius } from '../utils/geo.js';
import { normalize } from '../utils/stats.js';

export function findRecurringLocations<T>(
  dwellZones: DwellZone<T>[],
  config: GeoTempoConfig,
): RecurringLocation<T>[] {
  if (dwellZones.length === 0) return [];

  // Group dwell zones by spatial proximity (greedy single-link)
  const used = new Set<number>();
  const groups: DwellZone<T>[][] = [];

  for (let i = 0; i < dwellZones.length; i++) {
    if (used.has(i)) continue;

    const group: DwellZone<T>[] = [dwellZones[i]];
    used.add(i);

    // Keep expanding: any zone close to any member of the group gets pulled in
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < dwellZones.length; j++) {
        if (used.has(j)) continue;
        for (const member of group) {
          const dist = haversineMeters(
            member.centroid.lat, member.centroid.lon,
            dwellZones[j].centroid.lat, dwellZones[j].centroid.lon,
          );
          if (dist <= config.locationMergeRadiusMeters) {
            group.push(dwellZones[j]);
            used.add(j);
            changed = true;
            break;
          }
        }
      }
    }

    groups.push(group);
  }

  // Convert groups to RecurringLocation[]
  const results: RecurringLocation<T>[] = [];
  let id = 0;

  for (const group of groups) {
    // Count unique calendar days
    const days = new Set<string>();
    for (const dz of group) {
      const d = new Date(dz.timeRange.start);
      days.add(`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`);
    }

    if (days.size < config.minRecurrences) continue;

    const allEvents = group.flatMap(dz => dz.events);
    const canonicalCentroid = centroid(allEvents);
    const radius = boundingRadius(allEvents, canonicalCentroid);

    // Time-of-day distribution (24 hourly buckets)
    const hourBuckets = new Array<number>(24).fill(0);
    for (const event of allEvents) {
      const hour = new Date(event.time).getHours();
      hourBuckets[hour]++;
    }
    const timeOfDayDistribution = normalize(hourBuckets);

    // Regularity score based on consistency of inter-visit gaps
    const dayTimestamps = [...days].map(d => {
      const [y, m, day] = d.split('-').map(Number);
      return new Date(y, m - 1, day).getTime();
    }).sort((a, b) => a - b);

    let regularityScore = 0;
    if (dayTimestamps.length >= 2) {
      const gaps: number[] = [];
      for (let i = 1; i < dayTimestamps.length; i++) {
        gaps.push((dayTimestamps[i] - dayTimestamps[i - 1]) / (24 * 60 * 60_000));
      }
      const meanGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      const variance = gaps.reduce((a, b) => a + (b - meanGap) ** 2, 0) / gaps.length;
      regularityScore = 1 / (1 + Math.sqrt(variance));
    }

    const totalVisits = group.reduce((sum, dz) => sum + dz.visitCount, 0);

    results.push({
      id: id++,
      canonicalCentroid,
      radiusMeters: radius,
      frequency: totalVisits,
      uniqueDays: days.size,
      regularityScore,
      timeOfDayDistribution,
      dwellZones: group,
    });
  }

  return results;
}
