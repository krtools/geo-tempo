import type { IndexedEvent, DwellZone, RecurringLocation, TransitCorridor, Anomaly } from '../types.js';
import type { GeoTempoConfig } from '../config.js';
import { haversineMeters } from '../utils/geo.js';
import { mean, stddev, zScore } from '../utils/stats.js';

export function detectAnomalies<T>(
  noise: IndexedEvent<T>[],
  dwellZones: DwellZone<T>[],
  recurringLocations: RecurringLocation<T>[],
  transitCorridors: TransitCorridor<T>[],
  config: GeoTempoConfig,
): Anomaly<T>[] {
  const anomalies: Anomaly<T>[] = [];
  const threshold = config.anomalyZScoreThreshold;

  // 1. Novel locations: noise points far from any known dwell zone
  for (const noiseEvent of noise) {
    let minDist = Infinity;
    let closestZone: DwellZone<T> | undefined;

    for (const dz of dwellZones) {
      const dist = haversineMeters(
        noiseEvent.lat, noiseEvent.lon,
        dz.centroid.lat, dz.centroid.lon,
      );
      if (dist < minDist) {
        minDist = dist;
        closestZone = dz;
      }
    }

    if (dwellZones.length === 0 || minDist > config.epsSpatialMeters * 5) {
      anomalies.push({
        type: 'novel_location',
        zScore: dwellZones.length > 0 ? minDist / config.epsSpatialMeters : 0,
        description: `Point at (${noiseEvent.lat.toFixed(4)}, ${noiseEvent.lon.toFixed(4)}) is ${Math.round(minDist)}m from nearest known zone`,
        events: [noiseEvent],
        relatedZone: closestZone,
      });
    } else if (minDist > config.epsSpatialMeters) {
      anomalies.push({
        type: 'noise_point',
        zScore: minDist / config.epsSpatialMeters,
        description: `Noise point ${Math.round(minDist)}m from nearest zone`,
        events: [noiseEvent],
        relatedZone: closestZone,
      });
    }
  }

  // 2. Unusual dwell durations within recurring locations
  for (const rl of recurringLocations) {
    const durations = rl.dwellZones.map(dz => dz.totalDwellMs);
    const m = mean(durations);
    const sd = stddev(durations);

    if (sd > 0) {
      for (const dz of rl.dwellZones) {
        const z = zScore(dz.totalDwellMs, m, sd);
        if (Math.abs(z) >= threshold) {
          anomalies.push({
            type: 'unusual_duration',
            zScore: Math.abs(z),
            description: `Dwell at (${dz.centroid.lat.toFixed(4)}, ${dz.centroid.lon.toFixed(4)}) lasted ${Math.round(dz.totalDwellMs / 60_000)}min (z=${z.toFixed(1)})`,
            events: dz.events,
            relatedZone: dz,
          });
        }
      }
    }
  }

  // 3. Unusual visit times within recurring locations
  for (const rl of recurringLocations) {
    const allHours = rl.dwellZones.flatMap(dz =>
      dz.events.map(e => new Date(e.time).getHours()),
    );
    const m = mean(allHours);
    const sd = stddev(allHours);

    if (sd > 0) {
      for (const dz of rl.dwellZones) {
        const visitHour = new Date(dz.timeRange.start).getHours();
        const z = zScore(visitHour, m, sd);
        if (Math.abs(z) >= threshold) {
          anomalies.push({
            type: 'unusual_time',
            zScore: Math.abs(z),
            description: `Visit at ${visitHour}:00 is unusual (typical: ~${Math.round(m)}:00, z=${z.toFixed(1)})`,
            events: dz.events,
            relatedZone: dz,
          });
        }
      }
    }
  }

  // 4. Unusual route durations
  for (const corridor of transitCorridors) {
    if (corridor.frequency < 2) continue;

    // Split corridor events into individual trips by large time gaps
    const sortedEvents = [...corridor.events].sort((a, b) => a.time - b.time);
    const tripDurations: number[] = [];
    let tripStart = sortedEvents[0]?.time ?? 0;
    let tripEnd = tripStart;

    for (let i = 1; i < sortedEvents.length; i++) {
      if (sortedEvents[i].time - sortedEvents[i - 1].time > config.epsTemporalMs) {
        tripDurations.push(tripEnd - tripStart);
        tripStart = sortedEvents[i].time;
      }
      tripEnd = sortedEvents[i].time;
    }
    tripDurations.push(tripEnd - tripStart);

    const m = mean(tripDurations);
    const sd = stddev(tripDurations);

    if (sd > 0) {
      for (const dur of tripDurations) {
        const z = zScore(dur, m, sd);
        if (Math.abs(z) >= threshold) {
          anomalies.push({
            type: 'unusual_route',
            zScore: Math.abs(z),
            description: `Transit took ${Math.round(dur / 60_000)}min (avg: ${Math.round(m / 60_000)}min, z=${z.toFixed(1)})`,
            events: corridor.events,
            relatedCorridor: corridor,
          });
        }
      }
    }
  }

  return anomalies;
}
