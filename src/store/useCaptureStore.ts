import { create } from 'zustand';
import type { DisplayInfo, MicInfo, ReelSummary, Region } from '../types/project';

interface RecDisplayState {
  on: boolean;
  paused: boolean;
  count: number;
  elapsed: number;
  canUndo: boolean;
  full: boolean;
  joiningPct: number | null;
}

interface CaptureState {
  live: boolean;
  busy: boolean;
  region: Region | null;
  hearText: string;
  hearKind: '' | 'ok' | 'bad';
  soundLevel: number;
  micLevel: number;
  replayReady: boolean;
  rec: RecDisplayState;
  reels: ReelSummary[];
  mics: MicInfo[];
  displays: DisplayInfo[];

  setLive: (live: boolean) => void;
  setBusy: (busy: boolean) => void;
  setRegion: (region: Region | null) => void;
  setHear: (hearText: string, hearKind?: '' | 'ok' | 'bad') => void;
  setLevels: (soundLevel: number, micLevel: number) => void;
  setReplayReady: (replayReady: boolean) => void;
  setRec: (patch: Partial<RecDisplayState>) => void;
  setReels: (reels: ReelSummary[]) => void;
  setMics: (mics: MicInfo[]) => void;
  setDisplays: (displays: DisplayInfo[]) => void;
}

export const useCaptureStore = create<CaptureState>((set) => ({
  live: false,
  busy: false,
  region: null,
  hearText: 'Starting…',
  hearKind: '',
  soundLevel: 0,
  micLevel: 0,
  replayReady: false,
  rec: {
    on: false,
    paused: false,
    count: 0,
    elapsed: 0,
    canUndo: false,
    full: false,
    joiningPct: null,
  },
  reels: [],
  mics: [],
  displays: [],

  setLive: (live) => set({ live }),
  setBusy: (busy) => set({ busy }),
  setRegion: (region) => set({ region }),
  setHear: (hearText, hearKind = '') => set({ hearText, hearKind }),
  setLevels: (soundLevel, micLevel) => set({ soundLevel, micLevel }),
  setReplayReady: (replayReady) => set({ replayReady }),
  setRec: (patch) => set((s) => ({ rec: { ...s.rec, ...patch } })),
  setReels: (reels) => set({ reels }),
  setMics: (mics) => set({ mics }),
  setDisplays: (displays) => set({ displays }),
}));
