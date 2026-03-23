# geo-tempo

Drift-aware geo-temporal clustering and pattern-of-life analysis for the browser.

Takes a noisy stream of timestamped lat/lon events and extracts structured intelligence: where someone dwells, which locations recur, how they travel between them, and what deviates from the norm.

## Install

```bash
npm install geo-tempo
```

## Quick Start

```typescript
import { analyze, type TrackableEvent } from 'geo-tempo';

interface GpsReading {
  deviceId: string;
  accuracy: number;
}

const events: TrackableEvent<GpsReading>[] = [
  { time: 1705300000000, lat: 39.7505, lon: -105.0005, data: { deviceId: 'phone', accuracy: 10 } },
  { time: 1705300060000, lat: 39.7506, lon: -105.0004, data: { deviceId: 'phone', accuracy: 12 } },
  // ... hundreds or thousands more
];

const result = analyze(events, {
  epsSpatialMeters: 200,
  epsTemporalMs: 30 * 60_000,
});

console.log(result.dwellZones);        // where the subject stops
console.log(result.recurringLocations); // places visited repeatedly
console.log(result.transitCorridors);   // common routes between places
console.log(result.anomalies);          // deviations from established patterns
```

Your `data` field is preserved through the entire pipeline — every cluster, dwell zone, and anomaly carries references back to the original events with your domain-specific payload intact.

## How It Works

### 1. Drift-Aware ST-DBSCAN

Standard ST-DBSCAN uses two epsilon thresholds (spatial and temporal) to cluster points. geo-tempo extends this with velocity-based drift compensation:

- For each event, local velocity is computed from temporally adjacent points
- A **drift factor** (0 to 1) modulates the effective spatial epsilon
- Stationary points get the full spatial radius → cluster easily into dwell zones
- Fast-moving points get a compressed radius → fall out of clusters as transit noise

This means you don't need to pre-filter your data. Raw GPS streams with interleaved stationary and moving segments just work.

### 2. Analysis Pipeline

Each layer builds on the previous:

**Dwell Zones** — Low-velocity clusters that exceed a minimum duration. Outputs centroid, radius, time range, total dwell time, and visit count.

**Recurring Locations** — Dwell zones at the same place across different calendar days, merged by proximity. Outputs a canonical location, visit frequency, regularity score, and time-of-day distribution.

**Transit Corridors** — Ordered sequences of points between dwell zones, simplified via Ramer-Douglas-Peucker, then clustered by polyline similarity. Outputs representative routes, frequency, average duration, and origin/destination zones.

**Anomaly Detection** — Scores events against established baselines using z-scores. Detects five anomaly types: noise points, novel locations, unusual dwell durations, unusual visit times, and unusual route durations.

### 3. Performance

For the target range of 1K–100K events:
- **Grid-based spatial index** bins points into cells sized to the spatial epsilon, reducing neighbor queries from O(n²) to O(n × k)
- **Time-sorted input** enables binary-style temporal filtering
- A 10-day routine with ~500 events analyzes in <50ms in-browser

## Configuration

All parameters have sensible defaults. Override what you need:

```typescript
import { analyze, DEFAULT_CONFIG } from 'geo-tempo';

const result = analyze(events, {
  // ST-DBSCAN core
  epsSpatialMeters: 200,       // spatial neighborhood radius
  epsTemporalMs: 30 * 60_000,  // temporal neighborhood window
  minPoints: 3,                 // minimum neighbors to form a cluster

  // Drift compensation
  maxStationarySpeedMps: 1.4,   // above this = "in transit" (~walking speed)
  driftSmoothing: 3,            // velocity smoothing window

  // Dwell zones
  minDwellDurationMs: 5 * 60_000,  // minimum time to count as a dwell

  // Recurring locations
  locationMergeRadiusMeters: 300,  // merge dwell zones within this
  minRecurrences: 2,               // minimum visits to be "recurring"

  // Transit corridors
  corridorSimplificationMeters: 100, // polyline simplification tolerance
  corridorMatchThresholdMeters: 200, // route similarity threshold

  // Anomaly detection
  anomalyZScoreThreshold: 2.0,  // z-score cutoff for flagging anomalies
});
```

## API Reference

### `analyze<T>(events, config?)`

Main entry point. Returns `AnalysisResult<T>`:

```typescript
interface AnalysisResult<T> {
  clusters: Cluster<T>[];
  noise: IndexedEvent<T>[];
  dwellZones: DwellZone<T>[];
  recurringLocations: RecurringLocation<T>[];
  transitCorridors: TransitCorridor<T>[];
  anomalies: Anomaly<T>[];
}
```

### `TrackableEvent<T>`

Your input type. The generic `data` field carries through the entire pipeline:

```typescript
interface TrackableEvent<T = unknown> {
  time: number;  // unix millis
  lat: number;
  lon: number;
  data: T;
}
```

### Individual pipeline stages

Each stage is also exported for standalone use:

```typescript
import {
  preprocessEvents,
  stDbscan,
  extractDwellZones,
  findRecurringLocations,
  findTransitCorridors,
  detectAnomalies,
} from 'geo-tempo';
```

### Utilities

```typescript
import {
  haversineMeters,
  centroid,
  boundingRadius,
  simplifyPolyline,
} from 'geo-tempo';
```

## Demo

The `demo/` directory contains a standalone visualization that generates 21 days of synthetic pattern-of-life data and renders the full analysis pipeline on a dark-themed Leaflet map with staged reveal, interactive layer controls, a timeline visualization, and a clickable findings panel.

```bash
cd demo && npx vite
```

## Testing

```bash
npm test              # vitest run
npm run test:watch    # vitest (watch mode)
npm run test:coverage # with v8 coverage
```

Tests cover geo utilities, stats, the spatial index, ST-DBSCAN core, each analyzer, and full-pipeline integration including generic data preservation and performance bounds.

## License

MIT
