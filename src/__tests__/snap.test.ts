import { describe, expect, it } from 'vitest';
import { computeSnap, safeZoneRect } from '../engine/snap';
import type { RectBox } from '../types/project';

const box = (cx: number, cy: number, w = 200, h = 80): RectBox => ({
  left: cx - w / 2,
  right: cx + w / 2,
  top: cy - h / 2,
  bottom: cy + h / 2,
  cx,
  cy,
  w,
  h,
});

describe('snap engine', () => {
  it('snaps horizontally and vertically to canvas center', () => {
    const res = computeSnap({ box: box(546, 954), canvasW: 1080, canvasH: 1920, thresholdPx: 12 });
    expect(res.dx).toBe(-6);
    expect(res.dy).toBe(6);
    expect(res.guides.some((g) => g.axis === 'x' && g.kind === 'center')).toBe(true);
    expect(res.guides.some((g) => g.axis === 'y' && g.kind === 'center')).toBe(true);
  });

  it('bypasses snapping when bypass is true', () => {
    const res = computeSnap({ box: box(544, 962), canvasW: 1080, canvasH: 1920, bypass: true });
    expect(res.dx).toBe(0);
    expect(res.dy).toBe(0);
    expect(res.guides).toHaveLength(0);
    expect(res.gaps).toHaveLength(0);
  });

  it('snaps to other text layer edges and centers', () => {
    const other = box(400, 300, 220, 60);
    const res = computeSnap({
      box: box(405, 372, 220, 60),
      canvasW: 1080,
      canvasH: 1920,
      others: [other],
      thresholdPx: 12,
    });
    expect(res.dx).toBe(-5);
    expect(res.dy).toBe(-12);
    expect(res.guides.every((g) => g.kind === 'text')).toBe(true);
  });

  it('computes equal vertical spacing between two other text layers', () => {
    const top = box(540, 200, 200, 60);
    const bottom = box(540, 600, 200, 60);
    const res = computeSnap({
      box: box(540, 404, 200, 60),
      canvasW: 1080,
      canvasH: 1920,
      others: [top, bottom],
      thresholdPx: 12,
    });
    expect(res.dy).toBe(-4);
    expect(res.gaps).toHaveLength(2);
    expect(res.gaps[0].px).toBe(res.gaps[1].px);
  });

  it('returns vertical safe zone for 9:16 and wider margin for 16:9', () => {
    const vertical = safeZoneRect(1080, 1920);
    const wide = safeZoneRect(1920, 1080);
    expect(vertical.right / 1080).toBeLessThan(wide.right / 1920);
    expect(vertical.bottom / 1920).toBeLessThan(wide.bottom / 1080);
  });
});
