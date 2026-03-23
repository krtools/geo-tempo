import {
  analyze,
  parseEntityId,
  haversineMeters,
  uniqueEntityIds,
  type TrackableEvent,
  type AnalysisResult,
  type CrossEntityResult,
  type EntityRiskProfile,
  type EntityRole,
  type GeoTempoConfig,
} from 'geo-tempo';

declare const L: typeof import('leaflet');

// ── Seeded PRNG ──────────────────────────────────────────────

let rngState = 42;
function rand(): number {
  rngState = (rngState * 16807) % 2147483647;
  return rngState / 2147483647;
}
function randRange(min: number, max: number): number {
  return min + rand() * (max - min);
}
function randGaussian(): number {
  const u1 = rand() || 0.0001;
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

// ── Constants ────────────────────────────────────────────────

const BASE_LAT = 39.7500;
const BASE_LON = -105.0000;
const M2LAT = 1 / 111_320;
const M2LON = 1 / (111_320 * Math.cos(BASE_LAT * Math.PI / 180));

const ROLE_COLORS: Record<EntityRole, string> = {
  hub: '#e8a838',
  connector: '#4ec96e',
  peripheral: '#c08b5c',
  bystander: '#5a6370',
};

const COLORS = {
  green: '#39d353',
  blue: '#58a6ff',
  purple: '#bc8cff',
  orange: '#f0883e',
  amber: '#d29922',
  red: '#f85149',
  cyan: '#39c5cf',
  yellow: '#e3b341',
};

// ── Entity definitions ───────────────────────────────────────

const ENTITY_DISPLAY: Record<string, string> = {
  'animal:luna': 'Luna (Coyote)',
  'animal:atlas': 'Atlas (Coyote)',
  'animal:rusty': 'Rusty (Red Fox)',
  'animal:bandit': 'Bandit (Raccoon)',
  'animal:scout': 'Scout (Mule Deer)',
  'animal:nimbus': 'Nimbus (Barn Owl)',
  'animal:dash': 'Dash (Cottontail)',
  'vehicle:ranger': 'Ranger Truck',
  'animal:flicker': 'Flicker (Woodpecker)',
  'flock:geese-north': 'Geese (North)',
  'flock:geese-south': 'Geese (South)',
  'vehicle:park-maint': 'Maint. Vehicle',
  'animal:stray-cat': 'Stray Cat',
  'human:trail-runner': 'Trail Runner',
  'human:birder': 'Field Birder',
};

function entityName(id: string): string {
  return ENTITY_DISPLAY[id] ?? parseEntityId(id).value;
}

// Role color lookup — built dynamically after analysis
let entityRoleMap: Map<string, EntityRole> = new Map();

// ── Filter state ────────────────────────────────────────────

interface FilterState {
  entityIds: Set<string> | null;
  timeRange: { start: number; end: number } | null;
}

let activeFilter: FilterState = { entityIds: null, timeRange: null };
let lastEvents: TrackableEvent<Payload>[] = [];
let lastResult: AnalysisResult<Payload> | null = null;

function eventPassesFilter(e: { id?: string; time: number }): boolean {
  if (activeFilter.entityIds && (!e.id || !activeFilter.entityIds.has(e.id))) return false;
  if (activeFilter.timeRange) {
    if (e.time < activeFilter.timeRange.start || e.time > activeFilter.timeRange.end) return false;
  }
  return true;
}

function rangeOverlapsTimeFilter(tr: { start: number; end: number }): boolean {
  if (!activeFilter.timeRange) return true;
  return tr.end >= activeFilter.timeRange.start && tr.start <= activeFilter.timeRange.end;
}

function entityMatchesFilter(ids: string[]): boolean {
  if (!activeFilter.entityIds) return true;
  return ids.some(id => activeFilter.entityIds!.has(id));
}

function isFilterActive(): boolean {
  return activeFilter.entityIds !== null || activeFilter.timeRange !== null;
}

function setEntityFilter(entityIds: string[] | null): void {
  activeFilter.entityIds = entityIds ? new Set(entityIds) : null;
  applyFilter();
}

function setTimeFilter(range: { start: number; end: number } | null): void {
  activeFilter.timeRange = range;
  applyFilter();
}

function clearAllFilters(): void {
  activeFilter = { entityIds: null, timeRange: null };
  selectedNode = null;
  timelineBrush = null;
  applyFilter();
  drawNetworkGraph();
  if (lastResult) renderTimeline(lastEvents, lastResult);
}

function applyFilter(): void {
  if (!lastResult || lastEvents.length === 0) return;
  renderAnalysis(lastEvents, lastResult);
  updateFilterUI();
  if (activeFilter.entityIds && lastEvents.length > 0) {
    const filtered = lastEvents.filter(e => e.id && activeFilter.entityIds!.has(e.id));
    if (filtered.length > 0) {
      const lats = filtered.map(e => e.lat);
      const lons = filtered.map(e => e.lon);
      const bounds = L.latLngBounds(
        [Math.min(...lats), Math.min(...lons)],
        [Math.max(...lats), Math.max(...lons)],
      );
      map.flyToBounds(bounds.pad(0.3), { duration: 0.6, maxZoom: 16 });
    }
  }
}

function updateFilterUI(): void {
  const bar = document.getElementById('filter-bar');
  const label = document.getElementById('filter-label');
  if (!bar || !label) return;
  if (isFilterActive()) {
    bar.classList.add('active');
    const parts: string[] = [];
    if (activeFilter.entityIds) {
      const names = [...activeFilter.entityIds].map(entityName).slice(0, 3);
      parts.push(names.join(', ') + (activeFilter.entityIds.size > 3 ? ` +${activeFilter.entityIds.size - 3}` : ''));
    }
    if (activeFilter.timeRange) {
      const s = new Date(activeFilter.timeRange.start);
      const e = new Date(activeFilter.timeRange.end);
      parts.push(`${s.toLocaleDateString()} – ${e.toLocaleDateString()}`);
    }
    label.textContent = parts.join(' · ');
  } else {
    bar.classList.remove('active');
  }
}

function pointToSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.sqrt((px - ax) ** 2 + (py - ay) ** 2);
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.sqrt((px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2);
}

// Timeline brush state
let timelineBrush: { startX: number; endX: number } | null = null;
let timelineDragging = false;

function entityColor(id: string): string {
  const role = entityRoleMap.get(id);
  return role ? ROLE_COLORS[role] : '#484f58';
}

function entityTypeLabel(id: string): string {
  return parseEntityId(id).prefix ?? 'unknown';
}

function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ── Locations (~2km spread) ──────────────────────────────────

function loc(eastM: number, northM: number): { lat: number; lon: number } {
  return { lat: BASE_LAT + northM * M2LAT, lon: BASE_LON + eastM * M2LON };
}

const LOCATIONS = {
  coyoteDen:      loc(0, 900),
  ridgeOverlook:  loc(-200, 700),
  packTerritory:  loc(-500, -400),
  creekCrossing:  loc(-100, -100),
  foxEarth:       loc(-350, 200),
  wateringHole:   loc(-300, 100),
  raccoonTree:    loc(500, -100),
  meadowEdge:     loc(400, -200),
  oldBarn:        loc(-800, 500),
  burrowField:    loc(300, 400),
  deadSnag:       loc(-600, -200),
  pondEdge:       loc(200, -500),
  thicket:        loc(-400, 600),
  gooseNestA:     loc(700, -300),
  goosePondA:     loc(-200, 300),
  gooseNestB:     loc(-600, -500),
  goosePondB:     loc(100, 200),
  maintYard:      loc(600, 400),
  trailhead:      loc(400, 300),
  westEntry:      loc(-500, 600),
  obsBlind:       loc(-100, -300),
};

const DWELL_SIGMA = 35;
const TRANSIT_SIGMA = 55;

// ── Data generation helpers ──────────────────────────────────

interface Payload { label: string }

function gpsJitter(lat: number, lon: number, sigma: number): { lat: number; lon: number } {
  return {
    lat: lat + randGaussian() * sigma * M2LAT,
    lon: lon + randGaussian() * sigma * M2LON,
  };
}

function makeDwell(
  location: { lat: number; lon: number }, label: string,
  startTime: number, count: number, intervalMs: number,
  id: string,
): TrackableEvent<Payload>[] {
  const events: TrackableEvent<Payload>[] = [];
  for (let i = 0; i < count; i++) {
    const p = gpsJitter(location.lat, location.lon, DWELL_SIGMA);
    events.push({
      time: startTime + i * intervalMs + Math.round(randRange(-5000, 5000)),
      lat: p.lat, lon: p.lon,
      data: { label },
      id,
    });
  }
  return events;
}

function makeTransit(
  from: { lat: number; lon: number }, to: { lat: number; lon: number }, label: string,
  startTime: number, count: number, durationMs: number,
  id: string,
): TrackableEvent<Payload>[] {
  const events: TrackableEvent<Payload>[] = [];
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0;
    const baseLat = from.lat + t * (to.lat - from.lat);
    const baseLon = from.lon + t * (to.lon - from.lon);
    const p = gpsJitter(baseLat, baseLon, TRANSIT_SIGMA);
    events.push({
      time: startTime + Math.round(t * durationMs) + Math.round(randRange(-3000, 3000)),
      lat: p.lat, lon: p.lon,
      data: { label },
      id,
    });
  }
  return events;
}

// ── Entity generators ────────────────────────────────────────

// Helper: generate a co-location between two entities
function makeMeeting(
  loc: { lat: number; lon: number },
  entityA: string, entityB: string,
  time: number, durationMin: number,
): TrackableEvent<Payload>[] {
  const events: TrackableEvent<Payload>[] = [];
  const count = Math.max(4, Math.round(durationMin / 3));
  const interval = (durationMin * 60_000) / count;
  events.push(...makeDwell(loc, 'co-location', time, count, interval, entityA));
  events.push(...makeDwell(loc, 'co-location', time + Math.round(randRange(30_000, 120_000)), count, interval, entityB));
  return events;
}

