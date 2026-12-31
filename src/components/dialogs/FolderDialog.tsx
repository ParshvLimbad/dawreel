import { ArrowUp, Folder, FolderPlus, HardDrive } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ipc } from '../../lib/ipc';
import type { FolderList, FolderPlace } from '../../types/project';
import { Dialog } from '../ui/Dialog';
import { Tooltip } from '../ui/Tooltip';
import styles from './FolderDialog.module.css';

interface FolderDialogProps {
  from: string;
  onPick: (path: string) => void;
  onClose: () => void;
}

/** DawReel's own "choose a folder". Clicking a folder goes into it; the button takes the one that is open. */
export function FolderDialog({ from, onPick, onClose }: FolderDialogProps) {
  const [places, setPlaces] = useState<FolderPlace[]>([]);
  const [here, setHere] = useState<FolderList | null>(null);
  const [error, setError] = useState('');
  const [newName, setNewName] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const turn = useRef(0);

  const go = useCallback(async (path: string) => {
    const mine = ++turn.current;
    try {
      const next = await ipc('folder-list', path);
      if (mine !== turn.current) return; // a later click was faster
      setHere(next);
      setError('');
      setNewName(null);
      listRef.current?.scrollTo(0, 0);
    } catch (e) {
      if (mine === turn.current) setError(String((e as Error).message ?? e));
    }
  }, []);

  useEffect(() => {
    void ipc('folder-places').then(setPlaces);
    void go(from);
  }, [from, go]);

  const create = async () => {
    if (!here || !newName?.trim()) return;
    try {
      await go(await ipc('folder-new', here.path, newName.trim()));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="Choose a folder" className={styles.dialog}>
      <div className={styles.head}>
        <Tooltip label="Up one folder">
          <button
            type="button"
            className="icon-only"
            aria-label="Up one folder"
            disabled={!here?.parent}
            onClick={() => here?.parent && void go(here.parent)}
          >
            <ArrowUp size={14} strokeWidth={2.25} aria-hidden="true" />
          </button>
        </Tooltip>
        <span className={styles.path}>
          <bdi>{here?.path ?? from}</bdi>
        </span>
        <button type="button" className="sm" disabled={!here} onClick={() => setNewName('New folder')}>
          <FolderPlus size={13} strokeWidth={2} aria-hidden="true" />
          New folder
        </button>
      </div>

      <div className={styles.body}>
        <nav className={styles.places} aria-label="Places">
          {places.map((p) => (
            <button
              key={p.path}
              type="button"
              className={p.path === here?.path ? styles.current : ''}
              onClick={() => void go(p.path)}
            >
              {p.drive ? <HardDrive size={14} aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />}
              <span>{p.name}</span>
            </button>
          ))}
        </nav>
        <div ref={listRef} className={styles.list} role="group" aria-label="Folders">
          {newName !== null && (
            <form
              className={styles.newRow}
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
            >
              <input
                type="text"
                aria-label="Name of the new folder"
                autoFocus
                maxLength={120}
                value={newName}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return;
                  e.nativeEvent.stopImmediatePropagation();
                  e.stopPropagation();
                  setNewName(null);
                }}
              />
              <button type="submit" className="sm accent">
                Create
              </button>
            </form>
          )}
          {here?.folders.map((f) => (
            <button key={f.path} type="button" onClick={() => void go(f.path)}>
              <Folder size={14} aria-hidden="true" />
              <span>{f.name}</span>
            </button>
          ))}
          {here && here.folders.length === 0 && newName === null && <p className="hint">No folders in here.</p>}
        </div>
      </div>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.foot}>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="accent" disabled={!here} onClick={() => here && onPick(here.path)}>
          Use this folder
        </button>
      </div>
    </Dialog>
  );
}
