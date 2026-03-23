import type { Encounter, EncounterPattern } from '../types.js';
import type { GeoTempoConfig } from '../config.js';
import { haversineMeters, centroid } from '../utils/geo.js';
import { mean, normalize } from '../utils/stats.js';

/**
 * Detect repeated encounter patterns between entity pairs.
 * Groups encounters by entity pair, sub-groups by spatial proximity,
 * and computes frequency/regularity/strength metrics.
 */
export function detectEncounterPatterns<T>(
  encounters: Encounter<T>[],
  config: GeoTempoConfig,
): EncounterPattern<T>[] {
  if (encounters.length === 0) return [];

  // Group encounters by sorted entity-pair key (for pairwise patterns)
  const byPair = new Map<string, Encounter<T>[]>();
  for (const enc of encounters) {
    // For multi-entity encounters, generate all pairwise keys
    for (let i = 0; i < enc.entityIds.length; i++) {
      for (let j = i + 1; j < enc.entityIds.length; j++) {
        const key = [enc.entityIds[i], enc.entityIds[j]].sort().join('|');
        let arr = byPair.get(key);
        if (!arr) {
          arr = [];
          byPair.set(key, arr);
        }
        arr.push(enc);
      }
    }
  }

  const patterns: EncounterPattern<T>[] = [];
  let nextId = 0;

  for (const [pairKey, pairEncounters] of byPair) {
    const entityIds = pairKey.split('|');

    // Sub-group by spatial proximity (single-link clustering)
    const spatialGroups = clusterBySpatialProximity(pairEncounters, config.locationMergeRadiusMeters);

    for (const group of spatialGroups) {
      if (group.length < config.encounterMinOccurrences) continue;

      const allEvents = group.flatMap(e => e.events);
      const canonicalCentroid = centroid(group.map(e => e.centroid));

      // Unique days
      const days = new Set<string>();
      for (const enc of group) {
        const d = new Date(enc.timeRange.start);
        days.add(`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`);
      }

      // Regularity score based on inter-encounter gap consistency
      const sortedTimes = group.map(e => e.timeRange.start).sort((a, b) => a - b);
      let regularityScore = 0;
      if (sortedTimes.length >= 2) {
        const gaps: number[] = [];
        for (let i = 1; i < sortedTimes.length; i++) {
          gaps.push((sortedTimes[i] - sortedTimes[i - 1]) / (24 * 3600_000));
        }
        const meanGap = mean(gaps);
        const variance = gaps.reduce((sum, g) => sum + (g - meanGap) ** 2, 0) / gaps.length;
        regularityScore = 1 / (1 + Math.sqrt(variance));
      }

      // Time-of-day distribution (24 hourly buckets)
      const hourBuckets = new Array<number>(24).fill(0);
      for (const enc of group) {
        const hour = new Date(enc.timeRange.start).getHours();
        hourBuckets[hour]++;
      }
      const timeOfDayDistribution = normalize(hourBuckets);

      const avgDurationMs = mean(group.map(e => e.durationMs));
      const frequency = group.length;

      // Strength: composite of frequency, regularity, and duration
      const normalizedFreq = Math.min(frequency / 10, 1);
      const normalizedDuration = Math.min(avgDurationMs / (30 * 60_000), 1);
      const strength = normalizedFreq * 0.4 + regularityScore * 0.3 + normalizedDuration * 0.3;

      patterns.push({
        id: nextId++,
        entityIds: [...entityIds],
        canonicalCentroid,
        encounters: group,
        frequency,
        uniqueDays: days.size,
        regularityScore,
        avgDurationMs,
        timeOfDayDistribution,
        strength,
      });
    }
  }

  return patterns.sort((a, b) => b.strength - a.strength);
}

/**
 * Single-link clustering of encounters by spatial proximity.
 */
function clusterBySpatialProximity<T>(
  encounters: Encounter<T>[],
  mergeRadius: number,
): Encounter<T>[][] {
  const used = new Set<number>();
  const groups: Encounter<T>[][] = [];

  for (let i = 0; i < encounters.length; i++) {
    if (used.has(i)) continue;

    const group: Encounter<T>[] = [encounters[i]];
    used.add(i);

    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < encounters.length; j++) {
        if (used.has(j)) continue;
        for (const member of group) {
          const dist = haversineMeters(
            member.centroid.lat, member.centroid.lon,
            encounters[j].centroid.lat, encounters[j].centroid.lon,
          );
          if (dist <= mergeRadius) {
            group.push(encounters[j]);
            used.add(j);
            changed = true;
            break;
          }
        }
      }
    }

    groups.push(group);
  }

  return groups;
}
