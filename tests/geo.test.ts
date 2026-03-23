import { describe, it, expect } from 'vitest';
import { haversineMeters, centroid, boundingRadius, simplifyPolyline } from '../src/utils/geo.js';

describe('haversineMeters', () => {
  it('returns 0 for identical points', () => {
    expect(haversineMeters(39.75, -105.0, 39.75, -105.0)).toBe(0);
  });

  it('computes correct distance for known pair', () => {
    // Denver (39.7392, -104.9903) to Boulder (40.0150, -105.2705)
    const dist = haversineMeters(39.7392, -104.9903, 40.0150, -105.2705);
    // Approximately 38.9 km
    expect(dist).toBeGreaterThan(38_000);
    expect(dist).toBeLessThan(40_000);
  });

  it('is symmetric', () => {
    const ab = haversineMeters(39.75, -105.0, 40.0, -105.5);
    const ba = haversineMeters(40.0, -105.5, 39.75, -105.0);
    expect(Math.abs(ab - ba)).toBeLessThan(0.001);
  });

  it('handles small distances (meters scale)', () => {
    // ~111m per 0.001 degree latitude
    const dist = haversineMeters(39.75, -105.0, 39.751, -105.0);
    expect(dist).toBeGreaterThan(100);
    expect(dist).toBeLessThan(120);
  });
});

describe('centroid', () => {
  it('returns the single point for a single-element array', () => {
    const c = centroid([{ lat: 39.75, lon: -105.0 }]);
    expect(c.lat).toBe(39.75);
    expect(c.lon).toBe(-105.0);
  });

  it('computes the midpoint for two points', () => {
    const c = centroid([
      { lat: 39.0, lon: -105.0 },
      { lat: 40.0, lon: -106.0 },
    ]);
    expect(c.lat).toBeCloseTo(39.5, 5);
    expect(c.lon).toBeCloseTo(-105.5, 5);
  });
});

describe('boundingRadius', () => {
  it('returns 0 when all points are the center', () => {
    const center = { lat: 39.75, lon: -105.0 };
    const r = boundingRadius([center, center, center], center);
    expect(r).toBe(0);
  });

  it('returns max distance from center', () => {
    const center = { lat: 39.75, lon: -105.0 };
    const points = [
      { lat: 39.751, lon: -105.0 },  // ~111m
      { lat: 39.752, lon: -105.0 },  // ~222m
    ];
    const r = boundingRadius(points, center);
    expect(r).toBeGreaterThan(200);
    expect(r).toBeLessThan(250);
  });
});

describe('simplifyPolyline', () => {
  it('returns identity for 2 or fewer points', () => {
    const points = [
      { lat: 39.75, lon: -105.0 },
      { lat: 39.76, lon: -105.1 },
    ];
    expect(simplifyPolyline(points, 100)).toHaveLength(2);
  });

  it('removes colinear points', () => {
    // 3 points in a straight line
    const points = [
      { lat: 39.75, lon: -105.0 },
      { lat: 39.755, lon: -105.0 },
      { lat: 39.76, lon: -105.0 },
    ];
    const simplified = simplifyPolyline(points, 10);
    expect(simplified).toHaveLength(2);
  });

  it('keeps vertices on a zigzag', () => {
    const points = [
      { lat: 39.75, lon: -105.0 },
      { lat: 39.755, lon: -104.99 },  // off to the side
      { lat: 39.76, lon: -105.0 },
    ];
    // With a very tight tolerance, all points should be kept
    const simplified = simplifyPolyline(points, 1);
    expect(simplified).toHaveLength(3);
  });
});
