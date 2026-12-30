import type { DawNative, DawNativeJob, Region } from '../types/daw';
import type {
  DisplayInfo,
  FolderList,
  FolderPlace,
  MicInfo,
  OverlayLayoutState,
  RecordingOverlayState,
  ReelProject,
  ReelSummary,
  ShareStartResult,
} from '../types/project';

interface IpcCommands {
  'start-capture': { args: []; result: unknown };
  'cap-open': { args: [{ mic: string | null; full: boolean }]; result: Record<string, unknown> };
  'cap-close': { args: []; result: null };
  microphones: { args: []; result: MicInfo[] };
  displays: { args: []; result: DisplayInfo[] };
  'display-set': { args: [number]; result: null };
  'region-get': { args: []; result: Region };
  'overlay-show': { args: [boolean]; result: null };
  recording: { args: [RecordingOverlayState]; result: null };
  'editor-mode': { args: [boolean]; result: null };
  'win-min': { args: []; result: null };
  'win-max': { args: []; result: boolean };
  'win-is-max': { args: []; result: boolean };
  'win-protect': { args: [boolean]; result: null };
  'win-top': { args: [boolean]; result: null };
  'win-drag': { args: []; result: null };
  'win-close': { args: []; result: null };
  'app-version': { args: []; result: string };
  'default-export-dir': { args: []; result: string };
  'pick-folder': { args: [string?]; result: string | null };
  'folder-places': { args: []; result: FolderPlace[] };
  'folder-list': { args: [string]; result: FolderList };
  'folder-new': { args: [string, string]; result: string };
  'set-export-dir': { args: [string | null]; result: null };
  'update-open': { args: []; result: null };
  'reel-create': {
    args: [ArrayBuffer | Uint8Array, {
      id?: string;
      duration: number;
      thumb?: string;
      edit?: unknown;
      strip?: unknown;
      cuts?: unknown;
    }];
    result: string;
  };
  'reel-open': {
    args: [string];
    result: {
      project: ReelProject;
      clip: Uint8Array;
      sound: Uint8Array | null;
      voice: Uint8Array | null;
    };
  };
  'reel-write': { args: [string, string, Uint8Array | ArrayBuffer]; result: string };
  'reel-export': { args: [string, Uint8Array | ArrayBuffer]; result: string };
  'reel-cover': { args: [string, Uint8Array | ArrayBuffer]; result: string };
  'reel-list': { args: []; result: ReelSummary[] };
  'reel-project': { args: [string]; result: ReelProject };
  'reel-save-edit': { args: [string, unknown]; result: null };
  'reel-show': { args: [string]; result: null };
  'reel-trash': { args: [string]; result: boolean };
  'share-start': { args: [string, string?]; result: ShareStartResult };
  'share-state': { args: []; result: number };
  'share-stop': { args: []; result: null };
  'overlay-hot': { args: [[number, number, number, number][]]; result: null };
  'overlay-press': { args: ['record' | 'pause' | 'undo' | 'replay']; result: null };
  'overlay-drag': { args: ['move' | 'size' | null]; result: null };
  'selftest-done': { args: [{ ok: boolean; checks: unknown[] }]; result: null };
}

type EventMap = {
  region: Region;
  press: 'record' | 'pause' | 'undo' | 'replay';
  'overlay-layout': OverlayLayoutState;
  recording: RecordingOverlayState;
};

export const isMac = (): boolean => typeof window !== 'undefined' && Boolean(window.daw?.mac);
/** Every text that names Windows things or keys goes through this. */
export const words = (text: string): string => window.daw?.words(text) ?? text;
export const isTauri = (): boolean => typeof window !== 'undefined' && Boolean(window.daw);

const mockListeners = new Map<string, Array<(v: unknown) => void>>();

const mockNative: DawNative = {
  async open() {
    return { mock: true };
  },
  async close() {
    return null;
  },
  get error() {
    return '';
  },
  paint() {
    return { sound: -120, mic: -120 };
  },
  async record(kind, region): Promise<DawNativeJob> {
    return {
      id: `mock-${Date.now()}`,
      strip: kind === 'wide' && region ? { x: region.x, w: region.w } : null,
      at: performance.now(),
      error: null,
      pause: async () => 0,
      resume: async () => null,
      output: {
        target: { buffer: null },
        cancel: async () => null,
        finalize: async () => 0,
      },
    };
  },
};

export const native: DawNative = {
  open: (how) => (window.daw ? window.daw.native.open(how) : mockNative.open(how)),
  close: () => (window.daw ? window.daw.native.close() : mockNative.close()),
  get error() {
    return window.daw ? window.daw.native.error : mockNative.error;
  },
  paint: (canvas) => (window.daw ? window.daw.native.paint(canvas) : mockNative.paint(canvas)),
  record: (kind, region) => (window.daw ? window.daw.native.record(kind, region) : mockNative.record(kind, region)),
};

export async function ipc<K extends keyof IpcCommands>(
  name: K,
  ...args: IpcCommands[K]['args']
): Promise<IpcCommands[K]['result']> {
  if (window.daw) {
    return (await window.daw.call(name, ...args)) as IpcCommands[K]['result'];
  }
  // Browser-only dev mock so UI layout can be previewed without Rust.
  switch (name) {
    case 'app-version':
      return '3.0.0-dev' as IpcCommands[K]['result'];
    case 'default-export-dir':
      return 'C:\\Users\\You\\Videos\\DawReel' as IpcCommands[K]['result'];
    case 'pick-folder':
      return null as IpcCommands[K]['result'];
    case 'folder-places':
      return [{ name: 'Videos', path: 'C:\\Users\\You\\Videos' }] as IpcCommands[K]['result'];
    case 'folder-list':
      return { path: String(args[0] ?? ''), parent: null, folders: [] } as unknown as IpcCommands[K]['result'];
    case 'displays':
      return [{ id: 0, label: '1: 1920×1080', current: true }] as IpcCommands[K]['result'];
    case 'microphones':
      return [] as IpcCommands[K]['result'];
    case 'reel-list':
      return [] as IpcCommands[K]['result'];
    case 'region-get':
      return { x: 0.2, y: 0.1, w: 0.3, h: 0.75, displayId: 0 } as IpcCommands[K]['result'];
    case 'share-state':
      return 3 as IpcCommands[K]['result'];
    case 'win-max':
    case 'win-is-max':
      return false as IpcCommands[K]['result'];
    default:
      return null as IpcCommands[K]['result'];
  }
}

export function ipcSend<K extends keyof IpcCommands>(name: K, arg?: IpcCommands[K]['args'][0]): void {
  if (window.daw) {
    window.daw.send(name, arg);
  }
}

export function ipcOn<K extends keyof EventMap>(name: K, fn: (value: EventMap[K]) => void): () => void {
  if (window.daw) {
    window.daw.on(name, fn as (v: unknown) => void);
    return () => {
      // bridge.js keeps listeners for the lifetime of the window.
    };
  }
  const list = mockListeners.get(name) ?? [];
  list.push(fn as (v: unknown) => void);
  mockListeners.set(name, list);
  return () => {
    const next = (mockListeners.get(name) ?? []).filter((f) => f !== fn);
    mockListeners.set(name, next);
  };
}
