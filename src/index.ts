import type { TrackableEvent, AnalysisResult, EntitySummary, CaptureSummary } from './types.js';
import type { GeoTempoConfig } from './config.js';
import { mergeConfig, DEFAULT_CONFIG } from './config.js';
import { preprocessEvents, stDbscan } from './core/st-dbscan.js';
import { extractDwellZones } from './analyzers/dwell-zones.js';
import { findRecurringLocations } from './analyzers/recurring-locations.js';
import { findTransitCorridors } from './analyzers/transit-corridors.js';
import { detectAnomalies } from './analyzers/anomaly.js';
import { detectEncounters } from './analyzers/encounters.js';
import { detectEncounterPatterns } from './analyzers/encounter-patterns.js';
import { detectHandoffChains } from './analyzers/handoff-chains.js';
import { buildEntityProfiles } from './analyzers/entity-profiles.js';
import { groupByEntity, groupByCapture, uniqueEntityIds, uniqueCaptureIds } from './utils/entity.js';

/** Run the core analysis pipeline on a set of events. */
function runPipeline<T>(
  events: TrackableEvent<T>[],
  cfg: GeoTempoConfig,
): AnalysisResult<T> {
  const indexed = preprocessEvents(events, cfg);
  const { clusters, noise } = stDbscan(indexed, cfg);
  const dwellZones = extractDwellZones(clusters, cfg);
  const recurringLocations = findRecurringLocations(dwellZones, cfg);
  const transitCorridors = findTransitCorridors(indexed, dwellZones, noise, cfg);
  const anomalies = detectAnomalies(noise, dwellZones, recurringLocations, transitCorridors, cfg);

  return {
    clusters,
    noise,
    dwellZones,
    recurringLocations,
    transitCorridors,
    anomalies,
  };
}

/**
 * Main entry point. Runs full analysis pipeline and optionally
 * includes per-entity and per-capture breakdowns when events
 * carry `id` or `captureId` fields.
 */
export function analyze<T>(
  events: TrackableEvent<T>[],
  config?: Partial<GeoTempoConfig>,
): AnalysisResult<T> {
  const cfg = mergeConfig(config);
  const result = runPipeline(events, cfg);

  // Per-entity breakdown (only if multiple entities present)
  const entityIds = uniqueEntityIds(events);
  if (entityIds.length > 1) {
    const entityMap = groupByEntity(events);
    const entities: EntitySummary<T>[] = [];
    for (const [id, entityEvents] of entityMap) {
      if (id === '_ungrouped') continue;
      const times = entityEvents.map(e => e.time);
      entities.push({
        id,
        eventCount: entityEvents.length,
        timeRange: { start: Math.min(...times), end: Math.max(...times) },
        result: runPipeline(entityEvents, cfg),
      });
    }
    result.entities = entities;

    // Cross-entity analysis
    const indexed = preprocessEvents(events, cfg);
    const encounters = detectEncounters(indexed, result.dwellZones, cfg);
    const encounterPatterns = detectEncounterPatterns(encounters, cfg);
    const handoffChains = detectHandoffChains(encounters, cfg);
    const entityProfiles = buildEntityProfiles(encounters, encounterPatterns, handoffChains, entityIds, cfg);
    result.crossEntity = { encounters, encounterPatterns, handoffChains, entityProfiles };
  }

  // Per-capture breakdown (only if captures are present)
  const captureIds = uniqueCaptureIds(events);
  if (captureIds.length > 0) {
    const captureMap = groupByCapture(events);
    const captures: CaptureSummary<T>[] = [];
    for (const [captureId, captureEvents] of captureMap) {
      if (captureId === '_ungrouped') continue;
      const times = captureEvents.map(e => e.time);
      captures.push({
        captureId,
        entityIds: uniqueEntityIds(captureEvents),
        eventCount: captureEvents.length,
        timeRange: { start: Math.min(...times), end: Math.max(...times) },
        result: runPipeline(captureEvents, cfg),
      });
    }
    result.captures = captures;
  }

  return result;
}

/**
 * Analyze events grouped by entity. Returns a map of entity ID → AnalysisResult.
 * Useful when you want per-entity results without the combined global analysis.
 */
export function analyzeByEntity<T>(
  events: TrackableEvent<T>[],
  config?: Partial<GeoTempoConfig>,
): Map<string, AnalysisResult<T>> {
  const cfg = mergeConfig(config);
  const entityMap = groupByEntity(events);
  const results = new Map<string, AnalysisResult<T>>();
  for (const [id, entityEvents] of entityMap) {
    results.set(id, runPipeline(entityEvents, cfg));
  }
  return results;
}

/**
 * Analyze events grouped by capture. Returns a map of capture ID → AnalysisResult.
 * Useful for comparing sessions/flights/collections independently.
 */
export function analyzeByCapture<T>(
  events: TrackableEvent<T>[],
  config?: Partial<GeoTempoConfig>,
): Map<string, AnalysisResult<T>> {
  const cfg = mergeConfig(config);
  const captureMap = groupByCapture(events);
  const results = new Map<string, AnalysisResult<T>>();
  for (const [id, captureEvents] of captureMap) {
    results.set(id, runPipeline(captureEvents, cfg));
  }
  return results;
}

// Re-export everything
export type { TrackableEvent, IndexedEvent, Cluster, DwellZone, RecurringLocation, TransitCorridor, Anomaly, AnomalyType, AnalysisResult, EntitySummary, CaptureSummary, Encounter, EncounterPattern, HandoffLink, HandoffChain, EntityRole, EntityRiskProfile, CrossEntityResult } from './types.js';
export type { GeoTempoConfig } from './config.js';
export type { ParsedEntityId } from './utils/entity.js';
export { DEFAULT_CONFIG, mergeConfig } from './config.js';
export { preprocessEvents, stDbscan } from './core/st-dbscan.js';
export { extractDwellZones } from './analyzers/dwell-zones.js';
export { findRecurringLocations } from './analyzers/recurring-locations.js';
export { findTransitCorridors } from './analyzers/transit-corridors.js';
export { detectAnomalies } from './analyzers/anomaly.js';
export { detectEncounters } from './analyzers/encounters.js';
export { detectEncounterPatterns } from './analyzers/encounter-patterns.js';
export { detectHandoffChains } from './analyzers/handoff-chains.js';
export { buildEntityProfiles } from './analyzers/entity-profiles.js';
export { haversineMeters, centroid, boundingRadius, simplifyPolyline } from './utils/geo.js';
export { parseEntityId, groupByEntity, groupByCapture, uniqueEntityIds, uniqueCaptureIds } from './utils/entity.js';
