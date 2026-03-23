import type { Cluster, DwellZone } from '../types.js';
import type { GeoTempoConfig } from '../config.js';
import { boundingRadius } from '../utils/geo.js';

export function extractDwellZones<T>(
  clusters: Cluster<T>[],
  config: GeoTempoConfig,
): DwellZone<T>[] {
  const dwellZones: DwellZone<T>[] = [];
  let id = 0;

  for (const cluster of clusters) {
    // Must be a stationary cluster
    if (cluster.avgVelocity > config.maxStationarySpeedMps) continue;

    // Must exceed minimum dwell duration
    const duration = cluster.timeRange.end - cluster.timeRange.start;
    if (duration < config.minDwellDurationMs) continue;

    // Count distinct visits: gaps > epsTemporalMs = separate visit
    const sortedEvents = [...cluster.events].sort((a, b) => a.time - b.time);
    let visitCount = 1;
    for (let i = 1; i < sortedEvents.length; i++) {
      if (sortedEvents[i].time - sortedEvents[i - 1].time > config.epsTemporalMs) {
        visitCount++;
      }
    }

    const radius = boundingRadius(cluster.events, cluster.centroid);

    dwellZones.push({
      id: id++,
      centroid: cluster.centroid,
      radiusMeters: radius,
      timeRange: cluster.timeRange,
      totalDwellMs: duration,
      visitCount,
      events: cluster.events,
      cluster,
    });
  }

  return dwellZones;
}
