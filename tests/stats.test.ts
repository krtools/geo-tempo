import { describe, it, expect } from 'vitest';
import { mean, stddev, zScore, clamp, normalize } from '../src/utils/stats.js';

describe('mean', () => {
  it('returns 0 for empty array', () => {
    expect(mean([])).toBe(0);
  });

  it('computes simple average', () => {
    expect(mean([1, 2, 3, 4, 5])).toBe(3);
  });
});

describe('stddev', () => {
  it('returns 0 for single element', () => {
    expect(stddev([42])).toBe(0);
  });

  it('computes population stddev', () => {
    const sd = stddev([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(sd).toBeCloseTo(2.0, 1);
  });
});

describe('zScore', () => {
  it('returns 0 when stddev is 0', () => {
    expect(zScore(5, 5, 0)).toBe(0);
  });

  it('computes correctly', () => {
    expect(zScore(10, 5, 2.5)).toBe(2);
    expect(zScore(0, 5, 2.5)).toBe(-2);
  });
});

describe('clamp', () => {
  it('clamps below min', () => {
    expect(clamp(-5, 0, 10)).toBe(0);
  });

  it('clamps above max', () => {
    expect(clamp(15, 0, 10)).toBe(10);
  });

  it('passes through values in range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
  });
});

describe('normalize', () => {
  it('returns zeros for all-zero input', () => {
    expect(normalize([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it('sums to 1', () => {
    const result = normalize([1, 2, 3, 4]);
    const sum = result.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('preserves proportions', () => {
    const result = normalize([2, 2, 6]);
    expect(result[0]).toBeCloseTo(0.2, 10);
    expect(result[1]).toBeCloseTo(0.2, 10);
    expect(result[2]).toBeCloseTo(0.6, 10);
  });
});
