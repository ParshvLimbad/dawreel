import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Loader2, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ensureFontLoaded,
  fetchGoogleFontCatalog,
  getCachedCatalog,
  getCachedFontCount,
  getRecentFonts,
  requestFontPreview,
  SYSTEM_FONTS,
  type FontEntry,
} from '../../lib/googleFonts';
import styles from './FontPicker.module.css';

interface FontPickerProps {
  value: string;
  weight?: number;
  disabled?: boolean;
  className?: string;
  onChange: (family: string) => void;
  onFontReady?: () => void;
}

const MAX_RESULTS = 60;

function matchesFont(f: FontEntry, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const fam = f.family.toLowerCase();
  const cat = f.category.toLowerCase();
  if (fam.includes(q)) return true;
  // Prevent "serif" from matching "sans-serif".
  if (q === 'serif') return cat === 'serif';
  if (q === 'sans') return cat === 'sans-serif';
  if (q === 'mono') return cat === 'mono' || cat === 'monospace';
  return cat === q || cat.startsWith(q);
}

function FontRow({
  entry,
  active,
  loading,
  onSelect,
}: {
  entry: FontEntry;
  active: boolean;
  loading: boolean;
  onSelect: (family: string) => void;
}) {
  const rowRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (entry.local) return;
    const node = rowRef.current;
    if (!node) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          requestFontPreview(entry.family);
          obs.disconnect();
        }
      },
      { rootMargin: '80px' },
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [entry.family, entry.local]);

  return (
    <button
      ref={rowRef}
      type="button"
      className={`${styles.item} ${active ? styles.itemOn : ''}`}
      onClick={() => onSelect(entry.family)}
    >
      <span className={styles.checkSlot}>
        {loading ? (
          <Loader2 size={12} className={styles.spin} aria-hidden="true" />
        ) : active ? (
          <Check size={12} strokeWidth={2.5} aria-hidden="true" />
        ) : null}
      </span>
      <span className={styles.itemName} style={{ fontFamily: `"${entry.family}", "DM Sans", sans-serif` }}>
        {entry.family}
      </span>
      <span className={styles.cat}>{entry.local ? 'local' : entry.category}</span>
    </button>
  );
}

export function FontPicker({ value, weight = 700, disabled, className, onChange, onFontReady }: FontPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<FontEntry[]>(() => getCachedCatalog());
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [loadingFamily, setLoadingFamily] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(() => getRecentFonts());
  const [cachedCount, setCachedCount] = useState<number>(() => getCachedFontCount());

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setRecent(getRecentFonts());
    setCachedCount(getCachedFontCount());
    setLoadingCatalog(true);
    void fetchGoogleFontCatalog().then((fonts) => {
      if (!alive) return;
      setCatalog(fonts);
      setLoadingCatalog(false);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return catalog.slice(0, MAX_RESULTS);
    return [...SYSTEM_FONTS, ...catalog].filter((f) => matchesFont(f, q)).slice(0, MAX_RESULTS);
  }, [catalog, query]);

  const handleSelect = async (family: string) => {
    onChange(family);
    setOpen(false);
    setQuery('');
    setLoadingFamily(family);
    const ok = await ensureFontLoaded(family, weight);
    setLoadingFamily((cur) => (cur === family ? null : cur));
    setRecent(getRecentFonts());
    setCachedCount(getCachedFontCount());
    if (ok) onFontReady?.();
  };

  const showSections = query.trim() === '';

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={className ? `${styles.trigger} ${className}` : styles.trigger}
          aria-label="Font"
          disabled={disabled}
        >
          <span className={styles.label}>{value}</span>
          <span className={styles.icon}>
            {loadingFamily === value ? (
              <Loader2 size={12} className={styles.spin} aria-hidden="true" />
            ) : (
              <ChevronDown size={12} strokeWidth={2.25} aria-hidden="true" />
            )}
          </span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-motion="pop"
          className={styles.content}
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            inputRef.current?.focus();
          }}
        >
          <div className={styles.searchWrap}>
            <span className={styles.searchIcon} aria-hidden="true">
              <Search size={13} strokeWidth={2.25} />
            </span>
            <input
              ref={inputRef}
              type="text"
              className={styles.searchInput}
              placeholder="Search Google Fonts…"
              aria-label="Search fonts"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className={styles.clearBtn}
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                <X size={12} strokeWidth={2.25} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className={styles.meta}>
            <span>{loadingCatalog ? 'Updating font list…' : `${catalog.length + SYSTEM_FONTS.length} fonts`}</span>
            <span>{cachedCount} cached</span>
          </div>

          <div className={styles.list}>
            {showSections && (
              <>
                <div className={styles.sectionLabel}>System & local</div>
                {SYSTEM_FONTS.map((f) => (
                  <FontRow
                    key={f.family}
                    entry={f}
                    active={f.family === value}
                    loading={loadingFamily === f.family}
                    onSelect={(fam) => void handleSelect(fam)}
                  />
                ))}
                {recent.length > 0 && (
                  <>
                    <div className={styles.sectionLabel}>Recent</div>
                    {recent.map((fam) => (
                      <FontRow
                        key={`recent-${fam}`}
                        entry={{
                          family: fam,
                          category: 'recent',
                          local: SYSTEM_FONTS.some((s) => s.family === fam),
                        }}
                        active={fam === value}
                        loading={loadingFamily === fam}
                        onSelect={(selected) => void handleSelect(selected)}
                      />
                    ))}
                  </>
                )}
                <div className={styles.sectionLabel}>Google Fonts</div>
              </>
            )}

            {filtered.length > 0 ? (
              filtered.map((f) => (
                <FontRow
                  key={f.family}
                  entry={f}
                  active={f.family === value}
                  loading={loadingFamily === f.family}
                  onSelect={(fam) => void handleSelect(fam)}
                />
              ))
            ) : (
              <div className={styles.empty}>No fonts match “{query}”</div>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
