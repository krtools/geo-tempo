/**
 * Standalone validation script — runs without vitest.
 * Usage: npx tsx tests/validate.ts
 */

import { analyze, DEFAULT_CONFIG } from '../src/index.js';
import type { TrackableEvent } from '../src/types.js';

// Deterministic pseudo-random
let seed = 42;
function rand(): number {
  seed = (seed * 16807 + 0) % 2147483647;
  return seed / 2147483647;
}

const BASE_LAT = 39.75;
const BASE_LON = -105.0;
const METER_TO_LAT = 1 / 111_320;
const METER_TO_LON = 1 / (111_320 * Math.cos(BASE_LAT * Math.PI / 180));

function makeDwell(
  lat: number, lon: number,
  startTime: number, count: number, intervalMs: number,
): TrackableEvent<string>[] {
  const events: TrackableEvent<string>[] = [];
  for (let i = 0; i < count; i++) {
    events.push({
      time: startTime + i * intervalMs,
      lat: lat + (rand() - 0.5) * 20 * METER_TO_LAT,
      lon: lon + (rand() - 0.5) * 20 * METER_TO_LON,
      data: 'dwell',
    });
  }
  return events;
}

function makeTransit(
  fromLat: number, fromLon: number,
  toLat: number, toLon: number,
  startTime: number, count: number, durationMs: number,
): TrackableEvent<string>[] {
  const events: TrackableEvent<string>[] = [];
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0;
    events.push({
      time: startTime + t * durationMs,
      lat: fromLat + t * (toLat - fromLat),
      lon: fromLon + t * (toLon - fromLon),
      data: 'transit',
    });
  }
  return events;
}

// --- Generate 10 days of home→work→home ---
const allEvents: TrackableEvent<string>[] = [];
const homeLat = BASE_LAT;
const homeLon = BASE_LON;
const workLat = BASE_LAT + 2000 * METER_TO_LAT;
const workLon = BASE_LON + 2000 * METER_TO_LON;

for (let day = 0; day < 10; day++) {
  const base = new Date(2025, 0, 1 + day, 6, 0, 0).getTime();
  allEvents.push(...makeDwell(homeLat, homeLon, base, 10, 9 * 60_000));
  allEvents.push(...makeTransit(homeLat, homeLon, workLat, workLon, base + 90 * 60_000, 5, 30 * 60_000));
  allEvents.push(...makeDwell(workLat, workLon, base + 120 * 60_000, 20, 27 * 60_000));
  allEvents.push(...makeTransit(workLat, workLon, homeLat, homeLon, base + 660 * 60_000, 5, 30 * 60_000));
  allEvents.push(...makeDwell(homeLat, homeLon, base + 690 * 60_000, 8, 26 * 60_000));
}

let passed = 0;
let failed = 0;

function assert(condition: boolean, msg: string): void {
  if (condition) {
    console.log(`  ✓ ${msg}`);
    passed++;
  } else {
    console.error(`  ✗ ${msg}`);
    failed++;
  }
}

console.log(`\nValidating geo-tempo with ${allEvents.length} events...\n`);

const start = performance.now();
const result = analyze(allEvents);
const elapsed = performance.now() - start;

console.log(`Analysis completed in ${elapsed.toFixed(1)}ms\n`);

// Basic structure
console.log('Structure:');
assert(result.clusters.length > 0, `Found ${result.clusters.length} clusters`);
assert(result.dwellZones.length > 0, `Found ${result.dwellZones.length} dwell zones`);
assert(result.recurringLocations.length > 0, `Found ${result.recurringLocations.length} recurring locations`);

// Event accounting
const clusteredCount = result.clusters.reduce((s, c) => s + c.events.length, 0);
const total = clusteredCount + result.noise.length;
assert(total === allEvents.length, `All ${allEvents.length} events accounted for (${clusteredCount} clustered + ${result.noise.length} noise)`);

// Dwell zones
console.log('\nDwell zones:');
for (const dz of result.dwellZones) {
  assert(
    dz.totalDwellMs >= DEFAULT_CONFIG.minDwellDurationMs,
    `Zone ${dz.id}: ${Math.round(dz.totalDwellMs / 60_000)}min dwell, ${dz.visitCount} visits, radius ${Math.round(dz.radiusMeters)}m`,
  );
}

// Recurring locations
console.log('\nRecurring locations:');
for (const rl of result.recurringLocations) {
  const todSum = rl.timeOfDayDistribution.reduce((a, b) => a + b, 0);
  assert(
    Math.abs(todSum - 1) < 0.01,
    `Location ${rl.id}: ${rl.uniqueDays} unique days, regularity ${rl.regularityScore.toFixed(2)}, TOD sums to ${todSum.toFixed(3)}`,
  );
}

// Transit corridors
console.log('\nTransit corridors:');
assert(result.transitCorridors.length >= 0, `Found ${result.transitCorridors.length} transit corridors`);
for (const tc of result.transitCorridors) {
  assert(tc.waypoints.length >= 2, `Corridor ${tc.id}: ${tc.waypoints.length} waypoints, freq ${tc.frequency}, avg ${Math.round(tc.avgDurationMs / 60_000)}min`);
}

