import type { Encounter, EncounterPattern, HandoffChain, EntityRiskProfile, EntityRole } from '../types.js';
import type { GeoTempoConfig } from '../config.js';
import { clamp } from '../utils/stats.js';

/**
 * Build behavioral profiles and risk scores for each entity
 * based on their encounter patterns, chain appearances, and network position.
 */
export function buildEntityProfiles<T>(
  encounters: Encounter<T>[],
  patterns: EncounterPattern<T>[],
  chains: HandoffChain<T>[],
  entityIds: string[],
  config: GeoTempoConfig,
): EntityRiskProfile<T>[] {
  const profiles: EntityRiskProfile<T>[] = [];

  for (const entityId of entityIds) {
    // Count encounters involving this entity
    const entityEncounters = encounters.filter(e => e.entityIds.includes(entityId));
    const encounterCount = entityEncounters.length;

    // Unique partners
    const partners = new Set<string>();
    for (const enc of entityEncounters) {
      for (const id of enc.entityIds) {
        if (id !== entityId) partners.add(id);
      }
    }
    const uniquePartners = partners.size;

    // Patterns involving this entity
    const entityPatterns = patterns.filter(p => p.entityIds.includes(entityId));
    const patternCount = entityPatterns.length;

    // Chain appearances
    const entityChains = chains.filter(c => c.entitySequence.includes(entityId));
    const chainAppearances = entityChains.length;

    // Max pattern strength involving this entity
    const maxStrength = entityPatterns.length > 0
      ? Math.max(...entityPatterns.map(p => p.strength))
      : 0;

    // Determine role
    const role = classifyRole(
      uniquePartners, entityPatterns, entityChains, maxStrength, config,
      entityId, encounters, patterns,
    );

    // Compute risk score
    const factors: string[] = [];
    let riskScore = 0;

    if (uniquePartners >= 3) {
      riskScore += 0.25;
      factors.push(`Connected to ${uniquePartners} entities`);
    } else if (uniquePartners >= 2) {
      riskScore += 0.15;
    }

    if (patternCount >= 2) {
      riskScore += 0.2;
      factors.push(`${patternCount} recurring encounter patterns`);
    } else if (patternCount >= 1) {
      riskScore += 0.1;
    }

    if (chainAppearances >= 2) {
      riskScore += 0.25;
      factors.push(`Appears in ${chainAppearances} handoff chains`);
    } else if (chainAppearances >= 1) {
      riskScore += 0.15;
      factors.push('Appears in handoff chain');
    }

    if (maxStrength > 0.5) {
      riskScore += 0.15;
      factors.push(`High-strength pattern (${(maxStrength * 100).toFixed(0)}%)`);
    }

    if (encounterCount >= 10) {
      riskScore += 0.15;
      factors.push(`${encounterCount} total encounters`);
    } else if (encounterCount >= 5) {
      riskScore += 0.1;
    }

    if (role === 'hub') {
      factors.push('Network hub — high connectivity');
    } else if (role === 'connector') {
      factors.push('Connector — bridges entity groups');
    } else if (role === 'bystander') {
      factors.push('Low-significance interactions only');
    }

    riskScore = clamp(riskScore, 0, 1);

    profiles.push({
      entityId,
      role,
      riskScore,
      encounterCount,
      uniquePartners,
      patternCount,
      chainAppearances,
      factors,
    });
  }

  return profiles.sort((a, b) => b.riskScore - a.riskScore);
}

function classifyRole<T>(
  uniquePartners: number,
  entityPatterns: EncounterPattern<T>[],
  entityChains: HandoffChain<T>[],
  maxStrength: number,
  config: GeoTempoConfig,
  entityId: string,
  encounters: Encounter<T>[],
  patterns: EncounterPattern<T>[],
): EntityRole {
  // Bystander: all patterns below threshold AND no chain appearances
  if (maxStrength <= config.bystanderMaxStrength && entityChains.length === 0) {
    // Also bystander if no patterns at all and few encounters
    if (entityPatterns.length === 0) return 'bystander';
    return 'bystander';
  }

  // Hub: many unique partners AND appears in chains
  if (uniquePartners >= 3 && entityChains.length > 0) {
    return 'hub';
  }

  // Connector: bridges otherwise disconnected entity groups
  if (isConnector(entityId, encounters, patterns)) {
    return 'connector';
  }

  // Peripheral: meaningful encounters but not central
  return 'peripheral';
}

/**
 * Check if an entity bridges otherwise disconnected groups.
 * An entity is a connector if removing it would disconnect the encounter graph.
 */
function isConnector<T>(
  entityId: string,
  encounters: Encounter<T>[],
  patterns: EncounterPattern<T>[],
): boolean {
  // Build adjacency from patterns (stronger signal than raw encounters)
  const adj = new Map<string, Set<string>>();
  for (const p of patterns) {
    for (const id of p.entityIds) {
      if (!adj.has(id)) adj.set(id, new Set());
    }
    for (let i = 0; i < p.entityIds.length; i++) {
      for (let j = i + 1; j < p.entityIds.length; j++) {
        adj.get(p.entityIds[i])!.add(p.entityIds[j]);
        adj.get(p.entityIds[j])!.add(p.entityIds[i]);
      }
    }
  }

  // If entity not in pattern graph, not a connector
  if (!adj.has(entityId)) return false;

  const neighbors = adj.get(entityId)!;
  if (neighbors.size < 2) return false;

  // Check if any two neighbors are disconnected without this entity
  // BFS from first neighbor, skipping entityId
  const firstNeighbor = [...neighbors][0];
  const visited = new Set<string>([firstNeighbor]);
  const queue = [firstNeighbor];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of adj.get(current) ?? []) {
      if (next === entityId || visited.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }

  // If any neighbor wasn't reached, this entity is a connector
  for (const n of neighbors) {
    if (!visited.has(n)) return true;
  }
  return false;
}
