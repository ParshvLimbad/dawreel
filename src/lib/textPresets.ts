import { readStorage, writeStorage } from './format';
import type { TextLayer } from '../types/project';

export interface TextPreset {
  id: string;
  name: string;
  builtin?: boolean;
  style: Omit<TextLayer, 'text' | 'x' | 'y' | 'from' | 'to'>;
}

const STORAGE_KEY = 'dawreel.textPresets';

export const BUILTIN_PRESETS: readonly TextPreset[] = [
  {
    id: 'builtin-clean-hook',
    name: 'Clean Hook',
    builtin: true,
    style: {
      style: 'Outline',
      font: 'DM Sans',
      weight: 800,
      color: '#ffffff',
      strokeColor: '#000000',
      strokeW: 0.2,
      size: 84,
      move: 'Pop',
      shadow: true,
      shadowColor: '#000000',
      shadowBlur: 18,
      shadowX: 0,
      shadowY: 6,
    },
  },
  {
    id: 'builtin-dark-pill',
    name: 'Dark Box',
    builtin: true,
    style: {
      style: 'Dark box',
      font: 'DM Sans',
      weight: 700,
      color: '#edf0e6',
      boxColor: '#10130f',
      boxRadius: 16,
      pad: 28,
      size: 72,
      move: 'Slide',
      shadow: true,
      shadowColor: '#000000',
      shadowBlur: 24,
      shadowX: 0,
      shadowY: 8,
    },
  },
  {
    id: 'builtin-key-pop',
    name: 'Lime Box',
    builtin: true,
    style: {
      style: 'Light box',
      font: 'DM Sans',
      weight: 800,
      color: '#14180a',
      boxColor: '#d4f94e',
      boxRadius: 14,
      pad: 28,
      size: 74,
      move: 'Pop',
      shadow: true,
      shadowColor: '#000000',
      shadowBlur: 20,
      shadowX: 0,
      shadowY: 6,
    },
  },
  {
    id: 'builtin-soft-plain',
    name: 'Soft Shadow',
    builtin: true,
    style: {
      style: 'Plain',
      font: 'DM Sans',
      weight: 700,
      color: '#ffffff',
      size: 80,
      move: 'Fade',
      shadow: true,
      shadowColor: '#000000',
      shadowBlur: 22,
      shadowX: 0,
      shadowY: 6,
    },
  },
];

export function extractTextStyle(item: TextLayer): TextPreset['style'] {
  const { text: _t, x: _x, y: _y, from: _f, to: _to, ...style } = item;
  return JSON.parse(JSON.stringify(style)) as TextPreset['style'];
}

export function loadUserPresets(): TextPreset[] {
  const raw = readStorage(STORAGE_KEY, '');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is TextPreset =>
        Boolean(p) &&
        typeof p === 'object' &&
        typeof (p as TextPreset).id === 'string' &&
        typeof (p as TextPreset).name === 'string' &&
        typeof (p as TextPreset).style === 'object',
    );
  } catch {
    return [];
  }
}

export function getAllPresets(): TextPreset[] {
  return [...BUILTIN_PRESETS, ...loadUserPresets()];
}

export function saveUserPreset(name: string, item: TextLayer): TextPreset[] {
  const trimmed = name.trim();
  if (!trimmed) return loadUserPresets();
  const next: TextPreset = {
    id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    style: extractTextStyle(item),
  };
  const updated = [next, ...loadUserPresets()];
  writeStorage(STORAGE_KEY, JSON.stringify(updated));
  return updated;
}

export function deleteUserPreset(id: string): TextPreset[] {
  const updated = loadUserPresets().filter((p) => p.id !== id);
  writeStorage(STORAGE_KEY, JSON.stringify(updated));
  return updated;
}
