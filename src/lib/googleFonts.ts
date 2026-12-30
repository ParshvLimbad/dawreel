import { readStorage, writeStorage } from './format';

export interface FontEntry {
  family: string;
  category: string;
  id?: string;
  weights?: number[];
  local?: boolean;
}

const CATALOG_KEY = 'dawreel.googleFonts.catalog.v2';
const CATALOG_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CSS_PREFIX = 'dawreel.googleFonts.css.';
const RECENT_KEY = 'dawreel.googleFonts.recent';

export const SYSTEM_FONTS: readonly FontEntry[] = [
  { family: 'DM Sans', category: 'local', local: true },
  { family: 'Segoe UI', category: 'system', local: true },
  { family: 'Impact', category: 'system', local: true },
  { family: 'Georgia', category: 'serif', local: true },
  { family: 'Consolas', category: 'mono', local: true },
];

const FALLBACK_GOOGLE_FONTS: readonly FontEntry[] = [
  ['Inter', 'sans-serif', [400, 500, 600, 700, 800]],
  ['Roboto', 'sans-serif', [400, 500, 700, 900]],
  ['Open Sans', 'sans-serif', [400, 600, 700, 800]],
  ['Montserrat', 'sans-serif', [400, 600, 700, 800]],
  ['Poppins', 'sans-serif', [400, 600, 700, 800]],
  ['Lato', 'sans-serif', [400, 700, 900]],
  ['Oswald', 'sans-serif', [400, 600, 700]],
  ['Raleway', 'sans-serif', [400, 600, 700, 800]],
  ['Nunito', 'sans-serif', [400, 600, 700, 800]],
  ['Playfair Display', 'serif', [400, 600, 700, 800]],
  ['Merriweather', 'serif', [400, 700, 900]],
  ['Lora', 'serif', [400, 600, 700]],
  ['Bitter', 'serif', [400, 600, 700, 800]],
  ['Instrument Serif', 'serif', [400]],
  ['Fraunces', 'serif', [400, 600, 700, 800]],
  ['Cormorant Garamond', 'serif', [400, 600, 700]],
  ['Bebas Neue', 'display', [400]],
  ['Anton', 'sans-serif', [400]],
  ['Archivo Black', 'sans-serif', [400]],
  ['Space Grotesk', 'sans-serif', [400, 600, 700]],
  ['Plus Jakarta Sans', 'sans-serif', [400, 600, 700, 800]],
  ['Outfit', 'sans-serif', [400, 600, 700, 800]],
  ['Syne', 'sans-serif', [400, 600, 700, 800]],
  ['Bricolage Grotesque', 'sans-serif', [400, 600, 700, 800]],
  ['Sora', 'sans-serif', [400, 600, 700, 800]],
  ['Manrope', 'sans-serif', [400, 600, 700, 800]],
  ['Work Sans', 'sans-serif', [400, 600, 700, 800]],
  ['Rubik', 'sans-serif', [400, 600, 700, 800]],
  ['Barlow Condensed', 'sans-serif', [400, 600, 700, 800]],
  ['Space Mono', 'monospace', [400, 700]],
  ['JetBrains Mono', 'monospace', [400, 600, 700, 800]],
  ['IBM Plex Mono', 'monospace', [400, 600, 700]],
  ['Fira Code', 'monospace', [400, 600, 700]],
  ['Permanent Marker', 'handwriting', [400]],
  ['Bangers', 'display', [400]],
  ['Pacifico', 'handwriting', [400]],
  ['Lobster', 'display', [400]],
  ['Caveat', 'handwriting', [400, 600, 700]],
  ['Righteous', 'display', [400]],
  ['Press Start 2P', 'display', [400]],
  ['Titan One', 'display', [400]],
  ['Luckiest Guy', 'display', [400]],
  ['Fugaz One', 'display', [400]],
].map(([family, category, weights]) => ({
  family: family as string,
  category: category as string,
  weights: weights as number[],
  id: (family as string).toLowerCase().replace(/\s+/g, '-'),
}));

const loadedFamilies = new Set<string>(SYSTEM_FONTS.map((f) => f.family));
const previewRequested = new Set<string>(SYSTEM_FONTS.map((f) => f.family));
const loadingPromises = new Map<string, Promise<boolean>>();
const metaMap = new Map<string, FontEntry>();