// Luna — Coyote ♀ (hub): crepuscular, dawn patrol + dusk hunt, weekly pair-bond with Atlas
function generateLuna(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:luna';
  for (let day = 0; day < 30; day++) {
    // Dawn patrol: den → ridge → den (5:30–7:00 AM)
    const dawn = new Date(2025, 0, 1 + day, 5, 30, 0).getTime();
    events.push(...makeDwell(LOCATIONS.coyoteDen, 'den', dawn, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.coyoteDen, LOCATIONS.ridgeOverlook, 'patrol', dawn + 25 * 60_000, 4, 15 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.ridgeOverlook, 'lookout', dawn + 45 * 60_000, 5, 4 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.ridgeOverlook, LOCATIONS.coyoteDen, 'return', dawn + 70 * 60_000, 3, 12 * 60_000, eid));

    // Day rest at den
    const midday = new Date(2025, 0, 1 + day, 11, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.coyoteDen, 'resting', midday, 6, 30 * 60_000, eid));

    // Dusk hunt: den → creek → den (5:30–7:30 PM)
    const dusk = new Date(2025, 0, 1 + day, 17, 30, 0).getTime();
    events.push(...makeTransit(LOCATIONS.coyoteDen, LOCATIONS.creekCrossing, 'hunt', dusk, 4, 15 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.creekCrossing, 'hunting', dusk + 20 * 60_000, 6, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.creekCrossing, LOCATIONS.coyoteDen, 'return', dusk + 55 * 60_000, 4, 15 * 60_000, eid));

    // Weekly pair-bond with Atlas at ridge (day%7==3, ~6 AM)
    if (day % 7 === 3) {
      const pairTime = new Date(2025, 0, 1 + day, 6, 0, 0).getTime();
      events.push(...makeMeeting(LOCATIONS.ridgeOverlook, eid, 'animal:atlas', pairTime, 20));
    }
  }
}

// Atlas — Coyote ♂ (hub): crepuscular, territory patrols, key encounter node
function generateAtlas(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:atlas';
  for (let day = 0; day < 30; day++) {
    // Dawn patrol: territory → creek → territory (5:00–7:00 AM)
    const dawn = new Date(2025, 0, 1 + day, 5, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.packTerritory, 'territory', dawn, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.packTerritory, LOCATIONS.creekCrossing, 'patrol', dawn + 25 * 60_000, 4, 18 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.creekCrossing, 'scent-mark', dawn + 50 * 60_000, 5, 4 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.creekCrossing, LOCATIONS.packTerritory, 'return', dawn + 75 * 60_000, 4, 18 * 60_000, eid));

    // Day rest
    const midday = new Date(2025, 0, 1 + day, 11, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.packTerritory, 'resting', midday, 6, 30 * 60_000, eid));

    // Weekly pair-bond with Luna at ridge (day%7==3)
    if (day % 7 === 3) {
      const pairTime = new Date(2025, 0, 1 + day, 6, 0, 0).getTime();
      events.push(...makeTransit(LOCATIONS.packTerritory, LOCATIONS.ridgeOverlook, 'travel', pairTime - 20 * 60_000, 3, 15 * 60_000, eid));
      // (meeting events generated by Luna)
      events.push(...makeTransit(LOCATIONS.ridgeOverlook, LOCATIONS.packTerritory, 'return', pairTime + 25 * 60_000, 3, 15 * 60_000, eid));
    }

    // Encounter with Rusty at watering hole (day%4==0, ~6 PM) — starts chain
    if (day % 4 === 0) {
      const meetTime = new Date(2025, 0, 1 + day, 18, 0, 0).getTime();
      events.push(...makeTransit(LOCATIONS.packTerritory, LOCATIONS.wateringHole, 'forage', meetTime - 15 * 60_000, 3, 12 * 60_000, eid));
      events.push(...makeMeeting(LOCATIONS.wateringHole, eid, 'animal:rusty', meetTime, 15));
      events.push(...makeTransit(LOCATIONS.wateringHole, LOCATIONS.packTerritory, 'return', meetTime + 20 * 60_000, 3, 12 * 60_000, eid));
    }

    // Encounter with Bandit at meadow edge (day%4==2, ~7 PM)
    if (day % 4 === 2) {
      const meetTime = new Date(2025, 0, 1 + day, 19, 0, 0).getTime();
      events.push(...makeTransit(LOCATIONS.packTerritory, LOCATIONS.meadowEdge, 'forage', meetTime - 15 * 60_000, 3, 12 * 60_000, eid));
      events.push(...makeMeeting(LOCATIONS.meadowEdge, eid, 'animal:bandit', meetTime, 12));
      events.push(...makeTransit(LOCATIONS.meadowEdge, LOCATIONS.packTerritory, 'return', meetTime + 18 * 60_000, 3, 12 * 60_000, eid));
    }
  }
}

// Rusty — Red Fox (connector): nocturnal hunter, bridges coyote and owl territories
function generateRusty(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:rusty';
  for (let day = 0; day < 30; day++) {
    // Day rest at foxEarth
    const midday = new Date(2025, 0, 1 + day, 10, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.foxEarth, 'resting', midday, 8, 25 * 60_000, eid));

    // Encounter with Atlas at watering hole (day%4==0, ~6 PM)
    if (day % 4 === 0) {
      const meetTime = new Date(2025, 0, 1 + day, 18, 0, 0).getTime();
      events.push(...makeTransit(LOCATIONS.foxEarth, LOCATIONS.wateringHole, 'forage', meetTime - 12 * 60_000, 3, 10 * 60_000, eid));
      // (meeting events generated by Atlas)
      events.push(...makeTransit(LOCATIONS.wateringHole, LOCATIONS.foxEarth, 'return', meetTime + 18 * 60_000, 3, 10 * 60_000, eid));
    }

    // Encounter with Nimbus at foxEarth (day%2==0, ~9 PM) — chain link
    if (day % 2 === 0) {
      const meetTime = new Date(2025, 0, 1 + day, 21, 0, 0).getTime();
      events.push(...makeMeeting(LOCATIONS.foxEarth, eid, 'animal:nimbus', meetTime, 12));
    }

    // Nocturnal hunting circuit: foxEarth → burrowField → deadSnag → foxEarth (10 PM)
    const nightStart = new Date(2025, 0, 1 + day, 22, 0, 0).getTime();
    events.push(...makeTransit(LOCATIONS.foxEarth, LOCATIONS.burrowField, 'hunt', nightStart, 4, 15 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.burrowField, 'hunting', nightStart + 20 * 60_000, 5, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.burrowField, LOCATIONS.deadSnag, 'hunt', nightStart + 50 * 60_000, 3, 12 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.deadSnag, 'hunting', nightStart + 65 * 60_000, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.deadSnag, LOCATIONS.foxEarth, 'return', nightStart + 90 * 60_000, 3, 15 * 60_000, eid));

    // Encounter with Dash at burrowField (day%3==0, ~10:20 PM)
    if (day % 3 === 0) {
      events.push(...makeMeeting(LOCATIONS.burrowField, eid, 'animal:dash', nightStart + 20 * 60_000, 8));
    }
  }

  // 3 sporadic Scout encounters at watering hole
  for (const meetDay of [3, 14, 23]) {
    const t = new Date(2025, 0, 1 + meetDay, 17, 30, 0).getTime();
    events.push(...makeMeeting(LOCATIONS.wateringHole, eid, 'animal:scout', t, 10));
  }
}

// Bandit — Raccoon (connector): nocturnal forager, links meadow and tree zones
function generateBandit(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:bandit';
  for (let day = 0; day < 30; day++) {
    // Day rest at raccoonTree
    const midday = new Date(2025, 0, 1 + day, 9, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.raccoonTree, 'sleeping', midday, 8, 30 * 60_000, eid));

    // Nocturnal foraging: raccoonTree → wateringHole → meadowEdge → raccoonTree (9 PM)
    const nightStart = new Date(2025, 0, 1 + day, 21, 0, 0).getTime();
    events.push(...makeTransit(LOCATIONS.raccoonTree, LOCATIONS.wateringHole, 'forage', nightStart, 4, 15 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.wateringHole, 'foraging', nightStart + 20 * 60_000, 5, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.wateringHole, LOCATIONS.meadowEdge, 'forage', nightStart + 50 * 60_000, 3, 12 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.meadowEdge, 'foraging', nightStart + 65 * 60_000, 5, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.meadowEdge, LOCATIONS.raccoonTree, 'return', nightStart + 95 * 60_000, 3, 15 * 60_000, eid));

    // Encounter with Atlas at meadow edge (day%4==2, ~7 PM)
    if (day % 4 === 2) {
      const meetTime = new Date(2025, 0, 1 + day, 19, 0, 0).getTime();
      events.push(...makeTransit(LOCATIONS.raccoonTree, LOCATIONS.meadowEdge, 'forage', meetTime - 12 * 60_000, 3, 10 * 60_000, eid));
      // (meeting events generated by Atlas)
      events.push(...makeTransit(LOCATIONS.meadowEdge, LOCATIONS.raccoonTree, 'return', meetTime + 15 * 60_000, 3, 10 * 60_000, eid));
    }

    // Dawn encounter with Flicker at deadSnag (day%2==1, ~6:30 AM)
    if (day % 2 === 1) {
      const meetTime = new Date(2025, 0, 1 + day, 6, 30, 0).getTime();
      events.push(...makeMeeting(LOCATIONS.deadSnag, eid, 'animal:flicker', meetTime, 10));
    }

    // Encounter with Dash at raccoonTree (day%7==4)
    if (day % 7 === 4) {
      const meetTime = new Date(2025, 0, 1 + day, 22, 0, 0).getTime();
      events.push(...makeMeeting(LOCATIONS.raccoonTree, eid, 'animal:dash', meetTime, 8));
    }
  }
}

