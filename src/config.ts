/**
 * Full configuration for the geo-tempo analysis pipeline.
 *
 * Pass a `Partial<GeoTempoConfig>` to `analyze()` to override any subset
 * of these parameters; unspecified values use {@link DEFAULT_CONFIG}.
 */
export interface GeoTempoConfig {
  /** Maximum spatial distance (meters) for two events to be ST-DBSCAN neighbors. @default 200 */
  epsSpatialMeters: number;
  /** Maximum temporal distance (ms) for two events to be ST-DBSCAN neighbors. @default 1_800_000 (30 min) */
  epsTemporalMs: number;
  /** Minimum neighbor count to form a cluster core point. @default 3 */
  minPoints: number;
  /** Speed (m/s) at or below which an event is considered stationary. @default 1.4 */
  maxStationarySpeedMps: number;
  /** Number of temporal neighbors used to smooth velocity estimates. @default 3 */
  driftSmoothing: number;
  /** Minimum total dwell time (ms) for a cluster to become a dwell zone. @default 300_000 (5 min) */
  minDwellDurationMs: number;
  /** Distance (meters) within which dwell zones are merged into a recurring location. @default 300 */
  locationMergeRadiusMeters: number;
  /** Minimum distinct calendar days a location must be visited to count as recurring. @default 2 */
  minRecurrences: number;
  /** Tolerance (meters) for Ramer-Douglas-Peucker corridor simplification. @default 100 */
  corridorSimplificationMeters: number;
  /** Maximum distance (meters) between corridor waypoints to match as the same route. @default 200 */
  corridorMatchThresholdMeters: number;
  /** Z-score threshold above which a deviation is flagged as anomalous. @default 2.0 */
  anomalyZScoreThreshold: number;
  /** Maximum spatial distance (meters) for two entities to be considered co-located in an encounter. @default 150 */
  encounterSpatialMeters: number;
  /** Maximum temporal distance (ms) for events to overlap in an encounter. @default 900_000 (15 min) */
  encounterTemporalMs: number;
  /** Minimum overlap duration (ms) for a co-location to qualify as an encounter. @default 180_000 (3 min) */
  encounterMinDurationMs: number;
  /** Minimum number of encounters between a pair to form an encounter pattern. @default 2 */
  encounterMinOccurrences: number;
  /** Maximum gap (ms) between consecutive encounters in a handoff chain. @default 14_400_000 (4 h) */
  handoffMaxLagMs: number;
  /** Minimum number of links required to report a handoff chain. @default 2 */
  handoffMinLinks: number;
  /** Maximum pattern strength below which an entity is classified as a bystander. @default 0.15 */
  bystanderMaxStrength: number;
}

export const DEFAULT_CONFIG: GeoTempoConfig = {
  epsSpatialMeters: 200,
  epsTemporalMs: 30 * 60_000,
  minPoints: 3,
  maxStationarySpeedMps: 1.4,
  driftSmoothing: 3,
  minDwellDurationMs: 5 * 60_000,
  locationMergeRadiusMeters: 300,
  minRecurrences: 2,
  corridorSimplificationMeters: 100,
  corridorMatchThresholdMeters: 200,
  anomalyZScoreThreshold: 2.0,
  encounterSpatialMeters: 150,
  encounterTemporalMs: 15 * 60_000,
  encounterMinDurationMs: 3 * 60_000,
  encounterMinOccurrences: 2,
  handoffMaxLagMs: 4 * 3600_000,
  handoffMinLinks: 2,
  bystanderMaxStrength: 0.15,
};

export function mergeConfig(overrides?: Partial<GeoTempoConfig>): GeoTempoConfig {
  if (!overrides) return { ...DEFAULT_CONFIG };
  return { ...DEFAULT_CONFIG, ...overrides };
}
