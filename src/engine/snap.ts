// Pure snapping engine for canvas guides and text-to-text alignment.
// All coordinates and thresholds are in canvas pixels.
import type { RectBox, SnapGap, SnapGuide, SnapResult } from '../types/project';

type SnapKind = SnapGuide['kind'];

interface SnapCandidate {
  delta: number;
  pos: number;
  start: number;
  end: number;
  kind: SnapKind;
  noLine?: boolean;
  gaps?: SnapGap[];
}

const PRIORITY: Record<SnapKind, number> = {
  center: 0,
  text: 1,
  gap: 1,
  element: 2,
  safe: 3,
  edge: 4,
};

export interface SafeZone {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The box around a text that is turned, so its corners line up instead of where they would be unturned. */
export function turnedBox(b: RectBox, degrees = 0): RectBox {
  if (!degrees) return b;
  const a = (degrees * Math.PI) / 180;
  const w = Math.abs(b.w * Math.cos(a)) + Math.abs(b.h * Math.sin(a));
  const h = Math.abs(b.w * Math.sin(a)) + Math.abs(b.h * Math.cos(a));
  return { cx: b.cx, cy: b.cy, w, h, left: b.cx - w / 2, right: b.cx + w / 2, top: b.cy - h / 2, bottom: b.cy + h / 2 };
}

export function safeZoneRect(w: number, h: number): SafeZone {
  if (h / w > 1.5) return { left: w * 0.06, right: w * 0.86, top: h * 0.1, bottom: h * 0.78 };
  return { left: w * 0.06, right: w * 0.94, top: h * 0.06, bottom: h * 0.94 };
}

function bestSnap(candidates: SnapCandidate[], threshold: number): SnapCandidate | null {
  let best: SnapCandidate | null = null;
  for (const c of candidates) {
    const dist = Math.abs(c.delta);
    if (dist > threshold) continue;
    if (
      !best ||
      dist < Math.abs(best.delta) - 0.5 ||
      (Math.abs(dist - Math.abs(best.delta)) <= 0.5 && PRIORITY[c.kind] < PRIORITY[best.kind])
    ) {
      best = c;
    }
  }
  return best;
}

export interface ComputeSnapInput {
  box: RectBox;
  canvasW: number;
  canvasH: number;
  others?: RectBox[];
  thresholdPx?: number;
  safeZone?: SafeZone | null;
  brandRect?: RectBox | null;
  bypass?: boolean;
}

export function computeSnap({
  box,
  canvasW,
  canvasH,
  others = [],
  thresholdPx = 12,
  safeZone = null,
  brandRect = null,
  bypass = false,
}: ComputeSnapInput): SnapResult {
  if (bypass) return { dx: 0, dy: 0, guides: [], gaps: [] };

  const xCands: SnapCandidate[] = [
    { delta: canvasW / 2 - box.cx, pos: canvasW / 2, start: 0, end: canvasH, kind: 'center' },
    { delta: 0 - box.left, pos: 0, start: 0, end: canvasH, kind: 'edge' },
    { delta: canvasW - box.right, pos: canvasW, start: 0, end: canvasH, kind: 'edge' },
  ];
  const yCands: SnapCandidate[] = [
    { delta: canvasH / 2 - box.cy, pos: canvasH / 2, start: 0, end: canvasW, kind: 'center' },
    { delta: 0 - box.top, pos: 0, start: 0, end: canvasW, kind: 'edge' },
    { delta: canvasH - box.bottom, pos: canvasH, start: 0, end: canvasW, kind: 'edge' },
  ];

  if (safeZone) {
    xCands.push(
      { delta: safeZone.left - box.left, pos: safeZone.left, start: safeZone.top, end: safeZone.bottom, kind: 'safe' },
      { delta: safeZone.right - box.right, pos: safeZone.right, start: safeZone.top, end: safeZone.bottom, kind: 'safe' },
    );
    yCands.push(
      { delta: safeZone.top - box.top, pos: safeZone.top, start: safeZone.left, end: safeZone.right, kind: 'safe' },
      { delta: safeZone.bottom - box.bottom, pos: safeZone.bottom, start: safeZone.left, end: safeZone.right, kind: 'safe' },
    );
  }

  if (brandRect) {
    const startY = Math.min(box.top, brandRect.top);
    const endY = Math.max(box.bottom, brandRect.bottom);
    const startX = Math.min(box.left, brandRect.left);
    const endX = Math.max(box.right, brandRect.right);
    xCands.push(
      { delta: brandRect.cx - box.cx, pos: brandRect.cx, start: startY, end: endY, kind: 'element' },
      { delta: brandRect.left - box.left, pos: brandRect.left, start: startY, end: endY, kind: 'element' },
      { delta: brandRect.right - box.right, pos: brandRect.right, start: startY, end: endY, kind: 'element' },
    );
    yCands.push(
      { delta: brandRect.top - box.bottom, pos: brandRect.top, start: startX, end: endX, kind: 'element' },
      { delta: brandRect.bottom - box.top, pos: brandRect.bottom, start: startX, end: endX, kind: 'element' },
      { delta: brandRect.cy - box.cy, pos: brandRect.cy, start: startX, end: endX, kind: 'element' },
    );
  }

  for (const o of others) {
    const sy = Math.min(box.top, o.top);
    const ey = Math.max(box.bottom, o.bottom);
    const sx = Math.min(box.left, o.left);
    const ex = Math.max(box.right, o.right);
    xCands.push(
      { delta: o.left - box.left, pos: o.left, start: sy, end: ey, kind: 'text' },
      { delta: o.cx - box.cx, pos: o.cx, start: sy, end: ey, kind: 'text' },
      { delta: o.right - box.right, pos: o.right, start: sy, end: ey, kind: 'text' },
      { delta: o.right - box.left, pos: o.right, start: sy, end: ey, kind: 'text' },
      { delta: o.left - box.right, pos: o.left, start: sy, end: ey, kind: 'text' },
    );
    yCands.push(
      { delta: o.top - box.top, pos: o.top, start: sx, end: ex, kind: 'text' },
      { delta: o.cy - box.cy, pos: o.cy, start: sx, end: ex, kind: 'text' },
      { delta: o.bottom - box.bottom, pos: o.bottom, start: sx, end: ex, kind: 'text' },
      { delta: o.bottom - box.top, pos: o.bottom, start: sx, end: ex, kind: 'text' },
      { delta: o.top - box.bottom, pos: o.top, start: sx, end: ex, kind: 'text' },
    );
  }

  if (others.length >= 2) {
    for (let i = 0; i < others.length; i++) {
      for (let j = i + 1; j < others.length; j++) {
        const a = others[i];
        const b = others[j];
        const [topO, botO] = a.cy < b.cy ? [a, b] : [b, a];
        const spanY = botO.top - topO.bottom;
        if (spanY > box.h + 4) {
          const targetCy = topO.bottom + spanY / 2;
          const gap = Math.round((spanY - box.h) / 2);
          const at =
            Math.max(topO.left, botO.left, box.left) < Math.min(topO.right, botO.right, box.right)
              ? (Math.max(topO.left, botO.left, box.left) + Math.min(topO.right, botO.right, box.right)) / 2
              : box.cx;
          yCands.push({
            delta: targetCy - box.cy,
            pos: targetCy,
            start: 0,
            end: 0,
            kind: 'gap',
            noLine: true,
            gaps: [
              { axis: 'y', from: topO.bottom, to: targetCy - box.h / 2, at, px: gap },
              { axis: 'y', from: targetCy + box.h / 2, to: botO.top, at, px: gap },
            ],
          });
        }
        const [leftO, rightO] = a.cx < b.cx ? [a, b] : [b, a];
        const spanX = rightO.left - leftO.right;
        if (spanX > box.w + 4) {
          const targetCx = leftO.right + spanX / 2;
          const gap = Math.round((spanX - box.w) / 2);
          const at = box.cy;
          xCands.push({
            delta: targetCx - box.cx,
            pos: targetCx,
            start: 0,
            end: 0,
            kind: 'gap',
            noLine: true,
            gaps: [
              { axis: 'x', from: leftO.right, to: targetCx - box.w / 2, at, px: gap },
              { axis: 'x', from: targetCx + box.w / 2, to: rightO.left, at, px: gap },
            ],
          });
        }
      }
    }
  }

  const sx = bestSnap(xCands, thresholdPx);
  const sy = bestSnap(yCands, thresholdPx);
  const guides: SnapGuide[] = [];
  const gaps: SnapGap[] = [];
  if (sx) {
    if (!sx.noLine) guides.push({ axis: 'x', pos: sx.pos, start: sx.start, end: sx.end, kind: sx.kind });
    if (sx.gaps) gaps.push(...sx.gaps);
  }
  if (sy) {
    if (!sy.noLine) guides.push({ axis: 'y', pos: sy.pos, start: sy.start, end: sy.end, kind: sy.kind });
    if (sy.gaps) gaps.push(...sy.gaps);
  }
  return { dx: sx ? sx.delta : 0, dy: sy ? sy.delta : 0, guides, gaps };
}