// Scout — Mule Deer (peripheral): sporadic visitor to watering hole
function generateScout(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:scout';
  for (const day of [3, 8, 14, 18, 23, 27]) {
    const base = new Date(2025, 0, 1 + day, 16, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.wateringHole, 'drinking', base, 8, 8 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.wateringHole, LOCATIONS.meadowEdge, 'graze', base + 70 * 60_000, 4, 15 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.meadowEdge, 'grazing', base + 90 * 60_000, 5, 6 * 60_000, eid));
  }
}

// Nimbus — Barn Owl (peripheral): nocturnal hunter, roosts at old barn
function generateNimbus(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:nimbus';
  for (let day = 0; day < 30; day++) {
    // Day roost at old barn
    const midday = new Date(2025, 0, 1 + day, 10, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.oldBarn, 'roosting', midday, 6, 30 * 60_000, eid));

    // Nocturnal hunting: oldBarn → burrowField → foxEarth → oldBarn (8 PM)
    const nightStart = new Date(2025, 0, 1 + day, 20, 0, 0).getTime();
    events.push(...makeTransit(LOCATIONS.oldBarn, LOCATIONS.burrowField, 'hunt', nightStart, 3, 12 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.burrowField, 'hunting', nightStart + 15 * 60_000, 5, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.burrowField, LOCATIONS.foxEarth, 'hunt', nightStart + 45 * 60_000, 3, 10 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.foxEarth, 'hunting', nightStart + 58 * 60_000, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.foxEarth, LOCATIONS.oldBarn, 'return', nightStart + 80 * 60_000, 3, 15 * 60_000, eid));

    // Encounter with Rusty at foxEarth (day%2==0, ~9 PM)
    if (day % 2 === 0) {
      const meetTime = new Date(2025, 0, 1 + day, 21, 0, 0).getTime();
      // (meeting events generated by Rusty)
      // Nimbus already at foxEarth from hunting circuit above
    }
  }
}

// Dash — Cottontail Rabbit (peripheral): crepuscular feeder
function generateDash(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:dash';
  for (let day = 0; day < 30; day++) {
    // Dawn feeding: burrowField → meadowEdge → burrowField (5:00–7:00 AM)
    const dawn = new Date(2025, 0, 1 + day, 5, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.burrowField, 'burrow', dawn, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.burrowField, LOCATIONS.meadowEdge, 'feed', dawn + 25 * 60_000, 4, 12 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.meadowEdge, 'feeding', dawn + 40 * 60_000, 5, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.meadowEdge, LOCATIONS.burrowField, 'return', dawn + 70 * 60_000, 3, 12 * 60_000, eid));

    // Midday rest at burrow
    const midday = new Date(2025, 0, 1 + day, 11, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.burrowField, 'resting', midday, 5, 25 * 60_000, eid));

    // Dusk feeding: burrowField → pondEdge → burrowField (5:30–7:00 PM)
    const dusk = new Date(2025, 0, 1 + day, 17, 30, 0).getTime();
    events.push(...makeTransit(LOCATIONS.burrowField, LOCATIONS.pondEdge, 'feed', dusk, 4, 12 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.pondEdge, 'feeding', dusk + 15 * 60_000, 5, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.pondEdge, LOCATIONS.burrowField, 'return', dusk + 45 * 60_000, 3, 12 * 60_000, eid));
  }
}

// Ranger — Survey truck (peripheral): weekly habitat monitoring route
function generateRanger(events: TrackableEvent<Payload>[]): void {
  const eid = 'vehicle:ranger';
  for (let day = 0; day < 30; day++) {
    if (day % 7 !== 1) continue;

    const base = new Date(2025, 0, 1 + day, 8, 0, 0).getTime();

    // maintYard → oldBarn → foxEarth → raccoonTree → maintYard
    events.push(...makeDwell(LOCATIONS.maintYard, 'staging', base, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.maintYard, LOCATIONS.oldBarn, 'survey', base + 25 * 60_000, 5, 15 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.oldBarn, 'inspection', base + 45 * 60_000, 5, 8 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.oldBarn, LOCATIONS.foxEarth, 'survey', base + 90 * 60_000, 4, 12 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.foxEarth, 'camera-check', base + 105 * 60_000, 4, 6 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.foxEarth, LOCATIONS.raccoonTree, 'survey', base + 130 * 60_000, 4, 15 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.raccoonTree, 'camera-check', base + 148 * 60_000, 4, 6 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.raccoonTree, LOCATIONS.maintYard, 'return', base + 175 * 60_000, 5, 18 * 60_000, eid));
  }
}

// Flicker — Woodpecker (peripheral): diurnal forager
function generateFlicker(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:flicker';
  for (let day = 0; day < 30; day++) {
    // Morning foraging: deadSnag → meadowEdge → deadSnag (6:00–9:00 AM)
    const morning = new Date(2025, 0, 1 + day, 6, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.deadSnag, 'drumming', morning, 5, 6 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.deadSnag, LOCATIONS.meadowEdge, 'forage', morning + 35 * 60_000, 3, 10 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.meadowEdge, 'foraging', morning + 48 * 60_000, 6, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.meadowEdge, LOCATIONS.deadSnag, 'return', morning + 80 * 60_000, 3, 10 * 60_000, eid));

    // Afternoon foraging: deadSnag → wateringHole → deadSnag (1:00–3:00 PM)
    const afternoon = new Date(2025, 0, 1 + day, 13, 0, 0).getTime();
    events.push(...makeTransit(LOCATIONS.deadSnag, LOCATIONS.wateringHole, 'forage', afternoon, 3, 12 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.wateringHole, 'foraging', afternoon + 15 * 60_000, 5, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.wateringHole, LOCATIONS.deadSnag, 'return', afternoon + 45 * 60_000, 3, 12 * 60_000, eid));

    // Dawn encounter with Bandit at deadSnag (day%2==1, ~6:30 AM)
    // (meeting events generated by Bandit)
  }
}

// Bystanders — predictable patterns, no meaningful network connections

// Geese North flock: daily nest → pond commute
function generateGeeseNorth(events: TrackableEvent<Payload>[]): void {
  const eid = 'flock:geese-north';
  for (let day = 0; day < 30; day++) {
    const dow = (day + 3) % 7;
    if (dow >= 5) continue;
    const morning = new Date(2025, 0, 1 + day, 6, 30, 0).getTime();
    events.push(...makeDwell(LOCATIONS.gooseNestA, 'nesting', morning, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.gooseNestA, LOCATIONS.goosePondA, 'flight', morning + 25 * 60_000, 3, 8 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.goosePondA, 'feeding', morning + 35 * 60_000, 10, 15 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.goosePondA, LOCATIONS.gooseNestA, 'flight', morning + 6 * 3600_000, 3, 8 * 60_000, eid));
  }
}

// Geese South flock: daily nest → pond commute
function generateGeeseSouth(events: TrackableEvent<Payload>[]): void {
  const eid = 'flock:geese-south';
  for (let day = 0; day < 30; day++) {
    const dow = (day + 3) % 7;
    if (dow >= 5) continue;
    const morning = new Date(2025, 0, 1 + day, 7, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.gooseNestB, 'nesting', morning, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.gooseNestB, LOCATIONS.goosePondB, 'flight', morning + 25 * 60_000, 3, 8 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.goosePondB, 'feeding', morning + 35 * 60_000, 10, 15 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.goosePondB, LOCATIONS.gooseNestB, 'flight', morning + 6 * 3600_000, 3, 8 * 60_000, eid));
  }
}

// Park maintenance vehicle: weekday stops
function generateParkMaint(events: TrackableEvent<Payload>[]): void {
  const eid = 'vehicle:park-maint';
  const stops = [LOCATIONS.trailhead, LOCATIONS.wateringHole, LOCATIONS.oldBarn, LOCATIONS.maintYard];
  for (let day = 0; day < 30; day++) {
    const dow = (day + 3) % 7;
    if (dow >= 5) continue;
    const base = new Date(2025, 0, 1 + day, 9, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.maintYard, 'depot', base, 3, 3 * 60_000, eid));
    let current = LOCATIONS.maintYard;
    let t = base + 12 * 60_000;
    for (let s = 0; s < 2; s++) {
      const stop = stops[(day + s) % stops.length];
      events.push(...makeTransit(current, stop, 'maintenance', t, 3, 8 * 60_000, eid));
      t += 10 * 60_000;
      events.push(...makeDwell(stop, 'work-stop', t, 4, 5 * 60_000, eid));
      t += 25 * 60_000;
      current = stop;
    }
    events.push(...makeTransit(current, LOCATIONS.maintYard, 'return', t, 3, 10 * 60_000, eid));
  }
}

// Stray cat: nightly prowling
function generateStrayCat(events: TrackableEvent<Payload>[]): void {
  const eid = 'animal:stray-cat';
  for (let day = 0; day < 30; day++) {
    const night = new Date(2025, 0, 1 + day, 23, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.trailhead, 'lurking', night, 4, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.trailhead, LOCATIONS.meadowEdge, 'prowl', night + 25 * 60_000, 4, 15 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.meadowEdge, 'hunting', night + 45 * 60_000, 5, 5 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.meadowEdge, LOCATIONS.trailhead, 'return', night + 75 * 60_000, 4, 15 * 60_000, eid));
  }
}

