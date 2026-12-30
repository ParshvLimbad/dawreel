import { describe, expect, it } from 'vitest';
import { LINE_FPS, sanitizeLine } from '../engine/follow';

describe('sanitizeLine', () => {
  it('drops right-to-left scrolling clip edges and holds the real playhead', () => {
    const line: number[] = [];
    // Real stationary playhead at 0.488 for 10 seconds
    for (let i = 0; i < LINE_FPS * 10; i++) line.push(0.488);
    // Fake scrolling clip edge drifting right-to-left (0.89 -> 0.35 over 6s)
    for (let i = 0; i < LINE_FPS * 6; i++) {
      line.push(0.89 - (0.54 * i) / (LINE_FPS * 6));
    }
    // Back to real playhead at 0.488 for 4 seconds
    for (let i = 0; i < LINE_FPS * 4; i++) line.push(0.488);

    const cleaned = sanitizeLine(line);
    expect(Math.max(...cleaned)).toBeCloseTo(0.488, 3);
    expect(Math.min(...cleaned)).toBeCloseTo(0.488, 3);
  });

  it('preserves a valid left-to-right moving playhead', () => {
    const line: number[] = [];
    // Moving left to right from 0.2 to 0.7 over 10 seconds
    for (let i = 0; i < LINE_FPS * 10; i++) {
      line.push(0.2 + (0.5 * i) / (LINE_FPS * 10));
    }
    const cleaned = sanitizeLine(line);
    expect(cleaned[0]).toBeCloseTo(0.2, 3);
    expect(cleaned[cleaned.length - 1]).toBeCloseTo(0.7, 2);
  });

  // Most DAWs jump a page when the playhead leaves the screen. Where a take starts or ends must not matter.
  const paging = (startAt: number, page: number, seconds: number) =>
    Array.from({ length: Math.round(seconds * LINE_FPS) }, (_, i) => 0.1 + (0.8 * ((startAt + i / LINE_FPS) % page)) / page);
  it.each([
    ['starts just before a page jump', 6.8, 8, 12],
    ['ends just after a page jump', 0, 8, 9.2],
    ['whole pages', 0, 8, 16],
    ['short pages', 3, 4, 12],
    ['pages shorter than 1.5 s', 0.4, 1.2, 10],
    ['starts and ends in short pieces', 7, 8, 10],
  ])('keeps a page-jumping playhead: %s', (_name, startAt, page, seconds) => {
    const line = paging(startAt, page, seconds);
    expect(sanitizeLine(line.slice())).toEqual(line);
  });

  it('leaves a cleaned line alone when a reel is opened again', () => {
    const line = [...Array<number>(180).fill(0.48), ...Array<number>(15).fill(0.85), ...Array<number>(180).fill(0.48)];
    const once = sanitizeLine(line);
    expect(sanitizeLine(once.slice())).toEqual(once);
  });

  it('drops brief false jumps far from the main playhead', () => {
    const line: number[] = [];
    for (let i = 0; i < LINE_FPS * 6; i++) line.push(0.48);
    // Short 0.5s false jump to 0.85
    for (let i = 0; i < 15; i++) line.push(0.85);
    for (let i = 0; i < LINE_FPS * 6; i++) line.push(0.48);

    const cleaned = sanitizeLine(line);
    expect(Math.max(...cleaned)).toBeCloseTo(0.48, 3);
  });
});
