/**
 * A single timestamped geospatial event carrying an arbitrary data payload.
 *
 * This is the primary input type for the library. The generic parameter `T`
 * flows through the entire pipeline so your original data is preserved on
 * every cluster, dwell zone, encounter, etc.
 *
 * @typeParam T - User-defined payload attached to each event.
 */
export interface TrackableEvent<T = unknown> {
  /** Unix timestamp in milliseconds. */
  time: number;
  /** Latitude in decimal degrees (WGS 84). */
  lat: number;
  /** Longitude in decimal degrees (WGS 84). */
  lon: number;
  /** Arbitrary user payload preserved through the entire analysis pipeline. */
  data: T;
  /** Entity identifier using optional prefix convention (e.g. `'device:phone1'`, `'person:alice'`). */
  id?: string;
  /** Collection or session grouping key (e.g. `'flight-2026-03-15-am'`). */
  captureId?: string;
}

/**
 * Internal enriched representation of an event with computed motion fields.
 *
 * Created by `preprocessEvents()` — each event gains an index, an estimated
 * velocity, and a drift factor that modulates the spatial clustering epsilon.
 *
 * @typeParam T - User-defined payload, inherited from the source {@link TrackableEvent}.
 */
export interface IndexedEvent<T = unknown> extends TrackableEvent<T> {
  /** Position in the time-sorted event array. */
  idx: number;
  /** Estimated speed in meters per second, computed from temporally adjacent events. */
  velocity: number;
  /** Stationarity factor in `[0, 1]` — lower values indicate faster movement and widen the effective spatial epsilon. */
  driftFactor: number;
}

/**
 * A spatio-temporal cluster of events produced by the ST-DBSCAN algorithm.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface Cluster<T = unknown> {
  /** Sequential cluster identifier (not stable across separate `analyze()` calls). */
  id: number;
  /** Events assigned to this cluster. */
  events: IndexedEvent<T>[];
  /** Geographic centroid of the cluster. */
  centroid: { lat: number; lon: number };
  /** Earliest and latest event timestamps in the cluster. */
  timeRange: { start: number; end: number };
  /** Mean velocity (m/s) of events in this cluster. */
  avgVelocity: number;
}

/**
 * A stationary cluster where an entity remained for a meaningful duration.
 *
 * Extracted from low-velocity {@link Cluster}s that exceed the configured
 * minimum dwell duration.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface DwellZone<T = unknown> {
  /** Sequential dwell zone identifier. */
  id: number;
  /** Geographic centroid of the dwell zone. */
  centroid: { lat: number; lon: number };
  /** Bounding radius in meters from the centroid to the farthest event. */
  radiusMeters: number;
  /** Earliest and latest event timestamps in the zone. */
  timeRange: { start: number; end: number };
  /** Total time spent in the zone in milliseconds. */
  totalDwellMs: number;
  /** Number of distinct visits to this zone. */
  visitCount: number;
  /** Events belonging to this dwell zone. */
  events: IndexedEvent<T>[];
  /** The underlying cluster this zone was extracted from. */
  cluster: Cluster<T>;
}

/**
 * A location visited on multiple distinct calendar days.
 *
 * Formed by spatially merging nearby {@link DwellZone}s across days using
 * single-link clustering within `locationMergeRadiusMeters`.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface RecurringLocation<T = unknown> {
  /** Sequential recurring location identifier. */
  id: number;
  /** Canonical geographic centroid across all merged dwell zones. */
  canonicalCentroid: { lat: number; lon: number };
  /** Bounding radius in meters across all events. */
  radiusMeters: number;
  /** Total number of visits across all days. */
  frequency: number;
  /** Number of distinct calendar days this location was visited. */
  uniqueDays: number;
  /** Regularity score in `[0, 1]` — higher means more periodic/predictable visit spacing. */
  regularityScore: number;
  /** Normalized 24-bucket histogram of visit times by hour of day (sums to 1). */
  timeOfDayDistribution: number[];
  /** The individual dwell zones that were merged into this recurring location. */
  dwellZones: DwellZone<T>[];
}

/**
 * A frequently traveled route between dwell zones.
 *
 * Identified from transit (non-stationary) events that repeatedly connect
 * pairs of {@link DwellZone}s.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface TransitCorridor<T = unknown> {
  /** Sequential corridor identifier. */
  id: number;
  /** Simplified waypoints along the corridor. */
  waypoints: { lat: number; lon: number; time: number }[];
  /** Number of trips observed along this corridor. */
  frequency: number;
  /** Average trip duration in milliseconds. */
  avgDurationMs: number;
  /** Origin dwell zone, or `null` if the corridor starts from noise. */
  fromZone: DwellZone<T> | null;
  /** Destination dwell zone, or `null` if the corridor ends in noise. */
  toZone: DwellZone<T> | null;
  /** Transit events that form this corridor. */
  events: IndexedEvent<T>[];
}

