import { describe, expect, it } from 'vitest';
import {
  collectSnapTargets,
  computeJumpTargets,
  deleteSegmentAt,
  formatDelta,
  formatTimecode,
  mergeSegmentsAt,
  nextEditPoint,
  nextSegmentJump,
  outToSourceTime,
  prevEditPoint,
  slipWindow,
  snapRange,
  snapTime,
  sourceToOutTime,
  splitSegmentsAt,
  splitTextLayerTiming,
  visibleBeats,
} from '../engine/timeline';

describe('timeline engine helpers', () => {
  it('formats timecodes and deltas cleanly', () => {
    expect(formatTimecode(0)).toBe('0:00.0');
    expect(formatTimecode(65.34, 1)).toBe('1:05.3');
    expect(formatTimecode(12.9, 0)).toBe('0:12');
    expect(formatDelta(1.24)).toBe('+1.2s');
    expect(formatDelta(-0.55)).toBe('−0.6s');
    expect(formatDelta(0)).toBe('0.0s');
  });

  it('snaps to highest priority target within threshold', () => {
    const targets = collectSnapTargets({
      duration: 30,
      currentTime: 5.02,
      edit: {
        start: 2,
        end: 18,
        speed: 1,
        bpm: 120,
        phase: 0,
        snap: true,
        texts: [{ text: 'hi', from: 1, to: 4 }],
      },
    });
    const res = snapTime(5.05, targets, 0.25);
    expect(res.target?.kind).toBe('playhead');
    expect(res.time).toBeCloseTo(5.02, 4);

    // Beat snaps when no higher-priority target is closer
    const beatRes = snapTime(7.48, targets, 0.15);
    expect(beatRes.target?.kind).toBe('beat');
    expect(beatRes.time).toBeCloseTo(7.5, 4);
  });

  it('snaps moving bars on either left or right edge and preserves length', () => {
    const targets = [{ time: 10, kind: 'playhead' as const }];
    // Right edge near 10
    const r = snapRange(6.9, 3, 0, 20, targets, 0.25);
    expect(r.target?.time).toBe(10);
    expect(r.from).toBeCloseTo(7, 4);

    // Left edge near 10
    const l = snapRange(10.12, 3, 0, 20, targets, 0.25);
    expect(l.target?.time).toBe(10);
    expect(l.from).toBeCloseTo(10, 4);
  });

  it('slips trim window while preserving duration and clamping to bounds', () => {
    const targets = [{ time: 15, kind: 'cut' as const }];
    const snapped = slipWindow(4, 10, 4.9, 20, targets, 0.25);
    expect(snapped.start).toBeCloseTo(9, 4);
    expect(snapped.end).toBeCloseTo(15, 4);
    expect(snapped.target?.kind).toBe('cut');

    const clampedRight = slipWindow(4, 10, 50, 20, [], 0);
    expect(clampedRight.start).toBe(14);
    expect(clampedRight.end).toBe(20);
  });

  it('validates and splits text timing cleanly', () => {
    expect(splitTextLayerTiming(1, 6, 3.25, 10)).toEqual({
      left: { from: 1, to: 3.25 },
      right: { from: 3.25, to: 6 },
    });
    expect(splitTextLayerTiming(1, null, 4, 10)).toEqual({
      left: { from: 1, to: 4 },
      right: { from: 4, to: null },
    });
    // Too close to edge
    expect(splitTextLayerTiming(1, 6, 1.05, 10)).toBeNull();
    expect(splitTextLayerTiming(1, 6, 5.95, 10)).toBeNull();
  });

  it('computes sorted deduplicated jump points and visible beats', () => {
    const jumps = computeJumpTargets(
      20,
      {
        start: 2,
        end: 15,
        speed: 1,
        texts: [
          { text: 'a', from: 0, to: 4 },
          { text: 'b', from: 6, to: null },
        ],
      },
      [
        { t: 0, x: 0 },
        { t: 10.5, x: 0.4 },
      ],
    );
    expect(jumps).toEqual([0, 2, 6, 8, 10.5, 15, 20]);
    expect(nextEditPoint(6, jumps)).toBe(8);
    expect(prevEditPoint(6, jumps)).toBe(2);

    const beats = visibleBeats(1, 3, 20, 120, 0.25);
    expect(beats).toEqual([1.25, 1.75, 2.25, 2.75]);
  });

  it('splits, deletes, merges, and maps video clip segments cleanly', () => {
    const initial = [{ start: 2, end: 18 }];
    const split1 = splitSegmentsAt(initial, 7.5);
    expect(split1).toEqual([
      { start: 2, end: 7.5 },
      { start: 7.5, end: 18 },
    ]);
    // Too close to edge returns null
    expect(splitSegmentsAt(initial, 2.1)).toBeNull();

    const split2 = splitSegmentsAt(split1!, 12);
    expect(split2).toEqual([
      { start: 2, end: 7.5 },
      { start: 7.5, end: 12 },
      { start: 12, end: 18 },
    ]);

    // Delete middle segment [7.5, 12]
    const withGap = deleteSegmentAt(split2!, 1)!;
    expect(withGap).toEqual([
      { start: 2, end: 7.5 },
      { start: 12, end: 18 },
    ]);
    expect(nextSegmentJump(withGap, 7.5)).toBe(12);
    expect(nextSegmentJump(withGap, 9.2)).toBe(12);
    expect(nextSegmentJump(withGap, 4.0)).toBeNull();

    // Bidirectional mapping skips the removed gap cleanly
    expect(sourceToOutTime(withGap, 5, 1)).toBeCloseTo(3, 4);
    expect(sourceToOutTime(withGap, 14, 1)).toBeCloseTo(7.5, 4);
    expect(outToSourceTime(withGap, 3, 1)).toBeCloseTo(5, 4);
    expect(outToSourceTime(withGap, 7.5, 1)).toBeCloseTo(14, 4);

    // Merging rejoins seamlessly
    expect(mergeSegmentsAt(withGap, 0)).toEqual([{ start: 2, end: 18 }]);
    // Cannot delete the last remaining segment
    expect(deleteSegmentAt([{ start: 2, end: 18 }], 0)).toBeNull();
  });
});
