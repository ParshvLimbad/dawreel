import { readStorage, writeStorage } from './format';

export interface AppPrefs {
  theme: 'dark' | 'light' | 'system';
  animations: boolean;
  hideFromCapture: boolean;
  alwaysOnTop: boolean;
  brand: string;
  brandFont: string;
  brandOpacity: number;
  artist: string;
  mic: string;
  full: boolean;
  replayOn: boolean;
  showFrame: boolean;
  follow: boolean;
  countdown: number;
  fps: 30 | 60;
  mute: boolean;
  loop: boolean;
  snapGuides: boolean;
  safeZone: boolean;
}

export function loadPrefs(): AppPrefs {
  const theme = readStorage('theme', 'dark');
  return {
    theme: theme === 'light' || theme === 'system' ? theme : 'dark',
    animations: readStorage('animations', '1') !== '0',
    hideFromCapture: readStorage('hideFromCapture', '1') !== '0',
    alwaysOnTop: readStorage('alwaysOnTop', '1') !== '0',
    brand: readStorage('brand', ''),
    brandFont: readStorage('brandFont', 'DM Sans'),
    brandOpacity: Math.min(1, Math.max(0.1, Number(readStorage('brandOpacity', '0.88')) || 0.88)),
    artist: readStorage('artist', ''),
    mic: readStorage('mic', ''),
    full: readStorage('full', '0') === '1',
    replayOn: readStorage('replayOn', readStorage('replay', '0')) === '1' /* 'replay' until 2.1 */,
    showFrame: readStorage('showFrame', '1') !== '0',
    follow: readStorage('follow', '0') === '1',
    countdown: Number(readStorage('countdown', '0')) || 0,
    fps: readStorage('fps', '60') === '30' ? 30 : 60,
    mute: readStorage('mute', '0') === '1',
    loop: readStorage('loop', '1') !== '0',
    snapGuides: readStorage('snapGuides', '1') !== '0',
    safeZone: readStorage('safeZone', '0') === '1',
  };
}

export function savePref<K extends keyof AppPrefs>(key: K, value: AppPrefs[K]): void {
  if (typeof value === 'boolean') {
    writeStorage(key, value ? '1' : '0');
  } else {
    writeStorage(key, String(value));
  }
}
