# CLAUDE.md

## Project Overview

**geo-tempo** is a browser-compatible TypeScript library for drift-aware geo-temporal clustering and pattern-of-life analysis. It takes arrays of timestamped lat/lon events and extracts dwell zones, recurring locations, transit corridors, anomalies, and cross-entity encounters (co-location detection, encounter patterns, handoff chains, entity risk profiling).

The core algorithm is a drift-compensated ST-DBSCAN variant that modulates spatial epsilon based on local velocity, so stationary events cluster tightly while transit events naturally fall out as noise.

## Architecture

```
src/
├── index.ts                  # Main entry: analyze() + re-exports
├── types.ts                  # All interfaces (TrackableEvent<T>, Cluster, DwellZone, Encounter, etc.)
├── config.ts                 # GeoTempoConfig interface, DEFAULT_CONFIG, mergeConfig()
├── core/
│   ├── st-dbscan.ts          # preprocessEvents() + stDbscan() — the core clustering
│   ├── spatial-index.ts      # Grid-based spatial index for O(n×k) neighbor queries
│   └── distance.ts           # haversine wrapper, temporal distance, drift-modulated eps
├── analyzers/
│   ├── dwell-zones.ts        # Extracts stationary clusters as DwellZone[]
│   ├── recurring-locations.ts # Groups dwell zones across days into RecurringLocation[]
│   ├── transit-corridors.ts  # Identifies routes between dwell zones as TransitCorridor[]
│   ├── anomaly.ts            # Flags deviations: novel locations, unusual times/durations/routes
│   ├── encounters.ts         # Detects co-location encounters between entities
│   ├── encounter-patterns.ts # Groups repeated encounters into patterns with strength scores
│   ├── handoff-chains.ts     # Detects sequential A→B→C encounter chains
│   └── entity-profiles.ts    # Classifies entities by role (hub/connector/peripheral/bystander)
└── utils/
    ├── geo.ts                # haversineMeters, centroid, boundingRadius, simplifyPolyline
    ├── stats.ts              # mean, stddev, zScore, clamp, normalize
    └── entity.ts             # parseEntityId, groupByEntity, groupByCapture, uniqueEntityIds
```

The pipeline flows: `preprocessEvents → stDbscan → extractDwellZones → findRecurringLocations → findTransitCorridors → detectAnomalies`. When multiple entities are present, the cross-entity pipeline runs: `detectEncounters → detectEncounterPatterns → detectHandoffChains → buildEntityProfiles`. The `analyze()` function in `index.ts` runs all stages and returns `AnalysisResult<T>` with an optional `crossEntity` field.

## Key Design Decisions

- **Generic `TrackableEvent<T>`**: All types preserve the user's `data: T` payload through the entire pipeline. Never strip it.
- **Drift compensation**: Velocity is computed from temporally adjacent events with a spatial cutoff (`epsSpatialMeters * 10`) to avoid cross-contamination when events from different locations share timestamps.
- **Symmetric epsilon**: When checking if two points are neighbors, we use `Math.min(effectiveEps(a), effectiveEps(b))` so the relationship is symmetric.
- **No external dependencies**: The library is zero-dependency. All math is hand-rolled for browser compatibility.
- **ES modules only**: The package uses `"type": "module"` and targets ES2022.

## Commands

```bash
# Type-check (library only — demo uses vite aliases)
npx tsc --noEmit

# Run tests (requires vitest installed)
npm test

# Run validation suite without vitest (always works, uses tsx)
npx tsx tests/validate.ts

# Build
npm run build

# Demo dev server
cd demo && npx vite
```

## Testing Strategy

Tests are in `tests/` and use vitest. There's also `tests/validate.ts` which is a standalone validation script runnable with `npx tsx` that doesn't require vitest — use this for quick smoke testing.

Test helpers in `tests/helpers.ts` provide:
- `makeDwell()` — stationary cluster generator
- `makeTransit()` — moving segment generator
- `makeDailyRoutine()` — full home→work→home day with commutes
- `makeEncounterScenario()` — 3-entity scenario with repeated meetings and handoff chains

When writing new tests, use these helpers. The synthetic data places events around Denver (39.75, -105.0) with ~2km separations between locations.

## Code Style

- TypeScript strict mode
- No semicolon-less style — semicolons everywhere
- Comments where they add context, not on every line. No decorative horizontal rules.
- Prefer `for...of` loops over `.forEach()` in hot paths (perf matters for 100K events)
- Generic type parameter `T` threads through all types — maintain it in any new code

## Common Pitfalls

- **Velocity computation**: Events are sorted by time, but events from different spatial clusters can interleave. The `spatialCutoff` in `preprocessEvents()` prevents distant events from poisoning each other's velocity. Don't remove it.
- **Drift factor floor**: Set to 0.05, not 0 — a zero drift factor means zero effective epsilon which means nothing can ever be a neighbor. Always leave a small floor.
- **Haversine precision**: Good enough for meter-scale clustering. Don't replace with Vincenty unless someone is clustering near the poles.
- **Cluster IDs**: These are sequential integers assigned during a single `analyze()` call. They are NOT stable across calls with different parameters.
- **Encounter symmetry**: Entity pairs in encounters and patterns are sorted alphabetically for stable keying.
- **Handoff chain depth**: Capped at 6 links to prevent combinatorial explosion. DFS prunes cycles (no entity repeats in a chain).

## Demo

The demo in `demo/` is a standalone Vite app ("Operation Crossroads") that imports from `../src/index.ts` via an alias. It generates 30 days of synthetic data with 15 entities (~12K events) simulating a crime network discovery scenario, and visualizes results on a Leaflet map with CARTO dark tiles.

Key demo files:
- `demo/index.html` — full UI with 380px sidebar: config panel, stats, network graph, entity detail, timeline, findings
- `demo/demo.ts` — 15-entity data generation + force-directed network graph + encounter/chain map layers + 8-stage reveal
- `demo/vite.config.ts` — resolves `geo-tempo` alias to `../src/index.ts`

Entity tiers in the demo:
- **Command** (hub): vega, santos — colored red
- **Distribution** (connector): malik, chen, dex — colored orange
- **Transport** (peripheral): reyes, jay, nina, van-white — colored amber
- **Bystanders**: commuter-a, commuter-b, delivery-co, dog-walker, jogger, cafe-regular — colored gray

Colors are assigned dynamically from `entityProfiles[].role`, not hardcoded.

## Adding New Analysis Stages

1. Create a new file in `src/analyzers/`
2. Accept the relevant upstream outputs (clusters, dwell zones, etc.) + config
3. Return a typed result array
4. Add the new type to `types.ts`
5. Wire it into `analyze()` in `index.ts` and into `AnalysisResult<T>`
6. Add tests in `tests/` using the helpers
7. Add a rendering layer in the demo if it's visual

## Performance Notes

The spatial index uses a grid cell size derived from `epsSpatialMeters`. For the default 200m, cells are roughly 200m × 200m in lat/lon degrees at the median latitude of the dataset. Neighbor queries check 9 cells (3×3 grid around the target).

For 100K events this is fast. For 500K+ you'd want to consider:
- Web Worker offloading (the algo is CPU-bound, no DOM access needed)
- Chunked processing with progress callbacks
- A more sophisticated spatial index (R-tree) — but the grid is surprisingly competitive for uniform-density data
