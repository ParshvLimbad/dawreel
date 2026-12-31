// Snapping on the timeline. Everything lands on a whole frame, or exactly on something worth lining up with.

/** The start of the frame nearest to t. */
export const toFrame = (t: number, fps: number): number => Math.round(t * fps) / fps;

/** Text times are kept in milliseconds, rounded down so a text never shows one frame too long. */
export const toMs = (t: number): number => Math.floor(t * 1000 + 1e-3) / 1000;

export function nearestBeat(t: number, bpm: number, phase: number): number {
  const beat = 60 / bpm;
  return phase + Math.round((t - phase) / beat) * beat;
}

export interface TimeSnapInput {
  fps: number;
  /** Times to line up with. */
  targets?: number[];
  /** How close, in seconds, a target has to be to pull. */
  within?: number;
  beat?: { bpm: number; phase: number } | null;
}

/** hit is the time of the target it landed on, or null when it only went to the nearest frame. */
export function snapTime(t: number, { fps, targets = [], within = 0, beat }: TimeSnapInput): { t: number; hit: number | null } {
  let hit: number | null = null;
  for (const target of beat?.bpm ? [...targets, nearestBeat(t, beat.bpm, beat.phase)] : targets) {
    const off = Math.abs(target - t);
    if (off <= within && (hit === null || off < Math.abs(hit - t))) hit = target;
  }
  return hit === null ? { t: toFrame(t, fps), hit } : { t: hit, hit };
}