// Trail runner: weekend runs through the reserve
function generateTrailRunner(events: TrackableEvent<Payload>[]): void {
  const eid = 'human:trail-runner';
  for (let day = 0; day < 30; day++) {
    const dow = (day + 3) % 7;
    if (dow !== 5 && dow !== 6) continue;
    const base = new Date(2025, 0, 1 + day, 7, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.westEntry, 'stretch', base, 3, 3 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.westEntry, LOCATIONS.oldBarn, 'run', base + 10 * 60_000, 5, 12 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.oldBarn, LOCATIONS.coyoteDen, 'run', base + 25 * 60_000, 5, 12 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.coyoteDen, LOCATIONS.westEntry, 'run', base + 40 * 60_000, 5, 15 * 60_000, eid));
  }
}

// Field birder: weekday observation sessions
function generateBirder(events: TrackableEvent<Payload>[]): void {
  const eid = 'human:birder';
  for (let day = 0; day < 30; day++) {
    const dow = (day + 3) % 7;
    if (dow >= 5) continue;
    if (day % 3 !== 0) continue;
    const base = new Date(2025, 0, 1 + day, 6, 0, 0).getTime();
    events.push(...makeDwell(LOCATIONS.obsBlind, 'observing', base, 8, 10 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.obsBlind, LOCATIONS.wateringHole, 'walk', base + 85 * 60_000, 3, 8 * 60_000, eid));
    events.push(...makeDwell(LOCATIONS.wateringHole, 'observing', base + 95 * 60_000, 6, 8 * 60_000, eid));
    events.push(...makeTransit(LOCATIONS.wateringHole, LOCATIONS.obsBlind, 'walk', base + 145 * 60_000, 3, 8 * 60_000, eid));
  }
}

// Day 25 convergence — spring thaw at watering hole
function generateConvergence(events: TrackableEvent<Payload>[]): void {
  const base = new Date(2025, 0, 26, 18, 0, 0).getTime();
  const convergeLoc = { lat: LOCATIONS.wateringHole.lat + 30 * M2LAT, lon: LOCATIONS.wateringHole.lon + 20 * M2LON };
  events.push(...makeDwell(convergeLoc, 'convergence', base, 5, 5 * 60_000, 'animal:atlas'));
  events.push(...makeDwell(convergeLoc, 'convergence', base + 10 * 60_000, 5, 5 * 60_000, 'animal:rusty'));
  events.push(...makeDwell(convergeLoc, 'convergence', base + 25 * 60_000, 4, 5 * 60_000, 'animal:nimbus'));
  events.push(...makeDwell(convergeLoc, 'convergence', base + 40 * 60_000, 4, 5 * 60_000, 'animal:bandit'));
  events.push(...makeDwell(convergeLoc, 'convergence', base + 55 * 60_000, 4, 5 * 60_000, 'animal:dash'));
}

function generateData(): TrackableEvent<Payload>[] {
  const events: TrackableEvent<Payload>[] = [];
  generateLuna(events);
  generateAtlas(events);
  generateRusty(events);
  generateBandit(events);
  generateScout(events);
  generateNimbus(events);
  generateDash(events);
  generateRanger(events);
  generateFlicker(events);
  generateGeeseNorth(events);
  generateGeeseSouth(events);
  generateParkMaint(events);
  generateStrayCat(events);
  generateTrailRunner(events);
  generateBirder(events);
  generateConvergence(events);
  return events;
}

// ── UI wiring ────────────────────────────────────────────────

const sliders: Record<string, { el: HTMLInputElement; valEl: HTMLElement; key: keyof GeoTempoConfig; format: (v: number) => string; scale: number }> = {};

function initSliders(): void {
  const defs: { id: string; key: keyof GeoTempoConfig; format: (v: number) => string; scale?: number }[] = [
    { id: 'epsSpatial', key: 'epsSpatialMeters', format: v => `${v}m` },
    { id: 'epsTemporal', key: 'epsTemporalMs', format: v => `${v}m`, scale: 60_000 },
    { id: 'minPoints', key: 'minPoints', format: v => `${v}` },
    { id: 'maxSpeed', key: 'maxStationarySpeedMps', format: v => v.toFixed(1) },
    { id: 'minDwell', key: 'minDwellDurationMs', format: v => `${v}m`, scale: 60_000 },
    { id: 'mergeRadius', key: 'locationMergeRadiusMeters', format: v => `${v}m` },
    { id: 'minRecurrences', key: 'minRecurrences', format: v => `${v}` },
    { id: 'zThreshold', key: 'anomalyZScoreThreshold', format: v => v.toFixed(1) },
    { id: 'encSpatial', key: 'encounterSpatialMeters', format: v => `${v}m` },
    { id: 'encTemporal', key: 'encounterTemporalMs', format: v => `${v}m`, scale: 60_000 },
    { id: 'encMinDuration', key: 'encounterMinDurationMs', format: v => `${v}m`, scale: 60_000 },
  ];

  for (const def of defs) {
    const el = document.getElementById(def.id) as HTMLInputElement | null;
    if (!el) continue;
    const valEl = document.getElementById(`${def.id}-val`);
    if (!valEl) continue;
    const scale = def.scale ?? 1;
    sliders[def.id] = { el, valEl, key: def.key, format: def.format, scale };
    el.addEventListener('input', () => {
      valEl.textContent = def.format(parseFloat(el.value));
    });
  }
}

function getConfigFromSliders(): Partial<GeoTempoConfig> {
  const cfg: Record<string, number> = {};
  for (const [, s] of Object.entries(sliders)) {
    cfg[s.key] = parseFloat(s.el.value) * s.scale;
  }
  return cfg as unknown as Partial<GeoTempoConfig>;
}

// ── Map ──────────────────────────────────────────────────────

let map: L.Map;
let rawLayer: L.LayerGroup;
let analysisLayers: Record<string, L.LayerGroup>;
let canvasRenderer: L.Canvas;

function initMap(): void {
  map = L.map('map', { zoomControl: true }).setView([BASE_LAT + 0.003, BASE_LON - 0.001], 15);

  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; CARTO',
    maxZoom: 19,
  }).addTo(map);

  canvasRenderer = L.canvas({ padding: 0.5 });
  rawLayer = L.layerGroup().addTo(map);

  analysisLayers = {
    'Recurring Locations': L.layerGroup(),
    'Transit Corridors': L.layerGroup(),
    'Anomalies': L.layerGroup(),
    'Clustered Events': L.layerGroup(),
    'Noise': L.layerGroup(),
    'Encounters': L.layerGroup(),
    'Network Links': L.layerGroup(),
    'Handoff Chains': L.layerGroup(),
  };

  L.control.layers(undefined, {
    'Raw Events': rawLayer,
    ...analysisLayers,
  }, { collapsed: false, position: 'topright' }).addTo(map);
}

function renderRawEvents(events: TrackableEvent<Payload>[]): void {
  rawLayer.clearLayers();
  for (const e of events) {
    L.circleMarker([e.lat, e.lon], {
      renderer: canvasRenderer,
      radius: 1.4,
      fillColor: '#484f58',
      fillOpacity: 0.4,
      stroke: false,
      interactive: false,
    }).addTo(rawLayer);
  }
}

function clearAnalysisLayers(): void {
  for (const [, lg] of Object.entries(analysisLayers)) {
    lg.clearLayers();
    map.removeLayer(lg);
  }
}