/**
 * Classification of detected anomalies.
 *
 * - `novel_location` — visit to a location far from any known zone
 * - `unusual_time` — visit at an atypical time of day for the location
 * - `unusual_duration` — stay significantly shorter or longer than typical
 * - `unusual_route` — transit that deviates from established corridors
 * - `noise_point` — isolated point that didn't cluster with anything
 */
export type AnomalyType =
  | 'novel_location'
  | 'unusual_time'
  | 'unusual_duration'
  | 'unusual_route'
  | 'noise_point';

/**
 * A detected deviation from established behavioral patterns.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface Anomaly<T = unknown> {
  /** The kind of anomaly detected. */
  type: AnomalyType;
  /** Statistical z-score measuring how far this deviates from the norm. */
  zScore: number;
  /** Human-readable description of the anomaly. */
  description: string;
  /** Events involved in this anomaly. */
  events: IndexedEvent<T>[];
  /** Related dwell zone, if the anomaly is about a known location. */
  relatedZone?: DwellZone<T>;
  /** Related transit corridor, if the anomaly is about a known route. */
  relatedCorridor?: TransitCorridor<T>;
}

/**
 * Per-entity analysis breakdown.
 *
 * When the input contains events from multiple entities (via the `id` field),
 * each entity gets its own independent {@link AnalysisResult} stored here.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface EntitySummary<T = unknown> {
  /** The entity identifier (matches `TrackableEvent.id`). */
  id: string;
  /** Total number of events for this entity. */
  eventCount: number;
  /** Earliest and latest event timestamps for this entity. */
  timeRange: { start: number; end: number };
  /** Full analysis result computed from this entity's events alone. */
  result: AnalysisResult<T>;
}

/**
 * Per-capture (collection session) analysis breakdown.
 *
 * When events carry `captureId` fields, each capture gets its own
 * independent {@link AnalysisResult} stored here.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface CaptureSummary<T = unknown> {
  /** The capture identifier (matches `TrackableEvent.captureId`). */
  captureId: string;
  /** Entity IDs that appear in this capture. */
  entityIds: string[];
  /** Total number of events in this capture. */
  eventCount: number;
  /** Earliest and latest event timestamps in this capture. */
  timeRange: { start: number; end: number };
  /** Full analysis result computed from this capture's events alone. */
  result: AnalysisResult<T>;
}

/**
 * A detected co-location encounter between two or more entities.
 *
 * An encounter is formed when events from different entities fall within
 * `encounterSpatialMeters` and `encounterTemporalMs` of each other for
 * at least `encounterMinDurationMs`.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface Encounter<T = unknown> {
  /** Sequential encounter identifier. */
  id: number;
  /** Participating entity IDs, sorted alphabetically for stable keying. */
  entityIds: string[];
  /** Geographic centroid of the encounter. */
  centroid: { lat: number; lon: number };
  /** Time span of the encounter. */
  timeRange: { start: number; end: number };
  /** Duration of the encounter in milliseconds. */
  durationMs: number;
  /** Average pairwise distance in meters between co-located events during the encounter. */
  proximityMeters: number;
  /** All events from all entities that participated in this encounter. */
  events: IndexedEvent<T>[];
  /** Nearest matching dwell zone, if one exists within `encounterSpatialMeters`. */
  location?: DwellZone<T>;
}

/**
 * A recurring encounter pattern between the same pair of entities.
 *
 * Formed by spatially grouping repeated {@link Encounter}s for an entity pair
 * and computing frequency, regularity, and a composite strength score.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface EncounterPattern<T = unknown> {
  /** Sequential pattern identifier. */
  id: number;
  /** The two entity IDs that form this pattern, sorted alphabetically. */
  entityIds: string[];
  /** Canonical geographic centroid across all encounters in this pattern. */
  canonicalCentroid: { lat: number; lon: number };
  /** Individual encounters that make up this pattern. */
  encounters: Encounter<T>[];
  /** Total number of encounters in this pattern. */
  frequency: number;
  /** Number of distinct calendar days on which encounters occurred. */
  uniqueDays: number;
  /** Regularity score in `[0, 1]` — higher means more periodic meeting cadence. */
  regularityScore: number;
  /** Average encounter duration in milliseconds. */
  avgDurationMs: number;
  /** Normalized 24-bucket histogram of encounter times by hour of day. */
  timeOfDayDistribution: number[];
  /** Composite strength score in `[0, 1]` combining frequency, regularity, and duration. */
  strength: number;
}

