export interface DawNativeJob {
  id: string;
  strip: { x: number; w: number } | null;
  at: number;
  error: string | null;
  pause(): Promise<unknown>;
  resume(): Promise<unknown>;
  output: {
    target: { buffer: ArrayBuffer | null };
    cancel(): Promise<unknown>;
    finalize(): Promise<number>;
  };
}

export interface DawNative {
  open(how: { mic: string | null; full: boolean }): Promise<Record<string, unknown>>;
  close(): Promise<unknown>;
  readonly error: string;
  paint(canvas: HTMLCanvasElement): { sound: number; mic: number };
  record(kind: 'slice' | 'wide' | 'full', region: Region | null): Promise<DawNativeJob>;
}

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
  displayId?: number;
}

export interface DawGlobal {
  mac: boolean;
  /** Says things the way the system it runs on does. */
  words(text: string): string;
  aac(samples: Float32Array, rate: number, bits: number): Promise<ArrayBuffer>;
  native: DawNative;
  call(name: string, ...args: unknown[]): Promise<unknown>;
  send(name: string, arg?: unknown): void;
  on(name: string, fn: (value: unknown) => void): void;
}

declare global {
  interface Window {
    daw?: DawGlobal;
    __startCapture?: () => Promise<unknown>;
  }
}

export {};