function indexCatalog(list: readonly FontEntry[]): void {
  for (const f of list) metaMap.set(f.family.toLowerCase(), f);
}
indexCatalog(FALLBACK_GOOGLE_FONTS);

interface CachedCatalog {
  ts: number;
  fonts: FontEntry[];
}

export function getCachedCatalog(): FontEntry[] {
  const raw = readStorage(CATALOG_KEY, '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as CachedCatalog;
      if (Array.isArray(parsed.fonts) && parsed.fonts.length > 0) {
        indexCatalog(parsed.fonts);
        return parsed.fonts;
      }
    } catch {
      // Ignore corrupt cache.
    }
  }
  return [...FALLBACK_GOOGLE_FONTS];
}

export async function fetchGoogleFontCatalog(): Promise<FontEntry[]> {
  const raw = readStorage(CATALOG_KEY, '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as CachedCatalog;
      if (Array.isArray(parsed.fonts) && parsed.fonts.length > 0 && Date.now() - parsed.ts < CATALOG_TTL_MS) {
        indexCatalog(parsed.fonts);
        return parsed.fonts;
      }
    } catch {
      // Refetch.
    }
  }

  try {
    const res = await fetch('https://api.fontsource.org/v1/fonts', {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error('Catalog fetch failed');
    const data = (await res.json()) as Array<{
      id?: string;
      family?: string;
      category?: string;
      type?: string;
      weights?: number[];
    }>;
    const seen = new Set<string>(SYSTEM_FONTS.map((f) => f.family.toLowerCase()));
    const list: FontEntry[] = [];
    for (const item of data) {
      if (!item.family || item.type !== 'google') continue;
      const key = item.family.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        id: item.id,
        family: item.family,
        category: item.category || 'sans-serif',
        weights: Array.isArray(item.weights) && item.weights.length > 0 ? item.weights : [400],
      });
    }
    if (list.length > 0) {
      indexCatalog(list);
      writeStorage(CATALOG_KEY, JSON.stringify({ ts: Date.now(), fonts: list } satisfies CachedCatalog));
      return list;
    }
  } catch {
    // Offline fallback stays silent and usable.
  }
  return getCachedCatalog();
}

export function getRecentFonts(): string[] {
  try {
    const raw = readStorage(RECENT_KEY, '');
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function recordRecentFont(family: string): void {
  const next = [family, ...getRecentFonts().filter((f) => f !== family)].slice(0, 8);
  writeStorage(RECENT_KEY, JSON.stringify(next));
}

function injectFontCss(id: string, css: string): void {
  const existing = document.getElementById(id);
  if (existing) {
    existing.textContent = css;
    return;
  }
  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}

export function isFontLoaded(family: string): boolean {
  return loadedFamilies.has(family);
}

export function getCachedFontCount(): number {
  try {
    let count = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CSS_PREFIX)) count++;
    }
    return count;
  } catch {
    return 0;
  }
}

const PREVIEW_PREFIX = 'dawreel.googleFonts.preview.';
const FONT_CACHE_NAME = 'dawreel-font-assets-v1';

