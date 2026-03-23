import type { IndexedEvent } from '../types.js';

export class SpatialIndex<T> {
  private cells = new Map<string, IndexedEvent<T>[]>();
  private cellSizeLat: number;
  private cellSizeLon: number;

  constructor(events: IndexedEvent<T>[], epsSpatialMeters: number) {
    // Median latitude for longitude scaling
    const lats = events.map(e => e.lat).sort((a, b) => a - b);
    const medianLat = lats[Math.floor(lats.length / 2)] || 0;

    // 1 degree lat ≈ 111,320 m; 1 degree lon ≈ 111,320 * cos(lat) m
    this.cellSizeLat = epsSpatialMeters / 111_320;
    this.cellSizeLon = epsSpatialMeters / (111_320 * Math.cos(medianLat * Math.PI / 180));

    for (const event of events) {
      const key = this.cellKey(event.lat, event.lon);
      let cell = this.cells.get(key);
      if (!cell) {
        cell = [];
        this.cells.set(key, cell);
      }
      cell.push(event);
    }
  }

  private cellKey(lat: number, lon: number): string {
    const row = Math.floor(lat / this.cellSizeLat);
    const col = Math.floor(lon / this.cellSizeLon);
    return `${row}:${col}`;
  }

  /** Return candidate neighbors from the 3×3 grid around the given point. */
  queryNeighborCandidates(lat: number, lon: number): IndexedEvent<T>[] {
    const row = Math.floor(lat / this.cellSizeLat);
    const col = Math.floor(lon / this.cellSizeLon);
    const candidates: IndexedEvent<T>[] = [];

    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const key = `${row + dr}:${col + dc}`;
        const cell = this.cells.get(key);
        if (cell) {
          for (const e of cell) candidates.push(e);
        }
      }
    }

    return candidates;
  }
}
