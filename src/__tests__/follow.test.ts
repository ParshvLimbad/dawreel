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
