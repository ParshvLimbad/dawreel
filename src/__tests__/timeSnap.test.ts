import { describe, expect, it } from 'vitest';
import { nearestBeat, snapTime, toFrame, toMs } from '../engine/timeSnap';

describe('timeline snapping', () => {
  it('lands on whole frames at 30 and 60 fps', () => {
    expect(toFrame(1.009, 60)).toBeCloseTo(61 / 60, 9);
    expect(toFrame(1.009, 30)).toBeCloseTo(1, 9);
    expect(snapTime(2.3456, { fps: 60 }).t * 60).toBeCloseTo(141, 9);
  });

  it('goes to the nearest target in reach, and to a frame when none is', () => {
    const targets = [1, 1.1, 4];
    expect(snapTime(1.07, { fps: 60, targets, within: 0.1 })).toEqual({ t: 1.1, hit: 1.1 });
    expect(snapTime(2, { fps: 60, targets, within: 0.1 })).toEqual({ t: 2, hit: null });
    expect(snapTime(1.07, { fps: 60, targets, within: 0 }).hit).toBeNull();
  });

  it('lines up with beats from the phase', () => {
    expect(nearestBeat(1.3, 120, 0.2)).toBeCloseTo(1.2, 9);
    expect(snapTime(1.22, { fps: 60, within: 0.05, beat: { bpm: 120, phase: 0.2 } }).hit).toBeCloseTo(1.2, 9);
  });

  it('keeps text times on their own frame after rounding', () => {
    for (let f = 0; f < 600; f++) {
      const t = toMs(f / 60);
      expect(t).toBeLessThanOrEqual(f / 60 + 1e-9);
      expect(Math.round(t * 60)).toBe(f);
    }
  });
});
