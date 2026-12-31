import { create } from 'zustand';
import { words } from '../lib/ipc';
import { loadPrefs, savePref, type AppPrefs } from '../lib/settings';

export type StatusKind = '' | 'ok' | 'bad';

interface NoteState {
  text: string;
  showId?: string;
  phoneId?: string;
}

export interface AlertAction {
  label: string;
  tone?: 'default' | 'primary' | 'danger';
  onClick?: () => void;
}

export interface AlertState {
  title: string;
  message?: string;
  actions?: AlertAction[];
}

interface UiState {
  view: 'capture' | 'editor';
  title: string;
  version: string;
  updateVersion: string;
  settingsOpen: boolean;
  exportOpen: boolean;
  phoneShareId: string | null;
  status: string;
  statusAction?: { showId: string; phoneId: string };
  note: NoteState | null;
  alert: AlertState | null;
  prefs: AppPrefs;

  setView: (view: 'capture' | 'editor', title?: string) => void;
  setVersion: (version: string) => void;
  setUpdateVersion: (updateVersion: string) => void;
  setSettingsOpen: (open: boolean) => void;
  setExportOpen: (open: boolean) => void;
  openPhoneShare: (id: string) => void;
  closePhoneShare: () => void;
  setStatus: (status: string, action?: { showId: string; phoneId: string }) => void;
  setNote: (note: NoteState | null) => void;
  showAlert: (alert: AlertState) => void;
  closeAlert: () => void;
  setPref: <K extends keyof AppPrefs>(key: K, value: AppPrefs[K]) => void;
}

export const useUiStore = create<UiState>((set) => ({
  view: 'capture',
  title: 'DawReel',
  version: '',
  updateVersion: '',
  settingsOpen: false,
  exportOpen: false,
  phoneShareId: null,
  status: '',
  statusAction: undefined,
  note: null,
  alert: null,
  prefs: loadPrefs(),

  setView: (view, title) =>
    set({
      view,
      title: title ?? (view === 'capture' ? 'DawReel' : ''),
    }),
  setVersion: (version) => set({ version }),
  setUpdateVersion: (updateVersion) => set({ updateVersion }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setExportOpen: (exportOpen) => set({ exportOpen }),
  openPhoneShare: (phoneShareId) => set({ phoneShareId }),
  closePhoneShare: () => set({ phoneShareId: null }),
  setStatus: (status, statusAction) => set({ status: words(status), statusAction }),
  setNote: (note) => set({ note: note && { ...note, text: words(note.text) } }),
  showAlert: (alert) => set({ alert }),
  closeAlert: () => set({ alert: null }),
  setPref: (key, value) => {
    savePref(key, value);
    set((s) => ({ prefs: { ...s.prefs, [key]: value } }));
  },
}));
