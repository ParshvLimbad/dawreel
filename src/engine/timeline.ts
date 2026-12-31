// Pure timeline calculations for ticks, snapping, slipping, splitting, and edit-point navigation.
// Zero React imports so it stays fast and directly testable in Vitest.
import { clamp } from '../lib/format';
import type { ClipSegment, EditState, StripCut } from '../types/project';

export function activeSegments(
  edit: Pick<EditState, 'start' | 'end' | 'segments'>,
): ClipSegment[] {
  if (edit.segments && edit.segments.length > 0) {
    const clean = edit.segments.filter((s) => s.end > s.start + 0.01);
    if (clean.length > 0) return clean;
  }
  return [{ start: edit.start, end: edit.end }];
}

export function totalSourceLength(segments: ClipSegment[]): number {
  let sum = 0;
  for (const s of segments) sum += Math.max(0, s.end - s.start);
  return sum;
}

export function splitSegmentsAt(
  segments: ClipSegment[],
  cutTime: number,
  minLen = 0.25,
): ClipSegment[] | null {
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (cutTime >= seg.start + minLen && cutTime <= seg.end - minLen) {
      const cut = Math.round(cutTime * 100) / 100;
      const next = [...segments];
      next.splice(i, 1, { start: seg.start, end: cut }, { start: cut, end: seg.end });
      return next;
    }
  }
  return null;
}

export function deleteSegmentAt(
  segments: ClipSegment[],
  idx: number,
): ClipSegment[] | null {
  if (segments.length <= 1 || idx < 0 || idx >= segments.length) return null;
  const next = segments.filter((_, i) => i !== idx);
  return next.length > 0 ? next : null;
}

export function mergeSegmentsAt(
  segments: ClipSegment[],
  idx: number,
): ClipSegment[] | null {
  if (idx < 0 || idx >= segments.length - 1) return null;
  const a = segments[idx];
  const b = segments[idx + 1];
  const next = [...segments];
  next.splice(idx, 2, { start: a.start, end: b.end });
  return next;
}

/**
 * If `t` lies inside a removed gap between kept segments, return the next kept segment's start.
 */
export function nextSegmentJump(segments: ClipSegment[], t: number): number | null {
  for (let i = 0; i < segments.length - 1; i++) {
    const end = segments[i].end;
    const nextStart = segments[i + 1].start;
    if (nextStart > end + 0.01 && t >= end - 0.015 && t < nextStart - 0.01) {
      return nextStart;
    }
  }
  return null;
}

export function sourceToOutTime(
  segments: ClipSegment[],
  sourceT: number,
  speed = 1,
): number {
  const sp = speed || 1;
  let acc = 0;
  for (const s of segments) {
    if (sourceT <= s.start) return acc / sp;
    if (sourceT <= s.end) return (acc + (sourceT - s.start)) / sp;
    acc += Math.max(0, s.end - s.start);
  }
  return acc / sp;
}

export function outToSourceTime(
  segments: ClipSegment[],
  outT: number,
  speed = 1,
): number {
  if (segments.length === 0) return 0;
  const sp = speed || 1;
  let remaining = Math.max(0, outT * sp);
  for (const s of segments) {
    const len = Math.max(0, s.end - s.start);
    if (remaining <= len) return s.start + remaining;
    remaining -= len;
  }
  return segments[segments.length - 1].end;
}

export type TimelineSnapKind = 'playhead' | 'trim' | 'text' | 'cut' | 'beat' | 'edge';

export interface TimelineSnapTarget {
  time: number;
  kind: TimelineSnapKind;
}

const SNAP_PRIORITY: Record<TimelineSnapKind, number> = {
  playhead: 0,
  trim: 1,
  text: 2,
  cut: 3,
  edge: 4,
  beat: 5,
};

export function pickTickStep(visibleDuration: number): { major: number; minor: number } {
  if (visibleDuration <= 2.5) return { major: 0.5, minor: 0.1 };
  if (visibleDuration <= 5) return { major: 1, minor: 0.2 };
  if (visibleDuration <= 12) return { major: 1, minor: 0.5 };
  if (visibleDuration <= 25) return { major: 2, minor: 1 };
  if (visibleDuration <= 60) return { major: 5, minor: 1 };
  if (visibleDuration <= 120) return { major: 10, minor: 5 };
  return { major: 30, minor: 10 };
}

export function formatTimecode(seconds: number, decimals = 1): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const m = Math.floor(safe / 60);
  const sec = safe - m * 60;
  if (decimals <= 0) {
    return `${m}:${String(Math.floor(sec)).padStart(2, '0')}`;
  }
  const fixed = sec.toFixed(decimals);
  const pad = 2 + 1 + decimals;
  return `${m}:${fixed.padStart(pad, '0')}`;
}