/**
 * A single link in a {@link HandoffChain}: one encounter that connects
 * a "from" entity to a "to" entity.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface HandoffLink<T = unknown> {
  /** The encounter at this link in the chain. */
  encounter: Encounter<T>;
  /** The entity that was already in the chain before this link. */
  fromEntity: string;
  /** The new entity introduced at this link. */
  toEntity: string;
  /** Time gap in milliseconds between the end of the previous link's encounter and the start of this one. Zero for the first link. */
  lagMs: number;
}

/**
 * A sequential chain of encounters forming an A → B → C handoff pattern.
 *
 * Detected by DFS traversal: if entity B participates in an encounter with A,
 * then later participates in an encounter with a new entity C (within
 * `handoffMaxLagMs`), a chain is formed. Chains are capped at 6 links and
 * deduplicated so sub-chains of longer chains are removed.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface HandoffChain<T = unknown> {
  /** Sequential chain identifier. */
  id: number;
  /** Ordered links in the chain. */
  links: HandoffLink<T>[];
  /** Ordered entity IDs along the chain (e.g. `['santos', 'malik', 'jay']`). */
  entitySequence: string[];
  /** Total elapsed time from the start of the first encounter to the end of the last. */
  totalDurationMs: number;
  /** Calendar date (YYYY-MM-DD) of the chain's first encounter. */
  chainDate: string;
}

/**
 * Behavioral role assigned to an entity based on its position in the encounter network.
 *
 * - `hub` — high connectivity (3+ unique partners) and appears in handoff chains
 * - `connector` — bridges otherwise disconnected entity groups
 * - `peripheral` — meaningful encounters but not structurally central
 * - `bystander` — all encounter patterns below strength threshold and no chain appearances
 */
export type EntityRole = 'hub' | 'connector' | 'peripheral' | 'bystander';

/**
 * Behavioral profile and risk assessment for a single entity.
 *
 * Computed from the entity's encounter count, pattern strengths, chain
 * appearances, and network position. The `role` classifies the entity's
 * structural importance and `riskScore` provides a normalized composite metric.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface EntityRiskProfile<T = unknown> {
  /** The entity identifier. */
  entityId: string;
  /** Structural role in the encounter network. */
  role: EntityRole;
  /** Normalized risk score in `[0, 1]` — higher indicates more significant network participation. */
  riskScore: number;
  /** Total number of encounters this entity participated in. */
  encounterCount: number;
  /** Number of distinct entities this entity has encountered. */
  uniquePartners: number;
  /** Number of recurring encounter patterns involving this entity. */
  patternCount: number;
  /** Number of handoff chains this entity appears in. */
  chainAppearances: number;
  /** Human-readable explanations of what contributes to this entity's risk score. */
  factors: string[];
}

/**
 * Container for all cross-entity analysis results.
 *
 * Populated on {@link AnalysisResult.crossEntity} when the input events
 * contain two or more distinct entity IDs.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface CrossEntityResult<T = unknown> {
  /** All detected co-location encounters, sorted by time. */
  encounters: Encounter<T>[];
  /** Recurring encounter patterns between entity pairs, sorted by strength descending. */
  encounterPatterns: EncounterPattern<T>[];
  /** Sequential handoff chains (A → B → C), sorted by date then length. */
  handoffChains: HandoffChain<T>[];
  /** Behavioral profile for every entity, sorted by risk score descending. */
  entityProfiles: EntityRiskProfile<T>[];
}

/**
 * Complete result of the `analyze()` pipeline.
 *
 * Contains single-entity analysis (clusters, dwell zones, recurring locations,
 * corridors, anomalies) and optionally per-entity breakdowns, per-capture
 * breakdowns, and cross-entity encounter analysis.
 *
 * @typeParam T - User-defined payload from the source events.
 */
export interface AnalysisResult<T = unknown> {
  /** All spatio-temporal clusters found by ST-DBSCAN. */
  clusters: Cluster<T>[];
  /** Events that were classified as noise (not assigned to any cluster). */
  noise: IndexedEvent<T>[];
  /** Stationary dwell zones extracted from low-velocity clusters. */
  dwellZones: DwellZone<T>[];
  /** Locations visited on multiple distinct calendar days. */
  recurringLocations: RecurringLocation<T>[];
  /** Frequently traveled routes between dwell zones. */
  transitCorridors: TransitCorridor<T>[];
  /** Detected deviations from established behavioral patterns. */
  anomalies: Anomaly<T>[];
  /** Per-entity analysis breakdowns. Present when input contains multiple entity IDs. */
  entities?: EntitySummary<T>[];
  /** Per-capture analysis breakdowns. Present when input events carry `captureId`. */
  captures?: CaptureSummary<T>[];
  /** Cross-entity encounter analysis. Present when input contains multiple entity IDs. */
  crossEntity?: CrossEntityResult<T>;
}
