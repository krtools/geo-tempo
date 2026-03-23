const EARTH_RADIUS = 6_371_000; // meters
const TO_RAD = Math.PI / 180;

export function haversineMeters(
  lat1: number, lon1: number,
  lat2: number, lon2: number,
): number {
  const dLat = (lat2 - lat1) * TO_RAD;
  const dLon = (lon2 - lon1) * TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * TO_RAD) * Math.cos(lat2 * TO_RAD) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function centroid(
  points: { lat: number; lon: number }[],
): { lat: number; lon: number } {
  let lat = 0;
  let lon = 0;
  for (const p of points) {
    lat += p.lat;
    lon += p.lon;
  }
  const n = points.length;
  return { lat: lat / n, lon: lon / n };
}

export function boundingRadius(
  points: { lat: number; lon: number }[],
  center: { lat: number; lon: number },
): number {
  let max = 0;
  for (const p of points) {
    const d = haversineMeters(center.lat, center.lon, p.lat, p.lon);
    if (d > max) max = d;
  }
  return max;
}

/**
 * Ramer-Douglas-Peucker polyline simplification.
 * Uses haversine-based perpendicular distance.
 */
export function simplifyPolyline(
  points: { lat: number; lon: number }[],
  toleranceMeters: number,
): { lat: number; lon: number }[] {
  if (points.length <= 2) return [...points];

  let maxDist = 0;
  let maxIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }

  if (maxDist > toleranceMeters) {
    const left = simplifyPolyline(points.slice(0, maxIdx + 1), toleranceMeters);
    const right = simplifyPolyline(points.slice(maxIdx), toleranceMeters);
    return [...left.slice(0, -1), ...right];
  }

  return [first, last];
}

function perpendicularDistance(
  point: { lat: number; lon: number },
  lineStart: { lat: number; lon: number },
  lineEnd: { lat: number; lon: number },
): number {
  const dAB = haversineMeters(lineStart.lat, lineStart.lon, lineEnd.lat, lineEnd.lon);
  if (dAB === 0) return haversineMeters(point.lat, point.lon, lineStart.lat, lineStart.lon);

  const dAP = haversineMeters(lineStart.lat, lineStart.lon, point.lat, point.lon);
  const dBP = haversineMeters(lineEnd.lat, lineEnd.lon, point.lat, point.lon);

  // Heron's formula: area = sqrt(s(s-a)(s-b)(s-c)), height = 2*area/base
  const s = (dAB + dAP + dBP) / 2;
  const area = Math.sqrt(Math.max(0, s * (s - dAB) * (s - dAP) * (s - dBP)));
  return (2 * area) / dAB;
}
