import { haversineMeters } from '../utils/geo.js';

export function spatialDistance(
  lat1: number, lon1: number,
  lat2: number, lon2: number,
): number {
  return haversineMeters(lat1, lon1, lat2, lon2);
}

export function temporalDistance(t1: number, t2: number): number {
  return Math.abs(t1 - t2);
}

export function effectiveEps(baseEps: number, driftFactor: number): number {
  return baseEps * Math.max(driftFactor, 0.05);
}

/** Symmetric epsilon: use the smaller of both points' effective radii */
export function symmetricEps(baseEps: number, driftA: number, driftB: number): number {
  return Math.min(effectiveEps(baseEps, driftA), effectiveEps(baseEps, driftB));
}