async function cacheFontUrlsInCss(css: string): Promise<string> {
  if (typeof caches === 'undefined') return css;
  const urls = [...new Set([...css.matchAll(/url\((['"]?)(https:\/\/[^'")]+)\1\)/g)].map((m) => m[2]))];
  if (urls.length === 0) return css;
  try {
    const cache = await caches.open(FONT_CACHE_NAME);
    const replacements = new Map<string, string>();
    await Promise.all(
      urls.map(async (url) => {
        try {
          let res = await cache.match(url);
          if (!res) {
            const fetched = await fetch(url, { signal: AbortSignal.timeout(8000) });
            if (!fetched.ok) return;
            await cache.put(url, fetched.clone());
            res = fetched;
          }
          const blob = await res.blob();
          replacements.set(url, URL.createObjectURL(blob));
        } catch {
          // Leave remote URL intact on failure.
        }
      }),
    );
    return css.replace(/url\((['"]?)(https:\/\/[^'")]+)\1\)/g, (full, q: string, u: string) => {
      const local = replacements.get(u);
      return local ? `url(${q}${local}${q})` : full;
    });
  } catch {
    return css;
  }
}

/**
 * Loads and caches a tiny Google Fonts subset containing only the glyphs in the font's name
 * (both CSS in localStorage and binary .woff2 in Cache Storage) so dropdown previews render
 * instantly across restarts and offline without inflating the full font cache count.
 */
export function requestFontPreview(family: string): void {
  if (!family || previewRequested.has(family) || loadedFamilies.has(family)) return;
  previewRequested.add(family);

  void (async () => {
    const cacheKey = `${PREVIEW_PREFIX}${family}`;
    const styleId = `gfp-${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    try {
      let css = readStorage(cacheKey, '');
      if (!css) {
        const encoded = encodeURIComponent(family).replace(/%20/g, '+');
        const text = encodeURIComponent(family);
        const url = `https://fonts.googleapis.com/css2?family=${encoded}&text=${text}&display=swap`;
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) return;
        const fetched = await res.text();
        if (!fetched.includes('@font-face')) return;
        css = fetched;
        writeStorage(cacheKey, css);
      }
      const hydrated = await cacheFontUrlsInCss(css);
      injectFontCss(styleId, hydrated);
    } catch {
      // Offline or rate-limited; leave system fallback cleanly.
    }
  })();
}

function pickClosestWeight(available: number[] | undefined, target: number): number {
  if (!available || available.length === 0) return 400;
  return available.reduce((best, cur) =>
    Math.abs(cur - target) < Math.abs(best - target) ? cur : best,
  );
}

export async function ensureFontLoaded(family: string, weight = 700): Promise<boolean> {
  if (!family || SYSTEM_FONTS.some((f) => f.family === family)) {
    return true;
  }

  recordRecentFont(family);

  const meta = metaMap.get(family.toLowerCase());
  const available = meta?.weights && meta.weights.length > 0 ? meta.weights : undefined;
  const desiredWeight = pickClosestWeight(available, weight);

  if (loadedFamilies.has(family)) {
    try {
      await document.fonts.load(`${desiredWeight} 32px "${family}"`);
    } catch {
      // Ignore.
    }
    return true;
  }

  const inflight = loadingPromises.get(family);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const cacheKey = `${CSS_PREFIX}${family}`;
      let css = readStorage(cacheKey, '');
      const styleId = `gf-${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

      if (!css) {
        const encoded = encodeURIComponent(family).replace(/%20/g, '+');
        // Request ONLY the exact weights supported by this font so Google Fonts never returns 400.
        const wanted = available
          ? [...new Set([400, 500, 600, 700, 800].filter((w) => available.includes(w)))]
          : [];
        const candidates: string[] = [];
        if (wanted.length > 0) {
          candidates.push(`https://fonts.googleapis.com/css2?family=${encoded}:wght@${wanted.sort((a, b) => a - b).join(';')}&display=swap`);
        }
        candidates.push(`https://fonts.googleapis.com/css2?family=${encoded}&display=swap`);

        for (const url of candidates) {
          const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
          if (res.ok) {
            const text = await res.text();
            if (text.includes('@font-face')) {
              css = text;
              break;
            }
          }
        }

        // Fallback to Fontsource CDN woff2 if Google Fonts endpoint fails.
        if (!css && meta?.id) {
          const fontUrl = `https://cdn.jsdelivr.net/fontsource/fonts/${meta.id}@latest/latin-${desiredWeight}-normal.woff2`;
          css = `@font-face { font-family: '${family.replace(/'/g, "\\'")}'; font-style: normal; font-weight: ${desiredWeight}; font-display: swap; src: url('${fontUrl}') format('woff2'); }`;
        }

        if (!css) return false;
        writeStorage(cacheKey, css);
      }

      const hydrated = await cacheFontUrlsInCss(css);
      injectFontCss(styleId, hydrated);
      await Promise.allSettled([
        document.fonts.load(`${desiredWeight} 32px "${family}"`),
        document.fonts.load(`400 32px "${family}"`),
      ]);
      loadedFamilies.add(family);
      return true;
    } catch {
      return false;
    } finally {
      loadingPromises.delete(family);
    }
  })();

  loadingPromises.set(family, task);
  return task;
}
