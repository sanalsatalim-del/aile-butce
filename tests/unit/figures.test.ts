import { describe, expect, it } from 'vitest';
import { scaleOf } from '../../src/figures';

describe('scaleOf', () => {
  it.each([[[0]], [[1]], [[5_000_00]], [[-300_00, 1_250_00]], [[-9_99]], [[123_456_789_00, 5]], [[]]])('encloses zero and %j with few round marks', (values) => {
    const marks = scaleOf(values);
    expect(marks[0]).toBeLessThanOrEqual(Math.min(0, ...values));
    expect(marks[marks.length - 1]).toBeGreaterThanOrEqual(Math.max(0, ...values));
    expect(marks).toContain(0);
    expect(marks.length).toBeGreaterThan(1);
    expect(marks.length).toBeLessThanOrEqual(6);
  });
  it('steps are 1, 2 or 5 times a power of ten', () => {
    for (const top of [7_00, 33_00, 480_00, 9_100_00, 61_000_00]) expect(String(scaleOf([top])[1]).replace(/0+$/, '')).toMatch(/^[125]$/);
  });
});