export function formatDelta(seconds: number): string {
  const abs = Math.round(Math.abs(seconds) * 10) / 10;
  if (abs === 0) return '0.0s';
  return `${seconds > 0 ? '+' : '−'}${abs.toFixed(1)}s`;
}

export function visibleBeats(
  tStart: number,
  tEnd: number,
  duration: number,
  bpm: number,
  phase: number,
  maxCount = 240,
): number[] {
  if (!bpm || bpm < 20 || !Number.isFinite(bpm)) return [];
  const beat = 60 / bpm;
  const lo = Math.max(0, tStart);
  const hi = Math.min(duration, tEnd);
  if (hi <= lo) return [];
  const firstIdx = Math.ceil((lo - phase) / beat);
  const lastIdx = Math.floor((hi - phase) / beat);
  if (lastIdx - firstIdx + 1 > maxCount) return [];
  const out: number[] = [];
  for (let i = firstIdx; i <= lastIdx; i++) {
    const t = phase + i * beat;
    if (t >= lo && t <= hi) out.push(t);
  }
  return out;
}

export interface CollectSnapInput {
  duration: number;
  edit: Pick<EditState, 'start' | 'end' | 'segments' | 'speed' | 'bpm' | 'phase' | 'snap' | 'texts'>;
  currentTime: number;
  cuts?: StripCut[] | null;
  excludeTextIdx?: number;
  includePlayhead?: boolean;
  includeTrim?: boolean;
  includeBeats?: boolean;
}

export function collectSnapTargets({
  duration,
  edit,
  currentTime,
  cuts,
  excludeTextIdx = -1,
  includePlayhead = true,
  includeTrim = true,
  includeBeats = edit.snap,
}: CollectSnapInput): TimelineSnapTarget[] {
  const targets: TimelineSnapTarget[] = [
    { time: 0, kind: 'edge' },
    { time: duration, kind: 'edge' },
  ];

  if (includePlayhead) {
    targets.push({ time: clamp(currentTime, 0, duration), kind: 'playhead' });
  }
  if (includeTrim) {
    targets.push(
      { time: clamp(edit.start, 0, duration), kind: 'trim' },
      { time: clamp(edit.end, 0, duration), kind: 'trim' },
    );
  }
  if (edit.segments && edit.segments.length > 1) {
    for (const seg of edit.segments) {
      if (seg.start > edit.start + 0.01 && seg.start < edit.end - 0.01) {
        targets.push({ time: clamp(seg.start, 0, duration), kind: 'cut' });
      }
      if (seg.end > edit.start + 0.01 && seg.end < edit.end - 0.01) {
        targets.push({ time: clamp(seg.end, 0, duration), kind: 'cut' });
      }
    }
  }
  if (cuts && cuts.length > 1) {
    for (let i = 1; i < cuts.length; i++) {
      const t = cuts[i].t;
      if (t > 0 && t < duration) targets.push({ time: t, kind: 'cut' });
    }
  }
  const speed = edit.speed || 1;
  edit.texts.forEach((layer, idx) => {
    if (idx === excludeTextIdx) return;
    const absFrom = clamp(edit.start + (layer.from ?? 0) * speed, 0, duration);
    const absTo =
      layer.to == null ? edit.end : clamp(edit.start + layer.to * speed, absFrom, duration);
    targets.push({ time: absFrom, kind: 'text' }, { time: absTo, kind: 'text' });
  });

  if (includeBeats && edit.bpm > 0) {
    const beat = 60 / edit.bpm;
    const count = Math.floor(duration / beat);
    if (count <= 400) {
      const first = Math.ceil((0 - edit.phase) / beat);
      for (let i = first; i * beat + edit.phase <= duration + 1e-4; i++) {
        const t = edit.phase + i * beat;
        if (t >= 0 && t <= duration) targets.push({ time: t, kind: 'beat' });
      }
    }
  }

  return targets;
}

export function snapTime(
  rawTime: number,
  targets: TimelineSnapTarget[],
  thresholdSec: number,
): { time: number; target: TimelineSnapTarget | null } {
  if (thresholdSec <= 0 || targets.length === 0) return { time: rawTime, target: null };
  let best: TimelineSnapTarget | null = null;
  let bestDist = Infinity;
  for (const cand of targets) {
    const dist = Math.abs(cand.time - rawTime);
    if (dist > thresholdSec) continue;
    const closer = dist < bestDist - 0.002;
    const tieBreak =
      Math.abs(dist - bestDist) <= 0.002 &&
      best !== null &&
      SNAP_PRIORITY[cand.kind] < SNAP_PRIORITY[best.kind];
    if (!best || closer || tieBreak) {
      best = cand;
      bestDist = dist;
    }
  }
  return best ? { time: best.time, target: best } : { time: rawTime, target: null };
}

