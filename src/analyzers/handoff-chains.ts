import type { Encounter, HandoffChain, HandoffLink } from '../types.js';
import type { GeoTempoConfig } from '../config.js';

/**
 * Detect handoff chains: sequential A→B→C encounter patterns
 * where entity B participates in encounter E1 with A, then later
 * participates in encounter E2 with a different entity C.
 */
export function detectHandoffChains<T>(
  encounters: Encounter<T>[],
  config: GeoTempoConfig,
): HandoffChain<T>[] {
  if (encounters.length < 2) return [];

  const sorted = [...encounters].sort((a, b) => a.timeRange.start - b.timeRange.start);

  // Build index: entity → encounters sorted by time
  const entityEncounters = new Map<string, Encounter<T>[]>();
  for (const enc of sorted) {
    for (const eid of enc.entityIds) {
      let arr = entityEncounters.get(eid);
      if (!arr) {
        arr = [];
        entityEncounters.set(eid, arr);
      }
      arr.push(enc);
    }
  }

  // DFS from each encounter to build chains
  const allChains: HandoffChain<T>[] = [];
  const maxDepth = 6;

  for (const startEnc of sorted) {
    // For each pair of entities in this encounter, try starting a chain
    for (const fromEntity of startEnc.entityIds) {
      for (const bridgeEntity of startEnc.entityIds) {
        if (fromEntity === bridgeEntity) continue;

        const startLink: HandoffLink<T> = {
          encounter: startEnc,
          fromEntity,
          toEntity: bridgeEntity,
          lagMs: 0,
        };

        // DFS forward from bridgeEntity
        const chains = buildChainsForward(
          [startLink],
          [fromEntity, bridgeEntity],
          bridgeEntity,
          startEnc,
          entityEncounters,
          config,
          maxDepth,
        );

        for (const chain of chains) {
          if (chain.length >= config.handoffMinLinks) {
            allChains.push(chainFromLinks(chain, allChains.length));
          }
        }
      }
    }
  }

  // Deduplicate: remove chains that are strict subsets of longer chains
  const deduped = deduplicateChains(allChains);

  return deduped.sort((a, b) => {
    // Sort by date, then by length
    if (a.chainDate !== b.chainDate) return a.chainDate < b.chainDate ? -1 : 1;
    return b.links.length - a.links.length;
  });
}

function buildChainsForward<T>(
  currentLinks: HandoffLink<T>[],
  currentEntities: string[],
  lastBridge: string,
  lastEncounter: Encounter<T>,
  entityEncounters: Map<string, Encounter<T>[]>,
  config: GeoTempoConfig,
  maxDepth: number,
): HandoffLink<T>[][] {
  if (currentLinks.length >= maxDepth) return [currentLinks];

  const bridgeEncs = entityEncounters.get(lastBridge) ?? [];
  const results: HandoffLink<T>[][] = [];
  let extended = false;

  for (const nextEnc of bridgeEncs) {
    // Must be after the last encounter
    if (nextEnc.timeRange.start < lastEncounter.timeRange.end) continue;
    if (nextEnc.id === lastEncounter.id) continue;

    // Check lag
    const lag = nextEnc.timeRange.start - lastEncounter.timeRange.end;
    if (lag > config.handoffMaxLagMs) continue;

    // Find new entities in this encounter (not the bridge entity, not already in chain)
    for (const nextEntity of nextEnc.entityIds) {
      if (nextEntity === lastBridge) continue;
      if (currentEntities.includes(nextEntity)) continue;

      const link: HandoffLink<T> = {
        encounter: nextEnc,
        fromEntity: lastBridge,
        toEntity: nextEntity,
        lagMs: lag,
      };

      const newLinks = [...currentLinks, link];
      const newEntities = [...currentEntities, nextEntity];

      extended = true;

      // Continue building forward
      const deeper = buildChainsForward(
        newLinks,
        newEntities,
        nextEntity,
        nextEnc,
        entityEncounters,
        config,
        maxDepth,
      );

      results.push(...deeper);
    }
  }

  // If we couldn't extend, return current chain
  if (!extended) {
    results.push(currentLinks);
  }

  return results;
}

function chainFromLinks<T>(links: HandoffLink<T>[], id: number): HandoffChain<T> {
  const entitySequence: string[] = [links[0].fromEntity];
  for (const link of links) {
    entitySequence.push(link.toEntity);
  }

  const start = links[0].encounter.timeRange.start;
  const end = links[links.length - 1].encounter.timeRange.end;

  const d = new Date(start);
  const chainDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  return {
    id,
    links,
    entitySequence,
    totalDurationMs: end - start,
    chainDate,
  };
}

function deduplicateChains<T>(chains: HandoffChain<T>[]): HandoffChain<T>[] {
  // Sort by length descending so longer chains are checked first
  const sorted = [...chains].sort((a, b) => b.links.length - a.links.length);
  const kept: HandoffChain<T>[] = [];

  for (const chain of sorted) {
    const seq = chain.entitySequence.join('→');
    const isSubset = kept.some(existing => {
      const existingSeq = existing.entitySequence.join('→');
      return existingSeq.includes(seq) && existing.chainDate === chain.chainDate;
    });
    if (!isSubset) {
      kept.push(chain);
    }
  }

  // Re-number IDs
  for (let i = 0; i < kept.length; i++) {
    kept[i].id = i;
  }

  return kept;
}
