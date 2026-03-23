import type { TrackableEvent, IndexedEvent, Cluster } from '../types.js';
import type { GeoTempoConfig } from '../config.js';
import { SpatialIndex } from './spatial-index.js';
import { haversineMeters, centroid } from '../utils/geo.js';
import { symmetricEps } from './distance.js';
import { clamp, mean } from '../utils/stats.js';

/**
 * Sort events by time and compute velocity + drift factor for each.
 * Velocity is derived from temporally adjacent events, with a spatial cutoff
 * to avoid cross-contamination from distant events that share timestamps.
 */
export function preprocessEvents<T>(
  events: TrackableEvent<T>[],
  config: GeoTempoConfig,
): IndexedEvent<T>[] {
  if (events.length === 0) return [];

  const sorted = [...events].sort((a, b) => a.time - b.time);
  const spatialCutoff = config.epsSpatialMeters * 10;
  const halfWindow = Math.floor(config.driftSmoothing / 2);

  // First pass: compute raw velocities
  const rawVelocities: number[] = new Array(sorted.length).fill(0);

  for (let i = 0; i < sorted.length; i++) {
    const velocities: number[] = [];

    // Look backward
    for (let j = i - 1; j >= Math.max(0, i - config.driftSmoothing); j--) {
      const dist = haversineMeters(sorted[i].lat, sorted[i].lon, sorted[j].lat, sorted[j].lon);
      if (dist > spatialCutoff) continue;
      const dt = (sorted[i].time - sorted[j].time) / 1000;
      if (dt > 0) velocities.push(dist / dt);
    }

    // Look forward
    for (let j = i + 1; j <= Math.min(sorted.length - 1, i + config.driftSmoothing); j++) {
      const dist = haversineMeters(sorted[i].lat, sorted[i].lon, sorted[j].lat, sorted[j].lon);
      if (dist > spatialCutoff) continue;
      const dt = (sorted[j].time - sorted[i].time) / 1000;
      if (dt > 0) velocities.push(dist / dt);
    }

    rawVelocities[i] = velocities.length > 0 ? mean(velocities) : 0;
  }

  // Second pass: smooth velocities and compute drift factors
  const indexed: IndexedEvent<T>[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const windowStart = Math.max(0, i - halfWindow);
    const windowEnd = Math.min(sorted.length - 1, i + halfWindow);
    const windowVelocities: number[] = [];
    for (let j = windowStart; j <= windowEnd; j++) {
      windowVelocities.push(rawVelocities[j]);
    }
    const smoothedVelocity = mean(windowVelocities);

    // driftFactor: 1 when stationary, floor at 0.05
    const driftFactor = Math.max(
      0.05,
      1 - clamp(smoothedVelocity / config.maxStationarySpeedMps, 0, 1),
    );

    indexed.push({
      ...sorted[i],
      idx: i,
      velocity: smoothedVelocity,
      driftFactor,
    });
  }

  return indexed;
}

/**
 * Drift-compensated ST-DBSCAN.
 * Spatial epsilon is modulated by each point's drift factor.
 * Symmetric min() ensures the neighbor relationship is bidirectional.
 */
export function stDbscan<T>(
  events: IndexedEvent<T>[],
  config: GeoTempoConfig,
): { clusters: Cluster<T>[]; noise: IndexedEvent<T>[] } {
  if (events.length === 0) return { clusters: [], noise: [] };

  const spatialIndex = new SpatialIndex(events, config.epsSpatialMeters);

  // -1 = unvisited, 0 = noise, >0 = cluster ID
  const labels = new Int32Array(events.length).fill(-1);
  let nextClusterId = 1;

  for (let i = 0; i < events.length; i++) {
    if (labels[i] !== -1) continue;

    const neighbors = getNeighbors(events[i], spatialIndex, config);

    if (neighbors.length < config.minPoints) {
      labels[i] = 0; // noise
      continue;
    }

    // Start a new cluster
    const clusterId = nextClusterId++;
    labels[i] = clusterId;

    const seed: IndexedEvent<T>[] = [...neighbors];
    const queued = new Set<number>();
    for (const n of neighbors) queued.add(n.idx);
    queued.add(i);

    while (seed.length > 0) {
      const current = seed.pop()!;

      // Convert noise to border point
      if (labels[current.idx] === 0) {
        labels[current.idx] = clusterId;
      }

      // Skip if already assigned to a cluster
      if (labels[current.idx] !== -1 && labels[current.idx] !== clusterId) continue;
      if (labels[current.idx] === clusterId && current.idx !== events[current.idx]?.idx) continue;

      labels[current.idx] = clusterId;

      const currentNeighbors = getNeighbors(current, spatialIndex, config);

      if (currentNeighbors.length >= config.minPoints) {
        for (const n of currentNeighbors) {
          if (!queued.has(n.idx)) {
            queued.add(n.idx);
            seed.push(n);
          }
        }
      }
    }
  }

  // Build cluster objects
  const clusterMap = new Map<number, IndexedEvent<T>[]>();
  const noise: IndexedEvent<T>[] = [];

  for (let i = 0; i < events.length; i++) {
    if (labels[i] === 0) {
      noise.push(events[i]);
    } else {
      let arr = clusterMap.get(labels[i]);
      if (!arr) {
        arr = [];
        clusterMap.set(labels[i], arr);
      }
      arr.push(events[i]);
    }
  }

  const clusters: Cluster<T>[] = [];
  let id = 0;
  for (const [, clusterEvents] of clusterMap) {
    const c = centroid(clusterEvents);
    let minTime = Infinity;
    let maxTime = -Infinity;
    let velSum = 0;
    for (const e of clusterEvents) {
      if (e.time < minTime) minTime = e.time;
      if (e.time > maxTime) maxTime = e.time;
      velSum += e.velocity;
    }

    clusters.push({
      id: id++,
      events: clusterEvents,
      centroid: c,
      timeRange: { start: minTime, end: maxTime },
      avgVelocity: velSum / clusterEvents.length,
    });
  }

  return { clusters, noise };
}

function getNeighbors<T>(
  event: IndexedEvent<T>,
  spatialIndex: SpatialIndex<T>,
  config: GeoTempoConfig,
): IndexedEvent<T>[] {
  const candidates = spatialIndex.queryNeighborCandidates(event.lat, event.lon);
  const neighbors: IndexedEvent<T>[] = [];

  for (const candidate of candidates) {
    if (candidate.idx === event.idx) continue;

    // Temporal check first (cheaper)
    if (Math.abs(candidate.time - event.time) > config.epsTemporalMs) continue;

    // Spatial check with drift compensation
    const eps = symmetricEps(config.epsSpatialMeters, event.driftFactor, candidate.driftFactor);
    const dist = haversineMeters(event.lat, event.lon, candidate.lat, candidate.lon);

    if (dist <= eps) {
      neighbors.push(candidate);
    }
  }

  return neighbors;
}
