import { describe, expect, it } from 'vitest';
import { clamp, clock, fine } from '../lib/format';

describe('format helpers', () => {
  it('formats clocks and fine timestamps', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(65)).toBe('1:05');
    expect(clock(3661)).toBe('1:01:01');
    expect(fine(12.37)).toBe('0:12.3');
  });

  it('clamps values to bounds', () => {
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(4, 0, 10)).toBe(4);
  });
});