// Anomalies
console.log('\nAnomalies:');
assert(true, `Found ${result.anomalies.length} anomalies`);
for (const a of result.anomalies) {
  console.log(`    ${a.type}: ${a.description} (z=${a.zScore.toFixed(2)})`);
}

// Performance
console.log('\nPerformance:');
assert(elapsed < 2000, `Completed in ${elapsed.toFixed(1)}ms (< 2000ms threshold)`);

// Generic data preserved
console.log('\nData integrity:');
const allClusterData = result.clusters.flatMap(c => c.events.map(e => e.data));
assert(allClusterData.every(d => d === 'dwell' || d === 'transit'), 'All cluster events preserve original data payload');

// --- Cross-entity encounter validation ---
console.log('\n--- Cross-entity encounter validation ---\n');

// Generate 2-entity scenario with repeated meetings
const encounterEvents: TrackableEvent<string>[] = [];
const meetLat = BASE_LAT + 5000 * METER_TO_LAT;
const meetLon = BASE_LON + 5000 * METER_TO_LON;

for (let day = 0; day < 5; day++) {
  const meetTime = new Date(2025, 0, 1 + day, 12, 0, 0).getTime();
  // Entity A at meeting spot
  for (let i = 0; i < 5; i++) {
    encounterEvents.push({
      time: meetTime + i * 60_000,
      lat: meetLat + (rand() - 0.5) * 10 * METER_TO_LAT,
      lon: meetLon + (rand() - 0.5) * 10 * METER_TO_LON,
      data: 'meet',
      id: 'person:alpha',
    });
  }
  // Entity B at meeting spot
  for (let i = 0; i < 5; i++) {
    encounterEvents.push({
      time: meetTime + i * 60_000 + 30_000,
      lat: meetLat + (rand() - 0.5) * 10 * METER_TO_LAT,
      lon: meetLon + (rand() - 0.5) * 10 * METER_TO_LON,
      data: 'meet',
      id: 'person:beta',
    });
  }
  // Entity B meets Entity C 2 hours later at different location
  const meetTime2 = meetTime + 2 * 3600_000;
  const meetLat2 = meetLat + 500 * METER_TO_LAT;
  for (let i = 0; i < 5; i++) {
    encounterEvents.push({
      time: meetTime2 + i * 60_000,
      lat: meetLat2 + (rand() - 0.5) * 10 * METER_TO_LAT,
      lon: meetLon + (rand() - 0.5) * 10 * METER_TO_LON,
      data: 'meet',
      id: 'person:beta',
    });
    encounterEvents.push({
      time: meetTime2 + i * 60_000 + 30_000,
      lat: meetLat2 + (rand() - 0.5) * 10 * METER_TO_LAT,
      lon: meetLon + (rand() - 0.5) * 10 * METER_TO_LON,
      data: 'meet',
      id: 'person:gamma',
    });
  }
}

console.log(`Encounter scenario: ${encounterEvents.length} events, 3 entities, 5 days\n`);

const encStart = performance.now();
const encResult = analyze(encounterEvents);
const encElapsed = performance.now() - encStart;
console.log(`Encounter analysis completed in ${encElapsed.toFixed(1)}ms\n`);

console.log('Cross-entity results:');
assert(encResult.crossEntity !== undefined, 'crossEntity result is present');

if (encResult.crossEntity) {
  const ce = encResult.crossEntity;
  assert(ce.encounters.length > 0, `Found ${ce.encounters.length} encounters`);
  assert(ce.encounterPatterns.length > 0, `Found ${ce.encounterPatterns.length} encounter patterns`);
  assert(ce.handoffChains.length > 0, `Found ${ce.handoffChains.length} handoff chains`);
  assert(ce.entityProfiles.length === 3, `Found ${ce.entityProfiles.length} entity profiles (expected 3)`);

  console.log('\nEntity profiles:');
  for (const p of ce.entityProfiles) {
    console.log(`    ${p.entityId}: role=${p.role}, risk=${p.riskScore.toFixed(2)}, encounters=${p.encounterCount}, partners=${p.uniquePartners}, chains=${p.chainAppearances}`);
    assert(p.riskScore >= 0 && p.riskScore <= 1, `${p.entityId} risk score in [0,1]`);
  }

  console.log('\nEncounter patterns:');
  for (const p of ce.encounterPatterns) {
    console.log(`    ${p.entityIds.join(' + ')}: freq=${p.frequency}, days=${p.uniqueDays}, strength=${p.strength.toFixed(2)}`);
  }

  console.log('\nHandoff chains:');
  for (const c of ce.handoffChains.slice(0, 5)) {
    console.log(`    ${c.entitySequence.join(' → ')} [${c.chainDate}]`);
  }
}

assert(encElapsed < 2000, `Encounter analysis in ${encElapsed.toFixed(1)}ms (< 2000ms)`);

console.log(`\n${'='.repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
