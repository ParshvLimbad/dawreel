export type FormatKey = '9:16' | '4:5' | '1:1' | '16:9';
export type { Region } from './daw';
export type LookKey =
  | 'None'
  | 'Film'
  | 'Mono'
  | 'VHS'
  | 'CRT'
  | 'Leak'
  | 'Dream'
  | 'Neon'
  | 'Pixel'
  | 'Glitch'
  | 'Poster'
  | 'Dither'
  | 'ASCII'
  | 'Blueprint'
  | 'Thermal'
  | 'Duotone'
  | 'Halftone'
  | 'Kaleido'
  | 'Slice'
  | 'Sketch';
export type TextStyleKey = 'Outline' | 'Plain' | 'Dark box' | 'Light box';
export type TextMoveKey =
  | 'None'
  | 'Pop'
  | 'Fade'
  | 'Slide'
  | 'Type'
  | 'Slide down'
  | 'Slide left'
  | 'Slide right'
  | 'Bounce'
  | 'Zoom'
  | 'Blur'
  | 'Swing'
  | 'Rise';
export type TextAlignKey = 'left' | 'center' | 'right';
export type TextWrapKey = 'normal' | 'balance' | 'nowrap';
export type FontKey = 'DM Sans' | 'Segoe UI' | 'Impact' | 'Georgia' | 'Consolas';
export type VizKey = 'Ring' | 'Bars' | 'Scope' | 'Vinyl' | 'Cassette' | 'Speakers' | 'Skyline' | 'Ridges' | 'Piano' | 'Card';
export type BeatMoveKey = 'None' | 'Zoom' | 'Pulse' | 'Shake' | 'Flash';
export type BgMode = 'screen' | 'visual' | 'own';
export type FitMode = 'fill' | 'whole';
export type WaveStyle = 'spectrum' | 'bars';
export type WavePosition = 'bottom' | 'top';

export interface WaveOptions {
  style: WaveStyle;
  pos: WavePosition;
  height: number;
  window: number;
  gain: number;
  opacity: number;
  lowColor: string;
  midColor: string;
  highColor: string;
  meterBg: string;
  lows: boolean;
  mids: boolean;
  highs: boolean;
  grid: boolean;
  glow: boolean;
  meter: boolean;
  backdrop: boolean;
}

export interface ImageAdjust {
  brightness: number;
  contrast: number;
  saturation: number;
  warmth: number;
  fade: number;
  vignette: number;
}

export interface StripCut {
  t: number;
  x: number;
}

export interface StripMeta {
  x: number;
  w: number;
  cuts?: StripCut[];
}

export interface TextLayer {
  text: string;
  from: number;
  to: number | null;
  x?: number;
  y?: number;
  align?: TextAlignKey;
  wrap?: TextWrapKey;
  maxW?: number;
  font?: string;
  weight?: number;
  lineH?: number;
  opacity?: number;
  strokeColor?: string;
  strokeW?: number;
  boxColor?: string | null;
  boxRadius?: number;
  pad?: number;
  rotate?: number;
  size?: number;
  style?: TextStyleKey;
  move?: TextMoveKey;
  color?: string;
  shadow?: boolean;
  shadowColor?: string;
  shadowBlur?: number;
  shadowX?: number;
  shadowY?: number;
}

export interface ResolvedTextDefaults {
  x: number;
  y: number;
  align: TextAlignKey;
  wrap: TextWrapKey;
  maxW: number;
  font: string;
  weight: number;
  lineH: number;
  opacity: number;
  strokeColor: string;
  strokeW: number;
  boxColor: string | null;
  boxRadius: number;
  pad: number;
  rotate: number;
  size: number;
  style: TextStyleKey;
  move: TextMoveKey;
  color: string;
  shadow: boolean;
  shadowColor: string;
  shadowBlur: number;
  shadowX: number;
  shadowY: number;
}

export interface ClipSegment {
  start: number;
  end: number;
}

export interface EditState {
  start: number;
  end: number;
  segments?: ClipSegment[];
  speed: number;
  reverb: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  videoFadeIn?: number;
  videoFadeOut?: number;
  voice: number;
  normalize: boolean;
  bg: BgMode;
  viz: VizKey;
  art: string | null;
  title: string;
  artist: string;
  key: string | null;
  follow: boolean;
  line: number[] | null;
  linePos: number;
  format: FormatKey;
  fit: FitMode;
  texts: TextLayer[];
  look: LookKey;
  glow: number;
  adjust?: ImageAdjust;
  move: BeatMoveKey;
  moves?: BeatMoveKey[];
  motion: number;
  beatThreshold?: number;
  beatLock?: number;
  beatSmooth?: number;
  bar: boolean;
  wave: boolean;
  waveOpts?: Partial<WaveOptions>;
  accent: string;
  brand: string;
  brandFont?: string;
  brandOpacity?: number;
  brandSize?: number;
  brandColor?: string;
  brandPos?: 'top' | 'bottom';
  brandShadow?: boolean;
  bpm: number;
  phase: number;
  snap: boolean;
  fps: 30 | 60;
}

export interface ReelSummary {
  id: string;
  created: number;
  duration: number;
  thumb?: string;
  output?: string | null;
}

export interface ReelProject {
  created: number;
  duration: number;
  thumb?: string;
  edit?: Partial<EditState> | null;
  strip?: StripMeta | null;
  cuts?: StripCut[] | null;
  output?: string | null;
}

export interface DisplayInfo {
  id: number;
  label: string;
  current: boolean;
}

export interface MicInfo {
  id: string;
  name: string;
}

export interface ShareNetwork {
  name: string;
  ip: string;
}

export interface ShareStartResult {
  url: string;
  qr: string[];
  ip: string;
  networks: ShareNetwork[];
}

export interface RecordingPart {
  from: number;
  to: number;
  gone?: boolean;
}

export interface RecordingOverlayState {
  on: boolean;
  paused: boolean;
  count: number;
  time: string;
  undo: boolean;
}

export interface OverlayLayoutState {
  side: 'below' | 'above' | 'inside';
  left: number;
  width: number;
}

export interface ClipAudio {
  samples: Float32Array;
  rate: number;
  kick: Float32Array;
  peak: number;
  full: Float32Array;
  bpm: number;
  phase: number;
}

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
  start: number;
  end: number;
  kind: 'center' | 'text' | 'gap' | 'element' | 'safe' | 'edge';
}

export interface SnapGap {
  axis: 'x' | 'y';
  from: number;
  to: number;
  at: number;
  px: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
  gaps: SnapGap[];
}

export interface FolderPlace {
  name: string;
  path: string;
  drive?: boolean;
}

export interface FolderList {
  path: string;
  parent: string | null;
  folders: FolderPlace[];
}