export function snapRange(
  rawFrom: number,
  len: number,
  minFrom: number,
  maxTo: number,
  targets: TimelineSnapTarget[],
  thresholdSec: number,
): { from: number; target: TimelineSnapTarget | null } {
  const clampedFrom = clamp(rawFrom, minFrom, Math.max(minFrom, maxTo - len));
  if (thresholdSec <= 0 || targets.length === 0) return { from: clampedFrom, target: null };
  const rawTo = clampedFrom + len;
  const leftSnap = snapTime(clampedFrom, targets, thresholdSec);
  const rightSnap = snapTime(rawTo, targets, thresholdSec);
  const leftDist = leftSnap.target ? Math.abs(leftSnap.target.time - clampedFrom) : Infinity;
  const rightDist = rightSnap.target ? Math.abs(rightSnap.target.time - rawTo) : Infinity;

  let chosen: { from: number; target: TimelineSnapTarget } | null = null;
  if (leftSnap.target && rightSnap.target) {
    const pickLeft =
      leftDist < rightDist - 0.002 ||
      (Math.abs(leftDist - rightDist) <= 0.002 &&
        SNAP_PRIORITY[leftSnap.target.kind] <= SNAP_PRIORITY[rightSnap.target.kind]);
    chosen = pickLeft
      ? { from: leftSnap.target.time, target: leftSnap.target }
      : { from: rightSnap.target.time - len, target: rightSnap.target };
  } else if (leftSnap.target) {
    chosen = { from: leftSnap.target.time, target: leftSnap.target };
  } else if (rightSnap.target) {
    chosen = { from: rightSnap.target.time - len, target: rightSnap.target };
  }

  if (!chosen) return { from: clampedFrom, target: null };
  const finalFrom = clamp(chosen.from, minFrom, Math.max(minFrom, maxTo - len));
  const hitEdge =
    Math.abs(finalFrom - chosen.target.time) < 0.005 ||
    Math.abs(finalFrom + len - chosen.target.time) < 0.005;
  return { from: finalFrom, target: hitEdge ? chosen.target : null };
}

export function slipWindow(
  origStart: number,
  origEnd: number,
  deltaSec: number,
  duration: number,
  targets: TimelineSnapTarget[],
  thresholdSec: number,
): { start: number; end: number; target: TimelineSnapTarget | null } {
  const len = Math.max(0.1, origEnd - origStart);
  const snapped = snapRange(origStart + deltaSec, len, 0, duration, targets, thresholdSec);
  return {
    start: snapped.from,
    end: clamp(snapped.from + len, 0, duration),
    target: snapped.target,
  };
}

export function splitTextLayerTiming(
  from: number | undefined,
  to: number | null | undefined,
  relCut: number,
  maxRel: number,
  minLen = 0.2,
): { left: { from: number; to: number }; right: { from: number; to: number | null } } | null {
  const start = Math.max(0, from ?? 0);
  const effectiveEnd = to == null ? Math.max(start, maxRel) : to;
  if (relCut < start + minLen || relCut > effectiveEnd - minLen) return null;
  const cut = Math.round(relCut * 100) / 100;
  return {
    left: { from: Math.round(start * 100) / 100, to: cut },
    right: { from: cut, to: to == null ? null : Math.round(to * 100) / 100 },
  };
}

export function computeJumpTargets(
  duration: number,
  edit: Pick<EditState, 'start' | 'end' | 'segments' | 'speed' | 'texts'>,
  cuts?: StripCut[] | null,
): number[] {
  const raw: number[] = [0, edit.start, edit.end, duration];
  if (edit.segments && edit.segments.length > 1) {
    for (const seg of edit.segments) {
      raw.push(clamp(seg.start, 0, duration), clamp(seg.end, 0, duration));
    }
  }
  const speed = edit.speed || 1;
  for (const layer of edit.texts) {
    const absFrom = clamp(edit.start + (layer.from ?? 0) * speed, 0, duration);
    const absTo =
      layer.to == null ? edit.end : clamp(edit.start + layer.to * speed, absFrom, duration);
    raw.push(absFrom, absTo);
  }
  if (cuts && cuts.length > 1) {
    for (let i = 1; i < cuts.length; i++) raw.push(clamp(cuts[i].t, 0, duration));
  }
  raw.sort((a, b) => a - b);
  const deduped: number[] = [];
  for (const t of raw) {
    if (deduped.length === 0 || t - deduped[deduped.length - 1] > 0.02) {
      deduped.push(t);
    }
  }
  return deduped;
}

export function prevEditPoint(current: number, targets: number[]): number {
  for (let i = targets.length - 1; i >= 0; i--) {
    if (targets[i] < current - 0.03) return targets[i];
  }
  return targets[0] ?? 0;
}

export function nextEditPoint(current: number, targets: number[]): number {
  for (let i = 0; i < targets.length; i++) {
    if (targets[i] > current + 0.03) return targets[i];
  }
  return targets[targets.length - 1] ?? current;
}
