import { describe, expect, it } from 'vitest';
import { bootstrap, wilson } from './stats.js';

describe('benchmark statistics', () => {
  it('gives the textbook Wilson interval', () => {
    const [low, high] = wilson(15, 20);
    expect(low).toBeCloseTo(0.531, 2);
    expect(high).toBeCloseTo(0.888, 2);
    expect(wilson(20, 20)[1]).toBe(1);
  });
  it('includes zero when nothing differs, and repeats exactly', () => {
    expect(bootstrap([0, 0, 0])).toEqual([0, 0]);
    expect(bootstrap([1, 2, 3, 4])).toEqual(bootstrap([1, 2, 3, 4]));
    expect(bootstrap([5, 6, 7])[0]).toBeGreaterThan(0);
  });
});
