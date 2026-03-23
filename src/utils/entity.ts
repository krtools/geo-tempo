import type { TrackableEvent } from '../types.js';

/**
 * Result of parsing an entity ID string with the optional `prefix:value` convention.
 *
 * For example, `'device:phone1'` parses to `{ prefix: 'device', value: 'phone1', raw: 'device:phone1' }`.
 * A plain ID like `'abc'` parses to `{ prefix: null, value: 'abc', raw: 'abc' }`.
 */
export interface ParsedEntityId {
  /** Category prefix before the colon (e.g. `'device'`, `'person'`, `'vehicle'`), or `null` if no prefix. */
  prefix: string | null;
  /** The identifier portion after the colon, or the full string if no prefix. */
  value: string;
  /** The original unparsed ID string. */
  raw: string;
}

/**
 * Parse an entity ID with optional prefix convention.
 * 'device:phone1' → { prefix: 'device', value: 'phone1', raw: 'device:phone1' }
 * 'plain-id'      → { prefix: null, value: 'plain-id', raw: 'plain-id' }
 */
export function parseEntityId(id: string): ParsedEntityId {
  const colonIdx = id.indexOf(':');
  if (colonIdx > 0 && colonIdx < id.length - 1) {
    return {
      prefix: id.slice(0, colonIdx),
      value: id.slice(colonIdx + 1),
      raw: id,
    };
  }
  return { prefix: null, value: id, raw: id };
}

/** Group events by their `id` field. Events without `id` go into the '_ungrouped' key. */
export function groupByEntity<T>(events: TrackableEvent<T>[]): Map<string, TrackableEvent<T>[]> {
  const groups = new Map<string, TrackableEvent<T>[]>();
  for (const e of events) {
    const key = e.id ?? '_ungrouped';
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(e);
  }
  return groups;
}

/** Group events by their `captureId` field. Events without `captureId` go into the '_ungrouped' key. */
export function groupByCapture<T>(events: TrackableEvent<T>[]): Map<string, TrackableEvent<T>[]> {
  const groups = new Map<string, TrackableEvent<T>[]>();
  for (const e of events) {
    const key = e.captureId ?? '_ungrouped';
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(e);
  }
  return groups;
}

/** Get unique entity IDs from a set of events. */
export function uniqueEntityIds<T>(events: TrackableEvent<T>[]): string[] {
  const ids = new Set<string>();
  for (const e of events) {
    if (e.id) ids.add(e.id);
  }
  return [...ids];
}

/** Get unique capture IDs from a set of events. */
export function uniqueCaptureIds<T>(events: TrackableEvent<T>[]): string[] {
  const ids = new Set<string>();
  for (const e of events) {
    if (e.captureId) ids.add(e.captureId);
  }
  return [...ids];
}
