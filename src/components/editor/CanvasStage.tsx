import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Copy,
  Minus,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { brandBox, measureTextBox, STYLES, textDefaults } from '../../engine/draw';
import { playback } from '../../engine/playback';
import { computeSnap, safeZoneRect } from '../../engine/snap';
import { clamp } from '../../lib/format';
import { cloneEdit, useEditorStore } from '../../store/useEditorStore';
import { useUiStore } from '../../store/useUiStore';
import type {
  EditState,
  RectBox,
  SnapGap,
  SnapGuide,
  TextAlignKey,
  TextLayer,
} from '../../types/project';
import { Tooltip } from '../ui/Tooltip';
import styles from './CanvasStage.module.css';

interface ViewMetrics {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
  cw: number;
  ch: number;
  stageLeft: number;
  stageTop: number;
  stageW: number;
  stageH: number;
}

interface ActiveDrag {
  mode: 'move' | 'size' | 'widthL' | 'widthR';
  idx: number;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  origSize: number;
  origMaxW: number;
  origBoxW: number;
  origBoxH: number;
  beforeSnapshot: EditState;
  draft: TextLayer;
  moved: boolean;
}

export function CanvasStage() {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inlineRef = useRef<HTMLTextAreaElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  const edit = useEditorStore((s) => s.edit);
  const selectedTextIdx = useEditorStore((s) => s.selectedTextIdx);
  const editingTextIdx = useEditorStore((s) => s.editingTextIdx);
  const busy = useEditorStore((s) => s.busy);
  const currentTime = useEditorStore((s) => s.currentTime);
  const snapOn = useUiStore((s) => s.prefs.snapGuides);
  const safeZone = useUiStore((s) => s.prefs.safeZone);

  const [hoverIdx, setHoverIdx] = useState(-1);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [gaps, setGaps] = useState<SnapGap[]>([]);
  const [metricsTick, setMetricsTick] = useState(0);
  const [inlineValue, setInlineValue] = useState('');
  const [styleMenuPos, setStyleMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [toolbarW, setToolbarW] = useState(338);

  const dragRef = useRef<ActiveDrag | null>(null);
  const draftOverrideRef = useRef<{ idx: number; item: TextLayer } | null>(null);
  const editOriginalRef = useRef('');

  useEffect(() => {
    playback.attachCanvas(canvasRef.current);
    return () => playback.attachCanvas(null);
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setMetricsTick((n) => n + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const getMetrics = useCallback((): ViewMetrics | null => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return null;
    const sr = stage.getBoundingClientRect();
    const cw = canvas.width || 1080;
    const ch = canvas.height || 1920;
    const scale = Math.min(sr.width / cw, sr.height / ch);
    const rw = cw * scale;
    const rh = ch * scale;
    return {
      left: (sr.width - rw) / 2,
      top: (sr.height - rh) / 2,
      width: rw,
      height: rh,
      scale,
      cw,
      ch,
      stageLeft: sr.left,
      stageTop: sr.top,
      stageW: sr.width,
      stageH: sr.height,
    };
  }, []);

  const toCanvas = (clientX: number, clientY: number, r: ViewMetrics) => ({
    x: (clientX - r.stageLeft - r.left) / r.scale,
    y: (clientY - r.stageTop - r.top) / r.scale,
  });

  const toScreen = (cx: number, cy: number, r: ViewMetrics) => ({
    x: r.left + cx * r.scale,
    y: r.top + cy * r.scale,
  });

  const getItem = (idx: number, ed: EditState): TextLayer | undefined => {
    if (draftOverrideRef.current?.idx === idx) return draftOverrideRef.current.item;
    return ed.texts[idx];
  };

  const getVisibleTexts = (ed: EditState, t: number) => {
    const rel = (t - ed.start) / ed.speed;
    const out: Array<{ item: TextLayer; i: number }> = [];
    ed.texts.forEach((item, i) => {
      if (rel >= item.from - 1e-3 && (item.to == null || rel < item.to)) {
        out.push({ item, i });
      }
    });
    return out;
  };

  const hitTest = (px: number, py: number, ed: EditState, t: number, ctx: CanvasRenderingContext2D) => {
    const vis = getVisibleTexts(ed, t);
    const cw = canvasRef.current?.width || 1080;
    const ch = canvasRef.current?.height || 1920;
    for (let k = vis.length - 1; k >= 0; k--) {
      const { item, i } = vis[k];
      const m = measureTextBox(ctx, item, cw, ch);
      let lx = px;
      let ly = py;
      if (m.d.rotate) {
        const rad = (-m.d.rotate * Math.PI) / 180;
        const dx = px - m.cx;
        const dy = py - m.cy;
        lx = m.cx + dx * Math.cos(rad) - dy * Math.sin(rad);
        ly = m.cy + dx * Math.sin(rad) + dy * Math.cos(rad);
      }
      const pad = 16;
      if (lx >= m.left - pad && lx <= m.right + pad && ly >= m.top - pad && ly <= m.bottom + pad) {
        return { idx: i, m };
      }
    }
    return null;
  };

  const startInline = useCallback((idx: number) => {
    const st = useEditorStore.getState();
    if (!st.edit || st.busy) return;
    const item = st.edit.texts[idx];
    if (!item) return;
    setStyleMenuPos(null);
    editOriginalRef.current = item.text || '';
    st.setSelectedText(idx);
    st.setEditingText(idx);
    setInlineValue(item.text || '');
    playback.paint();
    requestAnimationFrame(() => {
      const ta = inlineRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, []);

  const finishInline = useCallback((commit: boolean) => {
    const st = useEditorStore.getState();
    const idx = st.editingTextIdx;
    if (idx < 0) return;
    if (st.edit?.texts[idx]) {
      if (commit && inlineValue !== editOriginalRef.current) {
        const before = cloneEdit(st.edit);
        before.texts[idx].text = editOriginalRef.current;
        st.commitTextDrag(idx, { text: inlineValue }, before);
        playback.scheduleSave();
      } else if (!commit) {
        st.updateText(idx, { text: editOriginalRef.current });
      }
    }
    st.setEditingText(-1);
    playback.paint();
  }, [inlineValue]);

  const startDrag = (
    e: React.PointerEvent,
    mode: ActiveDrag['mode'],
    idx: number,
  ) => {
    const st = useEditorStore.getState();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const r = getMetrics();
    if (!st.edit || st.busy || !canvas || !ctx || !r) return;
    const item = st.edit.texts[idx];
    if (!item) return;
    e.stopPropagation();
    e.preventDefault();
    setStyleMenuPos(null);
    const m = measureTextBox(ctx, item, r.cw, r.ch);
    const pt = toCanvas(e.clientX, e.clientY, r);
    const draft = { ...item };
    dragRef.current = {
      mode,
      idx,
      startX: pt.x,
      startY: pt.y,
      origX: m.d.x,
      origY: m.d.y,
      origSize: m.d.size,
      origMaxW: m.d.maxW,
      origBoxW: m.w,
      origBoxH: m.h,
      beforeSnapshot: cloneEdit(st.edit),
      draft,
      moved: false,
    };
    draftOverrideRef.current = { idx, item: draft };
    st.setSelectedText(idx);
    playback.captureBgCache();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const st = useEditorStore.getState();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const r = getMetrics();
    if (!st.edit || !canvas || !ctx || !r) return;

    const pt = toCanvas(e.clientX, e.clientY, r);
    const drag = dragRef.current;
    if (!drag) {
      if (st.editingTextIdx >= 0 || st.busy) {
        if (hoverIdx !== -1) setHoverIdx(-1);
        return;
      }
      const hit = hitTest(pt.x, pt.y, st.edit, st.currentTime, ctx);
      const nextHover = hit ? hit.idx : -1;
      if (nextHover !== hoverIdx) setHoverIdx(nextHover);
      return;
    }

    const dxPx = pt.x - drag.startX;
    const dyPx = pt.y - drag.startY;
    if (Math.hypot(dxPx, dyPx) > 2) drag.moved = true;

    const item = drag.draft;
    if (drag.mode === 'move') {
      item.x = drag.origX + dxPx / r.cw;
      item.y = drag.origY + dyPx / r.ch;
      const m = measureTextBox(ctx, item, r.cw, r.ch);
      const others: RectBox[] = [];
      for (const { item: o, i } of getVisibleTexts(st.edit, st.currentTime)) {
        if (i !== drag.idx) others.push(measureTextBox(ctx, o, r.cw, r.ch));
      }
      const snap = computeSnap({
        box: m,
        canvasW: r.cw,
        canvasH: r.ch,
        others,
        thresholdPx: 12 / r.scale,
        safeZone: safeZoneRect(r.cw, r.ch),
        brandRect: brandBox(
          ctx,
          st.edit.brand,
          r.cw,
          r.ch,
          st.edit.brandFont || 'DM Sans',
          st.edit.brandSize ?? 40,
          st.edit.brandPos || 'top',
        ),
        bypass: !useUiStore.getState().prefs.snapGuides || e.altKey,
      });
      item.x = clamp(item.x + snap.dx / r.cw, 0.02, 0.98);
      item.y = clamp(item.y + snap.dy / r.ch, 0.02, 0.98);
      setGuides(snap.guides);
      setGaps(snap.gaps);
    } else if (drag.mode === 'size') {
      const dist = Math.hypot(drag.origBoxW, drag.origBoxH) || 1;
      const factor = clamp((dist + (dxPx + dyPx) * 0.8) / dist, 0.3, 3.5);
      item.size = Math.round(clamp(drag.origSize * factor, 20, 240));
    } else if (drag.mode === 'widthL' || drag.mode === 'widthR') {
      const dir = drag.mode === 'widthR' ? 1 : -1;
      const d = textDefaults(item);
      const mult = d.align === 'center' ? 2 : 1;
      item.maxW = Math.round(clamp(drag.origMaxW + (dir * dxPx * mult) / r.cw, 0.2, 0.96) * 100) / 100;
    }

    draftOverrideRef.current = { idx: drag.idx, item: { ...item } };
    playback.scheduleDragFrame(drag.idx, { ...item });
    setMetricsTick((n) => n + 1);
  };

  const handlePointerUp = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    draftOverrideRef.current = null;
    playback.clearDragCache();
    setGuides([]);
    setGaps([]);
    if (drag.moved) {
      useEditorStore.getState().commitTextDrag(drag.idx, drag.draft, drag.beforeSnapshot);
      playback.scheduleSave();
    } else {
      playback.paint();
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const st = useEditorStore.getState();
    if (st.editingTextIdx >= 0) {
      finishInline(true);
      return;
    }
    const ctx = canvasRef.current?.getContext('2d');
    const r = getMetrics();
    if (!st.edit || st.busy || !ctx || !r) return;
    const pt = toCanvas(e.clientX, e.clientY, r);
    const hit = hitTest(pt.x, pt.y, st.edit, st.currentTime, ctx);
    if (hit) {
      startDrag(e, 'move', hit.idx);
    } else if (st.selectedTextIdx >= 0) {
      st.setSelectedText(-1);
    }
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent) => {
    const st = useEditorStore.getState();
    const ctx = canvasRef.current?.getContext('2d');
    const r = getMetrics();
    if (!st.edit || st.busy || !ctx || !r) return;
    const pt = toCanvas(e.clientX, e.clientY, r);
    const hit = hitTest(pt.x, pt.y, st.edit, st.currentTime, ctx);
    if (hit) startInline(hit.idx);
    else playback.togglePlay();
  };

  // Close floating style menu when clicking outside
  useEffect(() => {
    if (!styleMenuPos) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element;
      if (!target.closest?.(`[data-style-menu]`)) setStyleMenuPos(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [styleMenuPos]);

  // Trigger inline editing from TextSection "Add text" button
  useEffect(() => {
    if (editingTextIdx >= 0 && edit?.texts[editingTextIdx]) {
      setInlineValue(edit.texts[editingTextIdx].text || '');
      editOriginalRef.current = edit.texts[editingTextIdx].text || '';
      requestAnimationFrame(() => {
        const ta = inlineRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      });
    }
  }, [editingTextIdx]);

  // Compute overlay geometry from current metrics
  void metricsTick;
  const r = getMetrics();
  const ctx = canvasRef.current?.getContext('2d');
  const selItem = edit && selectedTextIdx >= 0 ? getItem(selectedTextIdx, edit) : undefined;
  const selBox = edit && selItem && r && ctx ? measureTextBox(ctx, selItem, r.cw, r.ch) : null;
  const hoverItem =
    edit && hoverIdx >= 0 && hoverIdx !== selectedTextIdx && editingTextIdx < 0
      ? getItem(hoverIdx, edit)
      : undefined;
  const hoverBox = edit && hoverItem && r && ctx ? measureTextBox(ctx, hoverItem, r.cw, r.ch) : null;

  const isSelectedVisible =
    Boolean(edit && selItem) &&
    (() => {
      const rel = (currentTime - edit!.start) / edit!.speed;
      return rel >= selItem!.from - 1e-3 && (selItem!.to == null || rel < selItem!.to);
    })();

  const safeRect = r && safeZone ? safeZoneRect(r.cw, r.ch) : null;

  const renderBox = (b: ReturnType<typeof measureTextBox>, isSelected: boolean) => {
    if (!r) return null;
    const tl = toScreen(b.left, b.top, r);
    const w = b.w * r.scale;
    const h = b.h * r.scale;
    const c = toScreen(b.cx, b.cy, r);
    const transform = b.d.rotate ? `rotate(${b.d.rotate} ${c.x} ${c.y})` : undefined;

    return (
      <g transform={transform}>
        <rect
          x={tl.x}
          y={tl.y}
          width={w}
          height={h}
          fill="none"
          stroke={isSelected ? '#d4f94e' : 'rgba(212,249,78,0.55)'}
          strokeWidth={isSelected ? 1.5 : 1}
          strokeDasharray={isSelected ? undefined : '4 3'}
          rx={3}
        />
        {isSelected && (
          <>
            {(
              [
                [tl.x, tl.y, 'nwse-resize'],
                [tl.x + w, tl.y, 'nesw-resize'],
                [tl.x, tl.y + h, 'nesw-resize'],
                [tl.x + w, tl.y + h, 'nwse-resize'],
              ] as const
            ).map(([cx, cy, cursor], idx) => (
              <circle
                key={idx}
                className={styles.handle}
                cx={cx}
                cy={cy}
                r={5.5}
                fill="#d4f94e"
                stroke="#14180a"
                strokeWidth={1.5}
                style={{ cursor }}
                onPointerDown={(e) => startDrag(e, 'size', selectedTextIdx)}
              />
            ))}
            {(
              [
                [tl.x, 'widthL'],
                [tl.x + w, 'widthR'],
              ] as const
            ).map(([x, mode]) => (
              <rect
                key={mode}
                className={styles.handle}
                x={x - 3}
                y={tl.y + h / 2 - 10}
                width={6}
                height={20}
                rx={3}
                fill="#d4f94e"
                stroke="#14180a"
                strokeWidth={1}
                style={{ cursor: 'ew-resize' }}
                onPointerDown={(e) => startDrag(e, mode, selectedTextIdx)}
              />
            ))}
          </>
        )}
      </g>
    );
  };

  const inlineStyle = (() => {
    if (editingTextIdx < 0 || !edit || !r || !ctx) return undefined;
    const item = edit.texts[editingTextIdx];
    if (!item) return undefined;
    const m = measureTextBox(ctx, item, r.cw, r.ch);
    const isBox = m.d.style.endsWith('box');
    const isLightBox = m.d.style === 'Light box' && !m.d.boxColor;
    const isOutline = m.d.style === 'Outline';
    const fontPx = m.d.size * r.scale;
    const lhPx = m.lh * r.scale;
    const padX = m.padX * r.scale;
    const padY = m.padY * r.scale;
    const maxBoxW = Math.max(m.w, Math.max(m.d.size, r.cw * m.d.maxW) + m.padX * 2);
    const nowrap = m.d.wrap === 'nowrap';
    // Use the canvas wrap width for normal/balance so the textarea never re-wraps a word early.
    const boxW = (nowrap ? m.w : maxBoxW) * r.scale + 4;
    const boxH = Math.max(lhPx, m.h * r.scale) + 4;
    const axScreen = toScreen(m.ax, m.ay, r);
    const topScreen = toScreen(m.left, m.top, r).y;
    const left =
      m.d.align === 'left'
        ? axScreen.x - padX - 2
        : m.d.align === 'right'
          ? axScreen.x + padX - boxW + 2
          : axScreen.x - boxW / 2;
    const strokeCol = m.d.strokeColor || '#000000';
    // Chromium <textarea> ignores paint-order, so -webkit-text-stroke eats into the fill and shrinks glyphs.
    // Render the outline with an 8-way text-shadow instead so font weight & size stay 100% identical.
    const s = Math.max(1, (fontPx * m.d.strokeW) / 2);
    const outlineShadow = isOutline
      ? `${-s}px ${-s}px 0 ${strokeCol}, ${s}px ${-s}px 0 ${strokeCol}, ${-s}px ${s}px 0 ${strokeCol}, ${s}px ${s}px 0 ${strokeCol}, 0 ${-s}px 0 ${strokeCol}, 0 ${s}px 0 ${strokeCol}, ${-s}px 0 0 ${strokeCol}, ${s}px 0 0 ${strokeCol}`
      : undefined;
    const dropShadow = m.d.shadow
      ? `${(m.d.shadowX ?? 0) * r.scale}px ${(m.d.shadowY ?? 6) * r.scale}px ${(m.d.shadowBlur ?? 16) * r.scale}px ${m.d.shadowColor || 'rgba(0,0,0,0.75)'}`
      : isOutline
        ? undefined
        : `0 0 ${Math.round(18 * r.scale)}px rgba(0,0,0,0.6)`;
    const combinedShadow = [outlineShadow, dropShadow].filter(Boolean).join(', ') || undefined;
    return {
      left: `${left}px`,
      top: `${topScreen - 2}px`,
      width: `${boxW}px`,
      height: `${boxH}px`,
      padding: `${padY}px ${padX}px`,
      fontFamily: `"${m.d.font}", sans-serif`,
      fontWeight: m.d.weight,
      fontSize: `${fontPx}px`,
      lineHeight: `${lhPx}px`,
      letterSpacing: '0px',
      textAlign: m.d.align,
      whiteSpace: nowrap ? 'pre' : 'pre-wrap',
      wordBreak: nowrap ? 'normal' : 'normal',
      overflowWrap: nowrap ? 'normal' : 'break-word',
      color: isLightBox && m.d.color.toLowerCase() === '#ffffff' ? '#111111' : m.d.color,
      background: isBox
        ? m.d.boxColor || (isLightBox ? 'rgba(255,255,255,0.92)' : 'rgba(12,14,10,0.86)')
        : 'transparent',
      borderRadius: isBox ? `${Math.round(m.d.boxRadius * r.scale)}px` : '4px',
      textShadow: combinedShadow,
      transform: m.d.rotate ? `rotate(${m.d.rotate}deg)` : undefined,
      transformOrigin: 'center center',
    } as const;
  })();

  const toolbarPos = (() => {
    if (!selBox || !r || !isSelectedVisible || editingTextIdx >= 0 || dragRef.current) return null;
    const tl = toScreen(selBox.left, selBox.top, r);
    const br = toScreen(selBox.right, selBox.bottom, r);
    const tw = toolbarW;
    const th = 36;
    let x = Math.round((tl.x + br.x) / 2 - tw / 2);
    let y = Math.round(tl.y - th - 10);
    if (y < 6) y = Math.round(br.y + 10);
    x = Math.round(clamp(x, 4, Math.max(4, r.stageW - tw - 4)));
    y = Math.round(clamp(y, 4, Math.max(4, r.stageH - th - 4)));
    return { left: x, top: y };
  })();

  // Measure toolbar width stably without causing hover re-render feedback loops.
  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 40) setToolbarW((prev) => (Math.abs(prev - w) > 1 ? w : prev));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [Boolean(selItem), isSelectedVisible, selItem?.style, selItem?.size]);

  const setAlign = (align: TextAlignKey) => {
    if (!edit || selectedTextIdx < 0) return;
    useEditorStore.getState().updateText(selectedTextIdx, { align }, true);
    playback.scheduleSave();
  };

  return (
    <div
      ref={stageRef}
      className={styles.stage}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => {
        if (!dragRef.current) setHoverIdx(-1);
      }}
    >
      <canvas
        ref={canvasRef}
        className={styles.view}
        width={1080}
        height={1920}
        aria-label="Reel preview"
        style={{ cursor: hoverIdx >= 0 ? 'move' : 'default' }}
        onPointerDown={handleCanvasPointerDown}
        onDoubleClick={handleCanvasDoubleClick}
      />

      <svg className={styles.overlay} aria-hidden="true">
        {safeRect && r && (
          <rect
            x={toScreen(safeRect.left, safeRect.top, r).x}
            y={toScreen(safeRect.left, safeRect.top, r).y}
            width={(safeRect.right - safeRect.left) * r.scale}
            height={(safeRect.bottom - safeRect.top) * r.scale}
            fill="none"
            stroke="rgba(91, 224, 168, 0.5)"
            strokeWidth={1}
            strokeDasharray="6 4"
          />
        )}

        {hoverBox && renderBox(hoverBox, false)}
        {selBox && isSelectedVisible && editingTextIdx < 0 && renderBox(selBox, true)}

        {r &&
          guides.map((g, i) => {
            const color =
              g.kind === 'center' ? '#d4f94e' : g.kind === 'safe' || g.kind === 'third' ? '#5be0a8' : '#8c98ff';
            const strokeW = g.kind === 'center' ? 1.5 : 1;
            const dash = g.kind === 'safe' || g.kind === 'third' ? '5 4' : undefined;
            if (g.axis === 'x') {
              const p1 = toScreen(g.pos, g.start, r);
              const p2 = toScreen(g.pos, g.end, r);
              return (
                <g key={i}>
                  <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={color} strokeWidth={strokeW} strokeDasharray={dash} />
                  {g.kind === 'text' && (
                    <>
                      <line x1={p1.x - 4} y1={p1.y} x2={p1.x + 4} y2={p1.y} stroke={color} strokeWidth={1} />
                      <line x1={p2.x - 4} y1={p2.y} x2={p2.x + 4} y2={p2.y} stroke={color} strokeWidth={1} />
                    </>
                  )}
                </g>
              );
            }
            const p1 = toScreen(g.start, g.pos, r);
            const p2 = toScreen(g.end, g.pos, r);
            return (
              <g key={i}>
                <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={color} strokeWidth={strokeW} strokeDasharray={dash} />
                {g.kind === 'text' && (
                  <>
                    <line x1={p1.x} y1={p1.y - 4} x2={p1.x} y2={p1.y + 4} stroke={color} strokeWidth={1} />
                    <line x1={p2.x} y1={p2.y - 4} x2={p2.x} y2={p2.y + 4} stroke={color} strokeWidth={1} />
                  </>
                )}
              </g>
            );
          })}

        {r &&
          gaps.map((gp, i) => {
            const p1 = gp.axis === 'y' ? toScreen(gp.at, gp.from, r) : toScreen(gp.from, gp.at, r);
            const p2 = gp.axis === 'y' ? toScreen(gp.at, gp.to, r) : toScreen(gp.to, gp.at, r);
            const mx = (p1.x + p2.x) / 2;
            const my = (p1.y + p2.y) / 2;
            return (
              <g key={i}>
                <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#8c98ff" strokeWidth={1.5} />
                <rect x={mx - 18} y={my - 9} width={36} height={18} rx={4} fill="#171b15" stroke="#8c98ff" strokeWidth={1} />
                <text
                  x={mx}
                  y={my + 4}
                  textAnchor="middle"
                  fill="#edf0e6"
                  fontSize="10"
                  fontFamily="DM Sans, sans-serif"
                  fontWeight="700"
                >
                  {gp.px}px
                </text>
              </g>
            );
          })}
      </svg>

      {editingTextIdx >= 0 && inlineStyle && (
        <textarea
          ref={inlineRef}
          className={styles.inlineText}
          style={inlineStyle}
          value={inlineValue}
          aria-label="Edit text on canvas"
          onChange={(e) => {
            setInlineValue(e.target.value);
            useEditorStore.getState().updateText(editingTextIdx, { text: e.target.value });
            playback.scheduleSave();
          }}
          onBlur={() => finishInline(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              finishInline(false);
            } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              finishInline(true);
            }
          }}
        />
      )}

      {toolbarPos && selItem && !busy && (
        <div ref={toolbarRef} className={styles.toolbar} style={toolbarPos}>
          <Tooltip label="Edit text (double-click)">
            <button type="button" className={styles.tbBtn} aria-label="Edit text" onClick={() => startInline(selectedTextIdx)}>
              <Pencil size={13} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Align left">
            <button
              type="button"
              className={`${styles.tbBtn} ${(selItem.align || 'center') === 'left' ? styles.tbBtnOn : ''}`}
              aria-label="Align left"
              onClick={() => setAlign('left')}
            >
              <AlignLeft size={14} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Align center">
            <button
              type="button"
              className={`${styles.tbBtn} ${(selItem.align || 'center') === 'center' ? styles.tbBtnOn : ''}`}
              aria-label="Align center"
              onClick={() => setAlign('center')}
            >
              <AlignCenter size={14} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Align right">
            <button
              type="button"
              className={`${styles.tbBtn} ${(selItem.align || 'center') === 'right' ? styles.tbBtnOn : ''}`}
              aria-label="Align right"
              onClick={() => setAlign('right')}
            >
              <AlignRight size={14} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Text style">
            <button
              type="button"
              className={`${styles.tbBtn} ${styles.tbStyle}`}
              aria-label="Text style"
              data-style-menu
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                const rect = e.currentTarget.getBoundingClientRect();
                setStyleMenuPos((p) => (p ? null : { left: rect.left, top: rect.bottom + 4 }));
              }}
            >
              {selItem.style || 'Outline'}
            </button>
          </Tooltip>
          <Tooltip label="Text color">
            <input
              type="color"
              className={styles.tbColor}
              aria-label="Text color"
              value={selItem.color || '#ffffff'}
              onChange={(e) => {
                useEditorStore.getState().updateText(selectedTextIdx, { color: e.target.value }, true);
                playback.scheduleSave();
              }}
            />
          </Tooltip>
          <Tooltip label="Decrease font size">
            <button
              type="button"
              className={styles.tbBtn}
              aria-label="Decrease size"
              onClick={() => {
                useEditorStore
                  .getState()
                  .updateText(selectedTextIdx, { size: clamp((selItem.size ?? 84) - 6, 20, 240) }, true);
                playback.scheduleSave();
              }}
            >
              <Minus size={12} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </Tooltip>
          <span className={styles.tbSize}>{Math.round(selItem.size ?? 84)}</span>
          <Tooltip label="Increase font size">
            <button
              type="button"
              className={styles.tbBtn}
              aria-label="Increase size"
              onClick={() => {
                useEditorStore
                  .getState()
                  .updateText(selectedTextIdx, { size: clamp((selItem.size ?? 84) + 6, 20, 240) }, true);
                playback.scheduleSave();
              }}
            >
              <Plus size={12} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Duplicate (Ctrl+D)">
            <button
              type="button"
              className={styles.tbBtn}
              aria-label="Duplicate text"
              onClick={() => {
                useEditorStore.getState().duplicateText(selectedTextIdx);
                playback.scheduleSave();
              }}
            >
              <Copy size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Delete (Del)">
            <button
              type="button"
              className={styles.tbBtn}
              aria-label="Delete text"
              onClick={() => {
                useEditorStore.getState().deleteText(selectedTextIdx);
                playback.scheduleSave();
              }}
            >
              <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      )}

      {styleMenuPos && selItem && (
        <div
          className={styles.styleMenu}
          style={{ left: styleMenuPos.left, top: styleMenuPos.top }}
          data-style-menu
        >
          {STYLES.map((st) => {
            const on = (selItem.style || 'Outline') === st;
            return (
              <button
                key={st}
                type="button"
                className={`${styles.styleOpt} ${on ? styles.styleOptOn : ''}`}
                onClick={() => {
                  useEditorStore.getState().updateText(selectedTextIdx, { style: st }, true);
                  setStyleMenuPos(null);
                  playback.scheduleSave();
                }}
              >
                {st}
              </button>
            );
          })}
        </div>
      )}

      {/* Keep snapOn referenced so toggling re-renders cleanly */}
      <span hidden>{String(snapOn)}</span>
    </div>
  );
}