function renderAnalysis(events: TrackableEvent<Payload>[], result: AnalysisResult<Payload>): void {
  clearAnalysisLayers();

  // ── Noise ──
  const filtering = isFilterActive();
  for (const n of result.noise) {
    const passes = !filtering || eventPassesFilter(n);
    if (filtering && !passes) continue;
    const color = n.id ? entityColor(n.id) : '#21262d';
    const isBystander = entityRoleMap.get(n.id ?? '') === 'bystander';
    L.circleMarker([n.lat, n.lon], {
      renderer: canvasRenderer,
      radius: 1,
      fillColor: color,
      fillOpacity: isBystander ? 0.08 : 0.2,
      stroke: false,
      interactive: false,
    }).addTo(analysisLayers['Noise']);
  }

  // ── Clustered events ──
  for (const cluster of result.clusters) {
    for (const e of cluster.events) {
      const passes = !filtering || eventPassesFilter(e);
      if (filtering && !passes) continue;
      const color = e.id ? entityColor(e.id) : '#6e7681';
      const isBystander = entityRoleMap.get(e.id ?? '') === 'bystander';
      L.circleMarker([e.lat, e.lon], {
        renderer: canvasRenderer,
        radius: isBystander ? 1.2 : 2,
        fillColor: color,
        fillOpacity: isBystander ? 0.15 : 0.55,
        stroke: false,
        interactive: false,
      }).addTo(analysisLayers['Clustered Events']);
    }
  }

  // ── Recurring locations ──
  for (const rl of result.recurringLocations) {
    // Determine primary entity
    const entityCounts = new Map<string, number>();
    for (const e of rl.dwellZones.flatMap(dz => dz.events)) {
      if (e.id) entityCounts.set(e.id, (entityCounts.get(e.id) ?? 0) + 1);
    }
    const primaryEntity = [...entityCounts.entries()].sort((a, b) => b[1] - a[1])[0];

    // Filter check: does primary entity or time range match?
    if (filtering) {
      const entityMatch = !activeFilter.entityIds || (primaryEntity && activeFilter.entityIds.has(primaryEntity[0]));
      const timeMatch = rangeOverlapsTimeFilter(rl.dwellZones[0]?.timeRange ?? { start: 0, end: 0 });
      if (!entityMatch || !timeMatch) continue;
    }

    const peakHour = rl.timeOfDayDistribution.indexOf(Math.max(...rl.timeOfDayDistribution));
    const ringColor = primaryEntity ? entityColor(primaryEntity[0]) : COLORS.purple;
    const isBystander = primaryEntity && entityRoleMap.get(primaryEntity[0]) === 'bystander';

    L.circle([rl.canonicalCentroid.lat, rl.canonicalCentroid.lon], {
      radius: Math.max(rl.radiusMeters + 10, 35),
      color: ringColor,
      weight: isBystander ? 1 : 2,
      opacity: isBystander ? 0.15 : 0.8,
      fillColor: ringColor,
      fillOpacity: isBystander ? 0.02 : 0.06,
      dashArray: '8 5',
    }).bindPopup(
      `<b>Recurring Location</b><br>` +
      `Days: ${rl.uniqueDays} / 30<br>` +
      `Visits: ${rl.frequency}<br>` +
      `Regularity: ${(rl.regularityScore * 100).toFixed(0)}%<br>` +
      `Peak hour: ${peakHour}:00` +
      (primaryEntity ? `<br><span style="color:${ringColor}">${entityName(primaryEntity[0])}</span>` : ''),
    ).addTo(analysisLayers['Recurring Locations']);
  }

  // ── Transit corridors (top 8) ──
  const topCorridors = [...result.transitCorridors]
    .sort((a, b) => b.frequency - a.frequency)
    .slice(0, 8);

  for (const tc of topCorridors) {
    const latlngs = tc.waypoints.map(wp => [wp.lat, wp.lon] as [number, number]);
    if (latlngs.length < 2) continue;

    const entityCounts = new Map<string, number>();
    for (const e of tc.events) {
      if (e.id) entityCounts.set(e.id, (entityCounts.get(e.id) ?? 0) + 1);
    }
    const dominantEntity = [...entityCounts.entries()].sort((a, b) => b[1] - a[1])[0];

    // Filter check
    if (filtering) {
      const entityMatch = !activeFilter.entityIds || (dominantEntity && activeFilter.entityIds.has(dominantEntity[0]));
      if (!entityMatch) continue;
    }
    const lineColor = dominantEntity ? entityColor(dominantEntity[0]) : COLORS.orange;

    L.polyline(latlngs, {
      color: lineColor,
      weight: 4,
      opacity: 0.06,
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(analysisLayers['Transit Corridors']);

    L.polyline(latlngs, {
      color: lineColor,
      weight: 1.5,
      opacity: 0.5,
      dashArray: '6 5',
      lineCap: 'round',
    }).bindPopup(
      `<b>Transit Corridor</b><br>` +
      `Trips: ${tc.frequency}<br>` +
      `Avg: ${Math.round(tc.avgDurationMs / 60_000)}min`,
    ).addTo(analysisLayers['Transit Corridors']);
  }

  // ── Anomalies ──
  const seen = new Set<string>();
  for (const a of result.anomalies) {
    if (a.events.length === 0) continue;
    if (filtering && !a.events.some(ev => eventPassesFilter(ev))) continue;
    const e = a.events[0];
    const key = `${e.lat.toFixed(3)},${e.lon.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    L.circleMarker([e.lat, e.lon], {
      radius: 8,
      fillColor: COLORS.red,
      fillOpacity: 0.08,
      color: COLORS.red,
      weight: 1,
      opacity: 0.35,
    }).addTo(analysisLayers['Anomalies']);

    L.circleMarker([e.lat, e.lon], {
      radius: 4,
      fillColor: COLORS.red,
      fillOpacity: 0.8,
      color: '#0a0d11',
      weight: 2,
    }).bindPopup(
      `<b>${a.type.replace(/_/g, ' ').toUpperCase()}</b><br>` +
      `${a.description}<br>` +
      `z=${a.zScore.toFixed(1)}`,
    ).addTo(analysisLayers['Anomalies']);
  }

  // ── Cross-entity layers ──
  if (result.crossEntity) {
    renderEncounterLayers(result.crossEntity);
  }
}

function renderEncounterLayers(ce: CrossEntityResult<Payload>): void {
  const filtering = isFilterActive();

  // Filter encounters based on active filter
  const filteredEncounters = filtering
    ? ce.encounters.filter(enc =>
        entityMatchesFilter(enc.entityIds) && rangeOverlapsTimeFilter(enc.timeRange))
    : ce.encounters;

  // ── Encounter markers ──
  const locationCounts = new Map<string, number>();
  for (const enc of filteredEncounters) {
    const key = `${enc.centroid.lat.toFixed(4)},${enc.centroid.lon.toFixed(4)}`;
    locationCounts.set(key, (locationCounts.get(key) ?? 0) + 1);
  }

  const renderedEncLocations = new Set<string>();
  for (const enc of filteredEncounters) {
    const key = `${enc.centroid.lat.toFixed(4)},${enc.centroid.lon.toFixed(4)}`;
    if (renderedEncLocations.has(key)) continue;
    renderedEncLocations.add(key);
    const count = locationCounts.get(key) ?? 1;
    const radius = Math.min(6 + count * 2, 18);

    // Pulsing encounter circle
    L.circleMarker([enc.centroid.lat, enc.centroid.lon], {
      radius,
      fillColor: COLORS.yellow,
      fillOpacity: 0.12,
      color: COLORS.yellow,
      weight: 1.5,
      opacity: 0.6,
    }).bindPopup(
      `<b>ENCOUNTER SITE</b><br>` +
      `${count} encounters here<br>` +
      `Entities: ${enc.entityIds.map(entityName).join(', ')}`,
    ).addTo(analysisLayers['Encounters']);
  }

  // ── Network links (pattern-based connections) ──
  // Build entity centroid map from encounters
  const entityCentroids = new Map<string, { lat: number; lon: number }>();
  const entityCoords = new Map<string, { lats: number[]; lons: number[] }>();
  for (const enc of ce.encounters) {
    for (const eid of enc.entityIds) {
      let coords = entityCoords.get(eid);
      if (!coords) {
        coords = { lats: [], lons: [] };
        entityCoords.set(eid, coords);
      }
      coords.lats.push(enc.centroid.lat);
      coords.lons.push(enc.centroid.lon);
    }
  }
  for (const [eid, coords] of entityCoords) {
    entityCentroids.set(eid, {
      lat: coords.lats.reduce((a, b) => a + b, 0) / coords.lats.length,
      lon: coords.lons.reduce((a, b) => a + b, 0) / coords.lons.length,
    });
  }

  const filteredPatterns = filtering
    ? ce.encounterPatterns.filter(p => entityMatchesFilter(p.entityIds))
    : ce.encounterPatterns;

  for (const pattern of filteredPatterns) {
    const a = entityCentroids.get(pattern.entityIds[0]);
    const b = entityCentroids.get(pattern.entityIds[1]);
    if (!a || !b) continue;

    // Curved line between entity centroids
    const midLat = (a.lat + b.lat) / 2 + (a.lon - b.lon) * 0.3;
    const midLon = (a.lon + b.lon) / 2 + (b.lat - a.lat) * 0.3;
    const curvePoints: [number, number][] = [];
    for (let t = 0; t <= 1; t += 0.1) {
      const lat = (1 - t) * (1 - t) * a.lat + 2 * (1 - t) * t * midLat + t * t * b.lat;
      const lon = (1 - t) * (1 - t) * a.lon + 2 * (1 - t) * t * midLon + t * t * b.lon;
      curvePoints.push([lat, lon]);
    }

    const weight = Math.min(1 + pattern.strength * 4, 5);
    L.polyline(curvePoints, {
      color: COLORS.orange,
      weight,
      opacity: 0.2 + pattern.strength * 0.4,
      dashArray: '4 4',
    }).bindPopup(
      `<b>ENCOUNTER PATTERN</b><br>` +
      `${pattern.entityIds.map(entityName).join(' + ')}<br>` +
      `${pattern.frequency} meetings, ${pattern.uniqueDays} days<br>` +
      `Strength: ${(pattern.strength * 100).toFixed(0)}%`,
    ).addTo(analysisLayers['Network Links']);
  }

  // ── Handoff chains ──
  const filteredChains = filtering
    ? ce.handoffChains.filter(c => entityMatchesFilter(c.entitySequence))
    : ce.handoffChains;

  for (const chain of filteredChains) {
    const points: [number, number][] = [];
    for (const link of chain.links) {
      points.push([link.encounter.centroid.lat, link.encounter.centroid.lon]);
    }
    if (points.length < 2) continue;

    L.polyline(points, {
      color: COLORS.red,
      weight: 3,
      opacity: 0.5,
      dashArray: '8 6',
    }).bindPopup(
      `<b>HANDOFF CHAIN</b><br>` +
      `${chain.entitySequence.map(entityName).join(' → ')}<br>` +
      `${chain.chainDate}<br>` +
      `Duration: ${Math.round(chain.totalDurationMs / 60_000)}min`,
    ).addTo(analysisLayers['Handoff Chains']);

    // Direction arrows
    for (let i = 0; i < points.length - 1; i++) {
      const midLat = (points[i][0] + points[i + 1][0]) / 2;
      const midLon = (points[i][1] + points[i + 1][1]) / 2;
      L.circleMarker([midLat, midLon], {
        radius: 3,
        fillColor: COLORS.red,
        fillOpacity: 0.8,
        color: '#0a0d11',
        weight: 1,
      }).addTo(analysisLayers['Handoff Chains']);
    }
  }
}

// ── Network graph (canvas, force-directed) ──────────────────

interface GraphNode {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  role: EntityRole;
  riskScore: number;
}

interface GraphEdge {
  source: string;
  target: string;
  strength: number;
}

let graphNodes: GraphNode[] = [];
let graphEdges: GraphEdge[] = [];
let selectedNode: GraphNode | null = null;

function buildNetworkGraph(ce: CrossEntityResult<Payload>): void {
  const canvas = document.getElementById('network-canvas') as HTMLCanvasElement;
  if (!canvas) return;

  const rect = canvas.parentElement!.getBoundingClientRect();
  canvas.width = rect.width * devicePixelRatio;
  canvas.height = rect.height * devicePixelRatio;

  // Build nodes from entity profiles
  graphNodes = ce.entityProfiles.map(p => ({
    id: p.entityId,
    x: rect.width * 0.2 + rand() * rect.width * 0.6,
    y: rect.height * 0.2 + rand() * rect.height * 0.6,
    vx: 0,
    vy: 0,
    radius: 4 + p.riskScore * 12,
    role: p.role,
    riskScore: p.riskScore,
  }));

  // Build edges from encounter patterns
  graphEdges = ce.encounterPatterns.map(p => ({
    source: p.entityIds[0],
    target: p.entityIds[1],
    strength: p.strength,
  }));

  // Filter out bystander-only edges with very low strength
  graphEdges = graphEdges.filter(e => e.strength > 0.05);

  // Force-directed layout
  const cx = rect.width / 2;
  const cy = rect.height / 2;

  for (let iter = 0; iter < 150; iter++) {
    // Repulsion between all pairs
    for (let i = 0; i < graphNodes.length; i++) {
      for (let j = i + 1; j < graphNodes.length; j++) {
        const dx = graphNodes[j].x - graphNodes[i].x;
        const dy = graphNodes[j].y - graphNodes[i].y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const force = 800 / (dist * dist);
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        graphNodes[i].vx -= fx;
        graphNodes[i].vy -= fy;
        graphNodes[j].vx += fx;
        graphNodes[j].vy += fy;
      }
    }

    // Attraction along edges
    for (const edge of graphEdges) {
      const src = graphNodes.find(n => n.id === edge.source);
      const tgt = graphNodes.find(n => n.id === edge.target);
      if (!src || !tgt) continue;
      const dx = tgt.x - src.x;
      const dy = tgt.y - src.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = (dist - 60) * 0.02 * (0.5 + edge.strength);
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      src.vx += fx;
      src.vy += fy;
      tgt.vx -= fx;
      tgt.vy -= fy;
    }

    // Centering force
    for (const node of graphNodes) {
      node.vx += (cx - node.x) * 0.005;
      node.vy += (cy - node.y) * 0.005;
    }

    // Apply velocity with damping
    const damping = 0.90;
    for (const node of graphNodes) {
      node.vx *= damping;
      node.vy *= damping;
      node.x += node.vx;
      node.y += node.vy;
      // Bounds
      node.x = Math.max(20, Math.min(rect.width - 20, node.x));
      node.y = Math.max(20, Math.min(rect.height - 20, node.y));
    }
  }

  drawNetworkGraph();

  // Interaction
  canvas.onclick = (e: MouseEvent) => {
    const cr = canvas.getBoundingClientRect();
    const mx = e.clientX - cr.left;
    const my = e.clientY - cr.top;

    let clicked: GraphNode | null = null;
    for (const node of graphNodes) {
      const dx = mx - node.x;
      const dy = my - node.y;
      if (dx * dx + dy * dy < (node.radius + 4) * (node.radius + 4)) {
        clicked = node;
        break;
      }
    }

    // Check edge clicks if no node was clicked
    let clickedEdge: GraphEdge | null = null;
    if (!clicked) {
      for (const edge of graphEdges) {
        const src = graphNodes.find(n => n.id === edge.source);
        const tgt = graphNodes.find(n => n.id === edge.target);
        if (!src || !tgt) continue;
        if (pointToSegmentDist(mx, my, src.x, src.y, tgt.x, tgt.y) < 6) {
          clickedEdge = edge;
          break;
        }
      }
    }

    if (clicked) {
      selectedNode = clicked;
      const connectedIds = [clicked.id];
      for (const edge of graphEdges) {
        if (edge.source === clicked.id) connectedIds.push(edge.target);
        if (edge.target === clicked.id) connectedIds.push(edge.source);
      }
      setEntityFilter(connectedIds);
    } else if (clickedEdge) {
      selectedNode = graphNodes.find(n => n.id === clickedEdge!.source) ?? null;
      setEntityFilter([clickedEdge.source, clickedEdge.target]);
    } else {
      selectedNode = null;
      setEntityFilter(null);
    }

    drawNetworkGraph();
    showEntityDetail(selectedNode, ce);
  };
}

function drawNetworkGraph(): void {
  const canvas = document.getElementById('network-canvas') as HTMLCanvasElement;
  if (!canvas) return;
  const rect = canvas.parentElement!.getBoundingClientRect();
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  // Draw edges
  for (const edge of graphEdges) {
    const src = graphNodes.find(n => n.id === edge.source);
    const tgt = graphNodes.find(n => n.id === edge.target);
    if (!src || !tgt) continue;

    const isHighlighted = selectedNode && (selectedNode.id === src.id || selectedNode.id === tgt.id);
    ctx.strokeStyle = isHighlighted
      ? hexToRgba(COLORS.orange, 0.7)
      : hexToRgba('#8b949e', 0.15 + edge.strength * 0.25);
    ctx.lineWidth = isHighlighted ? 1 + edge.strength * 3 : 0.5 + edge.strength * 2;
    ctx.beginPath();
    ctx.moveTo(src.x, src.y);
    ctx.lineTo(tgt.x, tgt.y);
    ctx.stroke();
  }

  // Draw nodes
  for (const node of graphNodes) {
    const color = ROLE_COLORS[node.role];
    const isSelected = selectedNode?.id === node.id;
    const isConnected = selectedNode && graphEdges.some(
      e => (e.source === selectedNode!.id || e.target === selectedNode!.id) &&
           (e.source === node.id || e.target === node.id),
    );
    const dimmed = selectedNode && !isSelected && !isConnected;

    ctx.beginPath();
    ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
    ctx.fillStyle = dimmed ? hexToRgba(color, 0.15) : hexToRgba(color, 0.9);
    ctx.fill();

    if (isSelected) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Label
    ctx.fillStyle = dimmed ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.7)';
    ctx.font = `${Math.max(8, node.radius * 0.8)}px JetBrains Mono`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const label = parseEntityId(node.id).value;
    ctx.fillText(label.length > 8 ? label.slice(0, 7) + '..' : label, node.x, node.y + node.radius + 3);
  }
}

function showEntityDetail(node: GraphNode | null, ce: CrossEntityResult<Payload>): void {
  const panel = document.getElementById('entity-detail')!;
  if (!node) {
    panel.innerHTML = '<div class="detail-empty">Click a node to inspect</div>';
    return;
  }

  const profile = ce.entityProfiles.find(p => p.entityId === node.id);
  if (!profile) return;

  const color = ROLE_COLORS[node.role];
  const name = entityName(node.id);

  // Find partners
  const partners = ce.encounterPatterns
    .filter(p => p.entityIds.includes(node.id))
    .map(p => {
      const other = p.entityIds.find(id => id !== node.id)!;
      return { name: entityName(other), strength: p.strength, freq: p.frequency };
    })
    .sort((a, b) => b.strength - a.strength);

  const chains = ce.handoffChains
    .filter(c => c.entitySequence.includes(node.id))
    .slice(0, 3);

  panel.innerHTML =
    `<div class="detail-header">` +
      `<span class="detail-dot" style="background:${color}; box-shadow: 0 0 8px ${color}"></span>` +
      `<span class="detail-name">${name}</span>` +
      `<span class="detail-role" style="color:${color}">${profile.role.toUpperCase()}</span>` +
    `</div>` +
    `<div class="risk-bar-container">` +
      `<div class="risk-bar" style="width:${profile.riskScore * 100}%; background:${color}"></div>` +
      `<span class="risk-label">${(profile.riskScore * 100).toFixed(0)}% significance</span>` +
    `</div>` +
    `<div class="detail-stats">` +
      `<span>${profile.encounterCount} interactions</span>` +
      `<span>${profile.uniquePartners} associates</span>` +
      `<span>${profile.chainAppearances} cascades</span>` +
    `</div>` +
    (partners.length > 0 ? `<div class="detail-section-label">Associates</div>` +
      partners.map(p =>
        `<div class="detail-partner"><span>${p.name}</span><span class="detail-strength">${(p.strength * 100).toFixed(0)}% × ${p.freq}</span></div>`
      ).join('') : '') +
    (chains.length > 0 ? `<div class="detail-section-label">Cascades</div>` +
      chains.map(c =>
        `<div class="detail-chain">${c.entitySequence.map(entityName).join(' → ')}</div>`
      ).join('') : '') +
    (profile.factors.length > 0 ? `<div class="detail-section-label">Indicators</div>` +
      profile.factors.map(f =>
        `<div class="detail-factor">${f}</div>`
      ).join('') : '');
}

// ── Staged reveal ────────────────────────────────────────────

async function stagedReveal(result: AnalysisResult<Payload>): Promise<void> {
  // Stage 1: Raw chaos → dark cut
  map.removeLayer(rawLayer);
  await sleep(500);

  // Stage 2: Entities colored by role
  analysisLayers['Clustered Events'].addTo(map);
  analysisLayers['Noise'].addTo(map);
  await sleep(500);

  // Stage 3: Recurring locations
  analysisLayers['Recurring Locations'].addTo(map);
  await sleep(500);

  // Stage 4: Transit corridors
  analysisLayers['Transit Corridors'].addTo(map);
  await sleep(400);

  // Stage 5: Encounters highlighted
  analysisLayers['Encounters'].addTo(map);
  await sleep(500);

  // Stage 6: Network graph builds
  if (result.crossEntity) {
    buildNetworkGraph(result.crossEntity);
  }
  await sleep(400);

  // Stage 7: Handoff chains
  analysisLayers['Network Links'].addTo(map);
  analysisLayers['Handoff Chains'].addTo(map);
  await sleep(400);

  // Stage 8: Anomalies + final
  analysisLayers['Anomalies'].addTo(map);
}

// ── Stats ────────────────────────────────────────────────────

function renderStats(events: TrackableEvent<Payload>[], result: AnalysisResult<Payload>, elapsed: number): void {
  const grid = document.getElementById('stats-grid')!;
  grid.innerHTML = '';

  const numEntities = result.entities?.length ?? 0;
  const ce = result.crossEntity;
  const numBystanders = ce ? ce.entityProfiles.filter(p => p.role === 'bystander').length : 0;

  const stats = [
    { label: 'Observations', value: events.length.toLocaleString(), color: 'blue' },
    { label: 'Species', value: numEntities.toString(), color: 'cyan' },
    { label: 'Interactions', value: ce?.encounters.length.toString() ?? '0', color: 'yellow' },
    { label: 'Associations', value: ce?.encounterPatterns.length.toString() ?? '0', color: 'orange' },
    { label: 'Cascades', value: ce?.handoffChains.length.toString() ?? '0', color: 'red' },
    { label: 'Transients', value: numBystanders.toString(), color: 'gray' },
    { label: 'Territories', value: result.recurringLocations.length.toString(), color: 'purple' },
    { label: 'Time', value: `${elapsed.toFixed(0)}ms`, color: 'green' },
  ];

  stats.forEach((s, i) => {
    const card = document.createElement('div');
    card.className = `stat-card ${s.color}`;
    card.innerHTML = `<div class="stat-value">${s.value}</div><div class="stat-label">${s.label}</div>`;
    grid.appendChild(card);
    setTimeout(() => card.classList.add('revealed'), 100 + i * 80);
  });
}

// ── Entities panel ───────────────────────────────────────────

function renderEntities(result: AnalysisResult<Payload>): void {
  const section = document.getElementById('entities-section')!;
  const list = document.getElementById('entities-list')!;
  list.innerHTML = '';

  if (!result.entities || result.entities.length === 0) {
    section.style.display = 'none';
    return;
  }

  section.style.display = '';

  // Sort: non-bystanders first, then by event count
  const sorted = [...result.entities].sort((a, b) => {
    const aRole = entityRoleMap.get(a.id) ?? 'bystander';
    const bRole = entityRoleMap.get(b.id) ?? 'bystander';
    if (aRole === 'bystander' && bRole !== 'bystander') return 1;
    if (aRole !== 'bystander' && bRole === 'bystander') return -1;
    return b.eventCount - a.eventCount;
  });

  sorted.forEach((entity, i) => {
    const color = entityColor(entity.id);
    const name = entityName(entity.id);
    const type = entityTypeLabel(entity.id);
    const role = entityRoleMap.get(entity.id) ?? 'unknown';

    const el = document.createElement('div');
    el.className = 'entity-item';
    el.innerHTML =
      `<span class="entity-dot" style="background:${color}; box-shadow: 0 0 6px ${color}"></span>` +
      `<span class="entity-info">` +
        `<span class="entity-name">${name}</span>` +
        `<span class="entity-type">${type} · <span style="color:${color}">${role}</span></span>` +
      `</span>` +
      `<span class="entity-stats">${entity.eventCount} pts</span>`;
    el.style.cursor = 'pointer';
    el.addEventListener('click', () => {
      const isAlready = activeFilter.entityIds?.has(entity.id) && activeFilter.entityIds.size === 1;
      if (isAlready) {
        clearAllFilters();
      } else {
        setEntityFilter([entity.id]);
      }
    });
    list.appendChild(el);
    setTimeout(() => el.classList.add('revealed'), 50 + i * 60);
  });
}

// ── Findings ─────────────────────────────────────────────────

function renderFindings(result: AnalysisResult<Payload>): void {
  const list = document.getElementById('findings-list')!;
  list.innerHTML = '';

  const items: { tag: string; cls: string; text: string; lat: number; lon: number }[] = [];
  const ce = result.crossEntity;

  // Network summary
  if (ce) {
    const hubs = ce.entityProfiles.filter(p => p.role === 'hub');
    const connectors = ce.entityProfiles.filter(p => p.role === 'connector');
    if (hubs.length > 0) {
      items.push({
        tag: 'network', cls: 'network',
        text: `Keystone species: ${hubs.map(h => entityName(h.entityId)).join(', ')}`,
        lat: BASE_LAT, lon: BASE_LON,
      });
    }
    if (connectors.length > 0) {
      items.push({
        tag: 'network', cls: 'network',
        text: `Corridor species: ${connectors.map(c => entityName(c.entityId)).join(', ')}`,
        lat: BASE_LAT, lon: BASE_LON,
      });
    }
  }

  // Top encounter patterns
  if (ce) {
    for (const pattern of ce.encounterPatterns.slice(0, 5)) {
      items.push({
        tag: 'encounter', cls: 'encounter',
        text: `${pattern.entityIds.map(entityName).join(' + ')}: ${pattern.frequency} encounters over ${pattern.uniqueDays} days (${(pattern.strength * 100).toFixed(0)}% strength)`,
        lat: pattern.canonicalCentroid.lat, lon: pattern.canonicalCentroid.lon,
      });
    }
  }

  // Handoff chains
  if (ce) {
    for (const chain of ce.handoffChains.slice(0, 5)) {
      items.push({
        tag: 'chain', cls: 'chain',
        text: `${chain.entitySequence.map(entityName).join(' → ')} [${chain.chainDate}]`,
        lat: chain.links[0].encounter.centroid.lat,
        lon: chain.links[0].encounter.centroid.lon,
      });
    }
  }

  // Bystander count
  if (ce) {
    const bystanders = ce.entityProfiles.filter(p => p.role === 'bystander');
    if (bystanders.length > 0) {
      items.push({
        tag: 'bystander', cls: 'bystander',
        text: `${bystanders.length} species classified as transient: ${bystanders.map(b => entityName(b.entityId)).join(', ')}`,
        lat: BASE_LAT, lon: BASE_LON,
      });
    }
  }

  // Risk alerts
  if (ce) {
    const highRisk = ce.entityProfiles.filter(p => p.riskScore > 0.5);
    for (const p of highRisk.slice(0, 3)) {
      items.push({
        tag: 'alert', cls: 'alert',
        text: `KEY SPECIES: ${entityName(p.entityId)} — ${p.factors.slice(0, 2).join('; ')}`,
        lat: BASE_LAT, lon: BASE_LON,
      });
    }
  }

  // Convergence events (multi-entity encounters)
  if (ce) {
    const multiEntity = ce.encounters.filter(e => e.entityIds.length >= 3);
    for (const enc of multiEntity.slice(0, 3)) {
      const d = new Date(enc.timeRange.start);
      items.push({
        tag: 'alert', cls: 'alert',
        text: `MASS GATHERING: ${enc.entityIds.length} species at ${d.toLocaleDateString()} ${d.toLocaleTimeString()} — ${enc.entityIds.map(entityName).join(', ')}`,
        lat: enc.centroid.lat, lon: enc.centroid.lon,
      });
    }
  }

  items.forEach((item, i) => {
    const el = document.createElement('div');
    el.className = 'finding-item';
    el.innerHTML = `<span class="finding-tag ${item.cls}">${item.tag}</span><span>${item.text}</span>`;
    el.addEventListener('click', () => map.flyTo([item.lat, item.lon], 16, { duration: 0.8 }));
    list.appendChild(el);
    setTimeout(() => el.classList.add('revealed'), 200 + i * 60);
  });
}

// ── Timeline (multi-lane per entity) ─────────────────────────

// Stored timeline layout info for brush interaction
let timelineMinT = 0;
let timelineMaxT = 0;
let timelineWidth = 0;

function renderTimeline(events: TrackableEvent<Payload>[], result: AnalysisResult<Payload>): void {
  const canvas = document.getElementById('timeline-canvas') as HTMLCanvasElement;
  const rect = canvas.parentElement!.getBoundingClientRect();
  canvas.width = rect.width * devicePixelRatio;
  canvas.height = rect.height * devicePixelRatio;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(devicePixelRatio, devicePixelRatio);
  ctx.clearRect(0, 0, rect.width, rect.height);
  if (events.length === 0) return;

  const times = events.map(e => e.time);
  timelineMinT = Math.min(...times);
  timelineMaxT = Math.max(...times);
  timelineWidth = rect.width;
  const range = timelineMaxT - timelineMinT || 1;

  // Sort entity IDs: non-bystanders first
  const eIds = uniqueEntityIds(events).sort((a, b) => {
    const aRole = entityRoleMap.get(a) ?? 'bystander';
    const bRole = entityRoleMap.get(b) ?? 'bystander';
    if (aRole === 'bystander' && bRole !== 'bystander') return 1;
    if (aRole !== 'bystander' && bRole === 'bystander') return -1;
    return 0;
  });

  // Collapse bystanders into one lane
  const bystanderIds = new Set(eIds.filter(id => entityRoleMap.get(id) === 'bystander'));
  const nonBystanders = eIds.filter(id => !bystanderIds.has(id));
  const lanes = bystanderIds.size > 0 ? [...nonBystanders, '_bystanders'] : [...nonBystanders];
  const laneH = Math.max(6, rect.height / lanes.length);

  // Lane backgrounds
  for (let i = 0; i < lanes.length; i++) {
    if (i % 2 === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.02)';
      ctx.fillRect(0, i * laneH, rect.width, laneH);
    }
  }

  // Lane labels
  ctx.textBaseline = 'middle';
  ctx.font = `${Math.min(8, laneH * 0.55)}px JetBrains Mono`;
  for (let i = 0; i < lanes.length; i++) {
    const lane = lanes[i];
    const color = lane === '_bystanders' ? '#484f58' : entityColor(lane);
    ctx.fillStyle = hexToRgba(color, 0.4);
    const label = lane === '_bystanders' ? 'bystanders' : parseEntityId(lane).value;
    ctx.fillText(label.slice(0, 10), 3, i * laneH + laneH / 2);
  }

  // Event ticks
  for (const e of events) {
    if (!e.id) continue;
    const x = ((e.time - timelineMinT) / range) * rect.width;
    let laneIdx: number;
    if (bystanderIds.has(e.id)) {
      laneIdx = lanes.indexOf('_bystanders');
    } else {
      laneIdx = lanes.indexOf(e.id);
    }
    if (laneIdx < 0) continue;
    const color = entityColor(e.id);
    const isBystander = bystanderIds.has(e.id);
    ctx.fillStyle = hexToRgba(color, isBystander ? 0.08 : 0.2);
    ctx.fillRect(x, laneIdx * laneH + 1, 1, laneH - 2);
  }

  // Encounter markers as vertical connectors
  if (result.crossEntity) {
    for (const enc of result.crossEntity.encounters) {
      const x = ((enc.timeRange.start - timelineMinT) / range) * rect.width;
      ctx.fillStyle = hexToRgba(COLORS.yellow, 0.3);
      ctx.fillRect(x - 0.5, 0, 1, rect.height);
    }
  }

  // Draw brush selection overlay
  if (timelineBrush) {
    const left = Math.min(timelineBrush.startX, timelineBrush.endX);
    const right = Math.max(timelineBrush.startX, timelineBrush.endX);
    // Dim outside selection
    ctx.fillStyle = 'rgba(10, 13, 17, 0.6)';
    ctx.fillRect(0, 0, left, rect.height);
    ctx.fillRect(right, 0, rect.width - right, rect.height);
    // Selection edges
    ctx.strokeStyle = hexToRgba(COLORS.blue, 0.8);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, 0); ctx.lineTo(left, rect.height);
    ctx.moveTo(right, 0); ctx.lineTo(right, rect.height);
    ctx.stroke();
    // Time labels at edges
    const startFrac = left / rect.width;
    const endFrac = right / rect.width;
    const selStart = new Date(timelineMinT + startFrac * range);
    const selEnd = new Date(timelineMinT + endFrac * range);
    ctx.fillStyle = hexToRgba(COLORS.blue, 0.9);
    ctx.font = '9px JetBrains Mono';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(selStart.toLocaleDateString(), left + 2, 2);
    ctx.textAlign = 'right';
    ctx.fillText(selEnd.toLocaleDateString(), right - 2, 2);
  }
}

function initTimelineInteraction(): void {
  const canvas = document.getElementById('timeline-canvas') as HTMLCanvasElement;
  if (!canvas) return;

  canvas.style.cursor = 'crosshair';

  canvas.addEventListener('mousedown', (e: MouseEvent) => {
    const cr = canvas.getBoundingClientRect();
    const x = e.clientX - cr.left;
    timelineBrush = { startX: x, endX: x };
    timelineDragging = true;
  });

  canvas.addEventListener('mousemove', (e: MouseEvent) => {
    if (!timelineDragging || !timelineBrush) return;
    const cr = canvas.getBoundingClientRect();
    timelineBrush.endX = e.clientX - cr.left;
    if (lastResult) renderTimeline(lastEvents, lastResult);
  });

  const finishBrush = () => {
    if (!timelineDragging || !timelineBrush) return;
    timelineDragging = false;

    // If drag was too small, treat as click-to-clear
    if (Math.abs(timelineBrush.endX - timelineBrush.startX) < 5) {
      timelineBrush = null;
      setTimeFilter(null);
      if (lastResult) renderTimeline(lastEvents, lastResult);
      return;
    }

    const range = timelineMaxT - timelineMinT;
    const startFrac = Math.min(timelineBrush.startX, timelineBrush.endX) / timelineWidth;
    const endFrac = Math.max(timelineBrush.startX, timelineBrush.endX) / timelineWidth;

    setTimeFilter({
      start: timelineMinT + startFrac * range,
      end: timelineMinT + endFrac * range,
    });
  };

  canvas.addEventListener('mouseup', finishBrush);
  canvas.addEventListener('mouseleave', () => {
    if (timelineDragging) finishBrush();
  });
}

// ── Processing overlay ───────────────────────────────────────

const stageNames = [
  'Preprocessing',
  'Clustering',
  'Dwell extraction',
  'Entity analysis',
  'Encounter detection',
  'Network analysis',
  'Rendering',
];

function showProcessing(active: boolean, stage = 0): void {
  const overlay = document.getElementById('processing-overlay')!;
  const stageEl = document.getElementById('processing-stage')!;
  overlay.classList.toggle('active', active);
  stageEl.textContent = stageNames[stage] ?? 'Complete';
  for (let i = 0; i < 6; i++) {
    const pip = document.getElementById(`pip-${i}`);
    if (pip) pip.classList.toggle('active', i <= stage);
  }
}

// ── Main ─────────────────────────────────────────────────────

let analyzed = false;

function initExpandButtons(): void {
  const networkBtn = document.getElementById('network-expand');
  const timelineBtn = document.getElementById('timeline-expand');
  const networkContainer = document.querySelector('.network-container') as HTMLElement | null;
  const timelineBar = document.querySelector('.timeline-bar') as HTMLElement | null;

  if (networkBtn && networkContainer) {
    networkBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const expanded = networkContainer.classList.toggle('expanded');
      networkBtn.textContent = expanded ? 'collapse' : 'expand';
      // Redraw graph at new size
      setTimeout(() => {
        if (lastResult?.crossEntity) {
          buildNetworkGraph(lastResult.crossEntity);
        }
      }, 220); // wait for CSS transition
    });
  }

  if (timelineBtn && timelineBar) {
    timelineBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const expanded = timelineBar.classList.toggle('expanded');
      timelineBtn.textContent = expanded ? 'collapse' : 'expand';
      setTimeout(() => {
        if (lastResult) renderTimeline(lastEvents, lastResult);
      }, 220);
    });
  }
}

function initFilterPills(): void {
  const pills = document.querySelectorAll('.filter-pill');
  for (const pill of pills) {
    pill.addEventListener('click', () => {
      pill.classList.toggle('active');
      const layerNames = (pill as HTMLElement).dataset.layers?.split(',') ?? [];
      const isActive = pill.classList.contains('active');
      for (const name of layerNames) {
        const layer = analysisLayers[name];
        if (!layer) continue;
        if (isActive) {
          layer.addTo(map);
        } else {
          map.removeLayer(layer);
        }
      }
    });
  }
}

function initFilterClear(): void {
  const clearBtn = document.getElementById('filter-clear');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => clearAllFilters());
  }
}

async function main(): Promise<void> {
  initSliders();
  initMap();
  initExpandButtons();
  initFilterPills();
  initFilterClear();
  initTimelineInteraction();

  const events = generateData();
  lastEvents = events;
  document.getElementById('event-count')!.textContent = events.length.toLocaleString();
  document.getElementById('entity-count')!.textContent = uniqueEntityIds(events).length.toString();

  renderRawEvents(events);

  const btn = document.getElementById('run-btn')!;
  btn.textContent = 'Analyze';

  async function runAnalysis(): Promise<void> {
    btn.textContent = 'Analyzing...';
    (btn as HTMLButtonElement).disabled = true;

    // Reset filters on new analysis
    activeFilter = { entityIds: null, timeRange: null };
    timelineBrush = null;
    selectedNode = null;
    updateFilterUI();

    showProcessing(true, 0);
    await sleep(300);
    showProcessing(true, 1);
    await sleep(200);

    const cfg = getConfigFromSliders();
    const start = performance.now();
    const result = analyze<Payload>(events, cfg);
    const elapsed = performance.now() - start;
    document.getElementById('timing')!.textContent = `${elapsed.toFixed(1)}ms`;

    lastResult = result;

    // Build entity role map from profiles
    entityRoleMap = new Map();
    if (result.crossEntity) {
      for (const p of result.crossEntity.entityProfiles) {
        entityRoleMap.set(p.entityId, p.role);
      }
    }

    showProcessing(true, 2);
    await sleep(200);
    showProcessing(true, 3);
    await sleep(200);
    showProcessing(true, 4);
    renderAnalysis(events, result);
    await sleep(200);
    showProcessing(true, 5);
    renderStats(events, result, elapsed);
    renderEntities(result);
    renderFindings(result);
    renderTimeline(events, result);
    await sleep(200);
    showProcessing(true, 6);
    await sleep(200);
    showProcessing(false);

    await stagedReveal(result);

    // Sync layer toggle pills with visible layers after staged reveal
    const pills = document.querySelectorAll('.filter-pill');
    for (const pill of pills) {
      pill.classList.add('active');
    }

    analyzed = true;
    btn.textContent = 'Re-analyze';
    (btn as HTMLButtonElement).disabled = false;
  }

  btn.addEventListener('click', async () => {
    if (analyzed) {
      clearAnalysisLayers();
      rawLayer.addTo(map);
      document.getElementById('stats-grid')!.innerHTML = '';
      document.getElementById('findings-list')!.innerHTML = '';
      document.getElementById('entities-list')!.innerHTML = '';
      document.getElementById('entities-section')!.style.display = 'none';
      const detailPanel = document.getElementById('entity-detail');
      if (detailPanel) detailPanel.innerHTML = '<div class="detail-empty">Click a node to inspect</div>';
      selectedNode = null;
      lastResult = null;
      analyzed = false;
      await sleep(500);
    }
    runAnalysis();
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

main();
